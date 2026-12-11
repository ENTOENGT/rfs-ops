/** 1 Dec (commit 4, part 2, migration 050): the shipper / consignee asked once and only what is missing, the reply read by AI,
 *  the agent's contact to the customer, the customer's documents offered on the vendor email, a short cargo text for vendors. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as cm from '../src/server/commercial';
import * as docs from '../src/server/jfdocs';
import { localWrite } from '../src/server/storage';
import { emailDraft, emailEml, priceFile } from '../src/server/emails';
import { setAiNetwork } from '../src/server/ai';
import { partiesMissing } from '../src/lib/commercialRules';
import { partyReplies, readParties } from '../src/server/parties';
import { runBackgroundReads } from '../src/server/inboxcron';

let admin: Actor, cora: Actor, fileId: string, rate: any;
const ai: Record<string, any> = {};
const asked: string[] = [];
const LONG = 'Dear team, as discussed with our purchase manager last week, we would kindly request you to arrange the shipment of our goods: 20 pallets of Chockfast Orange epoxy grout, UN 3082 class 9, each pallet 120x100x110 cm, total 13,455 kg, stackable no, please handle with care. Thank you for your support as always.';

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  const cust = (await createMaster(sam, 'customers', { name: 'Entoen Trading', email: 'ops@entoen.ae' })).id;
  const agent = (await createMaster(admin, 'vendors', { name: 'Dublin Freight Agents', vendor_type: 'overseas_agent', email: 'ops@dfa.ie', contact_person: 'Sean Byrne', contact_number: '+353 1 555 0100' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'EXW',
    pickup_address: 'Shannon Industrial Estate, Co. Clare, Ireland', delivery_address: 'Al Quoz 3, Dubai', port_of_loading: 'Dublin', port_of_discharge: 'Jebel Ali', cargo_description: LONG })).id;
  await q(`update job_files set coordinator_id = $2 where id = $1`, [fileId, cora.id]);
  rate = await vr.createVendorRequest(admin, { vendor_id: agent, service: 'rate', job_file_id: fileId, description: '1x20 Dublin → Jebel Ali' });
  setAiNetwork((async (_u: any, init: any) => { const b = JSON.parse(String(init.body)); const tool = b.tool_choice.name; asked.push(tool);
    return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: tool, input: ai[tool] ?? {} }] }), { status: 200 }); }) as typeof fetch);
});

test('point 3: only the missing party is asked — an import asks for the shipper, never what we already have', async () => {
  assert.deepEqual(partiesMissing({ direction: 'import' }).map((x) => x.key), ['shipper']);
  assert.deepEqual(partiesMissing({ direction: 'export', consignee: 'Gulf Co, Riyadh' }).map((x) => x.key), []);
  assert.deepEqual(partiesMissing({ direction: 'cross_trade' }).map((x) => x.key), ['shipper', 'consignee', 'notify_party']);
  const d: any = await emailDraft(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:parties_needed' });
  assert.match(d.body, /please share:\n- The shipper \/ supplier/);
  assert.doesNotMatch(d.body, /consignee/i, 'our customer is the consignee on an import — not asked');
});

test('point 3 (9 Dec): never emailed by itself after the customer confirms; the reply is read and saved', async () => {
  await q(`update job_files set stage = 'customer_confirmed', updated_at = now() where id = $1`, [fileId]);
  const before = (await one('select count(*)::int n from email_messages where job_file_id = $1', [fileId])).n;
  await runBackgroundReads(5).catch(() => {});
  assert.equal((await one('select count(*)::int n from email_messages where job_file_id = $1', [fileId])).n, before, 'nothing sent by itself');
  const g: any = await getJobFile(cora, fileId);
  assert.equal(g.parties_mail_at, null);

  const e = await one(`insert into email_messages (job_file_id, direction, status, from_addr, from_name, subject, body_text, source, created_at)
     values ($1, 'in', 'received', 'ops@entoen.ae', 'Entoen Ops', 'Re: shipment', 'Shipper: Ocean Grout Ltd, Unit 4 Shannon Industrial Estate, Co. Clare, Ireland, Mr Kelly +353 61 555 0199', 'mailbox', now()) returning id`, [fileId]);
  assert.deepEqual((await partyReplies(5)).map((x: any) => x.id), [e.id]);
  ai.parties = { shipper: 'Ocean Grout Ltd, Unit 4 Shannon Industrial Estate, Co. Clare, Ireland, Mr Kelly +353 61 555 0199', consignee: 'Someone Else LLC' };
  const r: any = await readParties(cora, e.id);
  assert.deepEqual([r.saved, r.missing], [['shipper'], []], 'only what was asked; the consignee is not taken');
  const f: any = await getJobFile(cora, fileId);
  assert.match(f.shipper, /^Ocean Grout Ltd/);
  assert.equal((await partyReplies(5)).length, 0, 'read once');
  assert.ok(await one(`select 1 from notifications where user_id = $1 and title ~ 'shipper received'`, [cora.id]), 'the team is told');
});

test('point 9: a long cargo text goes to the agent shortened by the AI (made once); the customer email keeps it all', async () => {
  ai.short_cargo = { text: '20 pallets epoxy grout, UN 3082 cl. 9, 120x100x110 cm, 13,455 kg, non-stackable' };
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: rate.id });
  assert.match(d.body, /20 pallets epoxy grout, UN 3082 cl\. 9, 120x100x110 cm, 13,455 kg, non-stackable/);
  assert.doesNotMatch(d.body, /purchase manager/);
  const n = asked.filter((t) => t === 'short_cargo').length;
  await emailDraft(cora, { kind: 'vendor_request', id: rate.id });
  assert.equal(asked.filter((t) => t === 'short_cargo').length, n, 'kept, not asked again');
  const c: any = await emailDraft(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:general' });
  assert.match(c.body, /purchase manager/, 'the customer sees their own full text');
});

test('point 8: the customer\'s documents are offered on the agent rate email; our own papers are not', async () => {
  const up = async (name: string, doc_type: string) => {
    const r = await docs.requestJfUpload(cora, fileId, { file_name: name, mime_type: 'application/pdf', size: 500, doc_type });
    await localWrite(new URL('http://x' + r.upload.url).searchParams.get('key')!, Buffer.alloc(500, 1), 'application/pdf');
    return (await docs.confirmJfUpload(cora, fileId, { ticket: r.ticket })).uploaded_document_id as string;
  };
  const pl = await up('Packing list.pdf', 'packing_list');
  await up('Our quotation.pdf', 'agent_rate');
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: rate.id });
  assert.deepEqual(d.files.map((f: any) => [f.id, f.name]), [[pl, 'Packing list.pdf']]);
});

test('9 Dec (strict): our quotation never goes to an agent, an agent\'s rate never to the customer, one email never to both', async () => {
  const up = async (name: string, doc_type: string) => {
    const r = await docs.requestJfUpload(cora, fileId, { file_name: name, mime_type: 'application/pdf', size: 500, doc_type });
    await localWrite(new URL('http://x' + r.upload.url).searchParams.get('key')!, Buffer.alloc(500, name.length), 'application/pdf');
    return (await docs.confirmJfUpload(cora, fileId, { ticket: r.ticket })).uploaded_document_id as string;
  };
  // the customer answers our quotation and sends it back with their reply (our selling price is in it)
  const reply = await one(`insert into email_messages (job_file_id, direction, status, from_addr, subject, source) values ($1,'in','received','ops@entoen.ae','RE: Quotation Q-1001','mailbox') returning id, party`, [fileId]);
  assert.equal(reply.party, 'customer');
  const ourQuote = await up('Quotation_Q-1001.pdf', 'correspondence');
  await q('update jf_documents set email_id = $2 where id = $1', [ourQuote, reply.id]);
  const theirRate = await up('DFA offer 20ft.pdf', 'correspondence');
  await q(`update jf_documents set side = 'vendor' where id = $1`, [theirRate]);
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: rate.id, update: 'target_rate_request' });
  assert.deepEqual(d.files.map((f: any) => f.name), ['Packing list.pdf'], 'never our quotation, never an agent file');
  // added by hand: refused
  await assert.rejects(emailEml(cora, { kind: 'vendor_request', id: rate.id, update: 'target_rate_request', to: ['ops@dfa.ie'], extra_ids: [ourQuote] }), /can't be sent to an agent/);
  await assert.rejects(emailEml(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:parties_needed', to: ['ops@entoen.ae'], extra_ids: [theirRate] }), /can't be sent to the customer/);
  // one email to the agent and the customer together: refused, both ways
  await assert.rejects(emailEml(cora, { kind: 'vendor_request', id: rate.id, update: 'target_rate_request', to: ['ops@dfa.ie'], cc: ['ops@entoen.ae'] }), /ops@entoen\.ae is the customer/);
  await assert.rejects(emailEml(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:parties_needed', to: ['ops@entoen.ae', 'ops@dfa.ie'] }), /ops@dfa\.ie is an agent/);
  // the right people with the right files still go
  assert.ok(await emailEml(cora, { kind: 'vendor_request', id: rate.id, update: 'target_rate_request', to: ['ops@dfa.ie'], attach_ids: d.files.map((f: any) => f.id) }));
  // names
  for (const n of ['Quotation Q-1005.pdf', 'Q-1005 Rev. 1.pdf', 'quote_final.pdf', 'Rate sheet.xlsx', 'Proforma.pdf', 'Price list.pdf']) assert.ok(priceFile(n), n);
  for (const n of ['Packing list.pdf', 'Commercial invoice.pdf', 'Certificate of origin.pdf', 'MSDS.pdf', 'BL draft.pdf']) assert.ok(!priceFile(n), n);
});

test('point 3 (11 Dec: only when chosen): the customer gets our origin agent\'s contact to coordinate the collection', async () => {
  await vr.vendorRequestAction(admin, rate.id, { status: 'quoted', quoted_cost: '1500', currency: 'USD' });
  await cm.requestBooking(cora, fileId, { rate_request_id: rate.id, consignee: 'Entoen Trading, Dubai' });
  const plain: any = await emailDraft(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:booking_confirmed' });
  assert.doesNotMatch(plain.body, /Dublin Freight|dfa\.ie/, 'the agent is not named unless chosen');
  const d: any = await emailDraft(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:booking_confirmed_agent' });
  assert.match(d.body, /our origin agent is Dublin Freight Agents \(Sean Byrne, ops@dfa\.ie, \+353 1 555 0100\)\. Please share these details with your supplier/);
  assert.doesNotMatch(d.body, /1,500|USD/, 'never a price');
});

test('11 Dec: before an email goes — the agent\'s cost / name to the customer, the customer to an agent, two agents together: flagged or refused', async () => {
  const { amountIn } = await import('../src/server/emails');
  assert.ok(amountIn('Rate USD 1,500 all in', 1500) && amountIn('total 1500.00', 1500) && amountIn('1,500.00', 1500));
  assert.ok(!amountIn('ref 21500', 1500) && !amountIn('1,500.50', 1500) && !amountIn('USD 15', 15));
  const warned = (re: RegExp) => (e: any) => e.code === 'CHECK_EMAIL' && e.details.warnings.some((w: string) => re.test(w));
  // the customer: an agent's cost and name
  const toCustomer = { kind: 'job_file', id: fileId, update: 'shipment_update:general', to: ['ops@entoen.ae'], subject: 'Update' };
  await assert.rejects(emailEml(cora, { ...toCustomer, body: 'Dear Entoen,\n\nThe agent asks USD 1,500.\n\nThanks' }), warned(/agent's cost \(USD 1,500 from Dublin Freight Agents\)/));
  await assert.rejects(emailEml(cora, { ...toCustomer, body: 'Dear Entoen,\n\nOur agent Dublin Freight Agents will collect.\n\nThanks' }), warned(/agent "Dublin Freight Agents" is named/));
  await assert.rejects(emailEml(cora, { ...toCustomer, body: 'Dear Entoen,\n\nOur margin is thin.\n\nThanks' }), warned(/cost, margin or profit/));
  assert.ok(await emailEml(cora, { ...toCustomer, body: 'Dear Entoen,\n\nOur agent Dublin Freight Agents will collect.\n\nThanks', checked: true }), 'sent anyway after checking');
  assert.ok(await emailEml(cora, { ...toCustomer, body: 'Dear Entoen,\n\nYour shipment departed.\n\nThanks' }), 'a clean email goes');
  // an agent: the customer's name while asking a rate
  await assert.rejects(emailEml(cora, { kind: 'vendor_request', id: rate.id, update: 'target_rate_request', to: ['ops@dfa.ie'], subject: 'Rate',
    body: 'Dear Sean,\n\nFor Entoen Trading we need a better rate.\n\nThanks' }), warned(/customer's name "Entoen Trading"/));
  // two different agents on one email: refused
  const other = (await createMaster(admin, 'vendors', { name: 'Cork Logistics', vendor_type: 'overseas_agent', email: 'rates@cork.ie' })).id;
  await vr.createVendorRequest(admin, { vendor_id: other, service: 'rate', job_file_id: fileId, description: '1x20 Dublin → Jebel Ali' });
  await assert.rejects(emailEml(cora, { kind: 'vendor_request', id: rate.id, update: 'agent_rate_request', to: ['ops@dfa.ie'], cc: ['rates@cork.ie'], subject: 'Rate', body: 'x', checked: true }),
    /two different agents/);
});
