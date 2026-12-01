/** 1 Dec (commit 4, part 3, migration 051): pre-alert only after sailing, BL release method, changes told to the customer,
 *  the pre-alert documents and the vendor invoice checked, documents saved without duplicates. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, pool, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as cm from '../src/server/commercial';
import { markTracking, customerChanges } from '../src/server/bookingreader';
import { emailDraft, emailPrepared } from '../src/server/emails';
import { setAiNetwork } from '../src/server/ai';
import { blReleaseAction, readRelease, releaseLate, releaseReplies } from '../src/server/blrelease';
import { prealertCompare, invoiceCompare, invoiceDecision } from '../src/server/prealertai';
import { classifyDoc, saveDoc } from '../src/server/docsauto';
import { progressOf } from '../src/lib/commercialRules';

let admin: Actor, cora: Actor, fileId: string, rate: any;
const ai: Record<string, any> = {};
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  const cust = (await createMaster(sam, 'customers', { name: 'Entoen Trading', email: 'ops@entoen.ae' })).id;
  const line = (await createMaster(admin, 'vendors', { name: 'Hapag Agency', vendor_type: 'shipping_line', email: 'ops@hl.example' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_loading: 'Dublin', port_of_discharge: 'Jebel Ali', cargo_description: 'Epoxy grout', shipper: 'Ocean Grout Ltd, Shannon, Ireland' })).id;
  await q(`update job_files set coordinator_id = $2, stage = 'customer_confirmed' where id = $1`, [fileId, cora.id]);
  rate = await vr.createVendorRequest(admin, { vendor_id: line, service: 'rate', job_file_id: fileId, description: '1x20' });
  await vr.vendorRequestAction(admin, rate.id, { status: 'quoted', currency: 'USD', charges: [
    { section: 'freight', description: 'Ocean freight', quantity: 1, amount: '9500', currency: 'USD' }, { section: 'origin', description: 'Origin THC', quantity: 1, amount: '500', currency: 'USD' }] });
  setAiNetwork((async (_u: any, init: any) => { const tool = JSON.parse(String(init.body)).tool_choice.name;
    return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: tool, input: ai[tool] ?? {} }] }), { status: 200 }); }) as typeof fetch);
});

test('point 2: after the booking, loading / BL / sailing first — the pre-alert is followed up only once it has sailed', async () => {
  await cm.requestBooking(cora, fileId, { rate_request_id: rate.id, consignee: 'Entoen Trading, Dubai' });
  await cm.confirmBooking(cora, fileId, { booking_reference: 'HL30112026', vessel_flight: 'HAPAG LLOYD', voyage: '0011', etd: D(-1), eta: D(40) });
  let g: any = await getJobFile(cora, fileId);
  assert.equal(g.stage, 'booking_confirmed', 'not "awaiting pre-alert" yet');
  await q(`update job_files set bl_status = 'customer_confirmed', bl_release_method = 'telex', bl_release_sent_at = now() where id = $1`, [fileId]);
  g = await getJobFile(cora, fileId);
  assert.match(progressOf(g, D(0)).next!.text, /Confirm the vessel sailed/);
  await markTracking(cora, fileId, { what: 'sailed', date: D(-1) });
  g = await getJobFile(cora, fileId);
  assert.equal(g.stage, 'prealert_awaited');
  assert.match(progressOf(g, D(0)).next!.text, /Sailed on .* Waiting for the pre-alert/);
  await q(`update job_files set bl_release_method = null, bl_release_sent_at = null, stage = 'booking_confirmed', atd = null where id = $1`, [fileId]);
});

test('point 15: the BL release method is asked, read from the reply, never assumed, sent to the agent; late ones are reminded', async () => {
  let g: any = await getJobFile(cora, fileId);
  assert.match(progressOf(g, D(0)).next!.text, /how the BL is released/);
  const ask: any = await emailDraft(cora, { kind: 'job_file', id: fileId, update: 'bl_final_confirmation' });
  assert.match(ask.body, /how you would like the BL to be released:\n- Original BL\n- Telex release\n- Sea waybill/);
  await emailPrepared(cora, { kind: 'job_file', id: fileId, update: 'bl_final_confirmation', to: ['ops@entoen.ae'], subject: ask.subject, body: ask.body });
  assert.ok((await one('select bl_release_asked_at from job_files where id = $1', [fileId])).bl_release_asked_at);
  // two days, no answer → reminded
  await q(`update job_files set bl_release_asked_at = now() - interval '3 days' where id = $1`, [fileId]);
  assert.deepEqual((await releaseLate()).map((x: any) => x.id), [fileId]);
  // their reply, read by the AI
  const e = await one(`insert into email_messages (job_file_id, direction, status, from_addr, from_name, subject, body_text, source, created_at)
     values ($1, 'in', 'received', 'ops@entoen.ae', 'Entoen Ops', 'Re: BL', 'Please do telex release.', 'mailbox', now()) returning id`, [fileId]);
  assert.deepEqual((await releaseReplies(5)).map((x: any) => x.id), [e.id]);
  ai.bl_release = { method: 'telex', note: 'telex release' };
  assert.equal((await readRelease(cora, e.id)).method, 'telex');
  g = await getJobFile(cora, fileId);
  assert.equal(g.bl_release_method, 'telex');
  assert.match(progressOf(g, D(0)).next!.text, /Customer chose Telex release\. Send the release instruction to the agent/);
  const inst: any = await emailDraft(cora, { kind: 'vendor_request', id: g.booking_vendor_request_id, update: 'bl_release_instruction' });
  assert.match(inst.body, /BL release .*: Telex release \(telex release\)/);
  await emailPrepared(cora, { kind: 'vendor_request', id: g.booking_vendor_request_id, update: 'bl_release_instruction', to: ['ops@hl.example'], subject: inst.subject, body: inst.body });
  assert.ok((await getJobFile(cora, fileId)).bl_release_sent_at);
  await assert.rejects(blReleaseAction(cora, fileId, { method: 'other' }), /Say how/);
});

test('point 16: a change from the line is kept for the customer, with old → new and the reason', async () => {
  const f = await one('select * from job_files where id = $1', [fileId]);
  const ch = customerChanges(f, { vessel_flight: 'HAPAG EXPRESS', etd: D(3), booking_reference: 'X' });
  assert.deepEqual(ch.map((c) => c.key), ['vessel_flight', 'etd'], 'only what the customer cares about');
  await q(`update job_files set customer_change = $2 where id = $1`, [fileId, JSON.stringify({ changes: ch, reason: 'rolled over — port congestion', source: 'x' })]);
  const d: any = await emailDraft(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:schedule_change' });
  assert.match(d.body, /- Vessel.*HAPAG LLOYD → HAPAG EXPRESS/);
  assert.match(d.body, /Reason given by the carrier \/ agent: rolled over — port congestion/);
  await emailPrepared(cora, { kind: 'job_file', id: fileId, update: 'shipment_update:schedule_change', to: ['ops@entoen.ae'], subject: d.subject, body: d.body });
  assert.equal((await one('select customer_change from job_files where id = $1', [fileId])).customer_change, null, 'told: cleared');
});

test('point 17: the pre-alert documents against the booking — every difference and gap listed', () => {
  const f = { mode: 'sea_fcl', vessel_flight: 'HAPAG LLOYD', voyage: '0011', final_bl_no: 'HLDUB3011260', atd: '2026-12-05', eta: '2027-01-12', port_of_loading: 'Dublin', port_of_discharge: 'Jebel Ali',
    shipper: 'Ocean Grout Ltd, Shannon', consignee: 'Entoen General Trading, Dubai', notify_party: 'Same as consignee', packages: 20, gross_weight_kg: 13455, volume_cbm: 27.742 };
  const ok = prealertCompare(f, [{ no: 'TSTU4001120', seal: 'TS-778104' }], { vessel: 'Hapag Lloyd', voyage: '0011', bl_no: 'HLDUB3011260', atd: '2026-12-05', eta: '2027-01-12',
    pol: 'Dublin, Ireland', pod: 'Jebel Ali, UAE', shipper: 'OCEAN GROUT LTD', consignee: 'ENTOEN GENERAL TRADING LLC', containers: [{ no: 'TSTU 400112-0', seal: 'TS778104' }], packages: 20, weight_kg: 13455, volume_cbm: 27.742 });
  assert.deepEqual(ok, { diffs: [], missing: [] });
  const bad = prealertCompare(f, [{ no: 'TSTU4001120', seal: 'TS-778104' }], { vessel: 'Hapag Lloyd', voyage: '0012', bl_no: 'HLDUB3011260', atd: '2026-12-06', eta: '2027-01-12',
    consignee: 'Entoen Trading', containers: [{ no: 'TSTU4001120', seal: 'TS-9' }], packages: 20, weight_kg: 13545 });
  assert.deepEqual(bad.diffs.map((x) => x.field), ['Voyage', 'Sailed / ETD', 'Consignee', 'Seal TSTU4001120', 'Gross weight (kg)']);
  assert.deepEqual(bad.missing, ['Port of loading', 'Port of discharge', 'Shipper', 'Volume (CBM)']);
});

test('point 17: the vendor invoice against the agreed rate — USD 10,000 agreed, 10,500 invoiced → +500 shown, never accepted by itself', async () => {
  const c = invoiceCompare({ total: 10000, currency: 'USD', lines: [{ description: 'Ocean freight', amount: 9500, currency: 'USD' }, { description: 'Origin THC', amount: 500, currency: 'USD' }] },
    { currency: 'USD', lines: [{ description: 'Ocean freight', amount: 9500, currency: 'USD' }, { description: 'Origin THC', amount: 500, currency: 'USD' }, { description: 'Congestion surcharge', amount: 500, currency: 'USD' }] });
  assert.deepEqual([c.agreed_total, c.invoiced_total, c.difference], [10000, 10500, 500]);
  assert.deepEqual(c.issues, ['Not in the agreed rate: Congestion surcharge USD 500']);
  const two = invoiceCompare({ total: 1000, currency: 'USD', lines: [{ description: 'Freight', amount: 1000, currency: 'USD' }] },
    { currency: 'AED', lines: [{ description: 'Freight', amount: 3672.5, currency: 'AED' }, { description: 'Freight', amount: 3672.5, currency: 'AED' }] }, { USD: 3.6725 });
  assert.ok(two.issues.some((t) => /Invoiced in AED, agreed in USD/.test(t)) && two.issues.some((t) => /Charged twice/.test(t)));
  const id = (await one(`insert into vendor_invoice_checks (job_file_id, vendor_request_id, currency, agreed_total, invoiced_total, difference, lines, issues)
     values ($1, $2, 'USD', 10000, 10500, 500, '[]', $3) returning id`, [fileId, rate.id, JSON.stringify(c.issues)])).id;
  assert.equal((await getJobFile(cora, fileId)).vendor_invoices[0].status, 'pending');
  await assert.rejects(invoiceDecision(cora, fileId, { check_id: id, decision: 'queried' }), /Say why/);
  const r: any = await invoiceDecision(cora, fileId, { check_id: id, decision: 'queried', note: 'Congestion surcharge was not agreed' });
  assert.equal(r[0].status, 'queried');
  assert.equal(Number((await one('select quoted_cost from vendor_requests where id = $1', [rate.id])).quoted_cost), 10000, 'the agreed rate stays');
});

test('point 18: documents by type and side; the same file is not saved twice; a changed one is a new version, the old kept', async () => {
  assert.deepEqual([classifyDoc('Commercial Invoice 2211.pdf', 'customer'), classifyDoc('INV-2211.pdf', 'vendor'), classifyDoc('Packing_List.pdf', 'customer'),
    classifyDoc('MSDS Chockfast.pdf', 'customer'), classifyDoc('HBL RFS123.pdf', 'vendor'), classifyDoc('MBL HLDUB3011260.pdf', 'vendor'), classifyDoc('photo.jpg', 'customer')],
    ['commercial_invoice', 'vendor_invoice', 'packing_list', 'msds', 'hbl', 'bill_of_lading', 'correspondence']);
  const db = pool();
  const a = await saveDoc(db, { fileId, name: 'Packing List.pdf', mime: 'application/pdf', buf: Buffer.from('v1'), by: cora.id, side: 'customer' });
  const again = await saveDoc(db, { fileId, name: 'PL copy.pdf', mime: 'application/pdf', buf: Buffer.from('v1'), by: cora.id, side: 'customer' });
  assert.deepEqual([again.duplicate, again.id], [true, a.id]);
  const v2 = await saveDoc(db, { fileId, name: 'Packing List rev 2.pdf', mime: 'application/pdf', buf: Buffer.from('v2'), by: cora.id, side: 'customer' });
  assert.deepEqual([v2.duplicate, v2.version, v2.doc_type], [false, 2, 'packing_list']);
  const old = await one('select replaced_at, deleted_at from jf_documents where id = $1', [a.id]);
  assert.ok(old.replaced_at && !old.deleted_at, 'the old one is kept');
});

test('point 17 end to end: the agent\'s pre-alert email — MBL and invoice read, saved, checked; verified when all matches; invoice +500 waits for a person', async () => {
  const ol = await import('../src/server/outlook');
  const { fileOnShipment } = await import('../src/server/inbox');
  const { tx } = await import('../src/server/db');
  const { prealertMails, readPrealertMail } = await import('../src/server/prealertai');
  const base = await one('select customer_id, salesman_id from job_files where id = $1', [fileId]);
  const f3 = (await createJobFile(cora, { customer_id: base.customer_id, salesman_id: base.salesman_id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_loading: 'Dublin', port_of_discharge: 'Jebel Ali', cargo_description: 'Epoxy grout', shipper: 'Ocean Grout Ltd, Shannon' })).id;
  const book = await vr.createVendorRequest(admin, { vendor_id: (await one('select vendor_id from vendor_requests where id = $1', [rate.id])).vendor_id, service: 'booking', job_file_id: f3, description: 'Book' });
  await q(`update vendor_requests set rate_request_id = $2 where id = $1`, [book.id, rate.id]);
  await q(`update job_files set stage = 'prealert_awaited', coordinator_id = $2, booking_vendor_request_id = $3, vessel_flight = 'HAPAG LLOYD', voyage = '0011', final_bl_no = 'HLDUB3011260',
    atd = '2026-12-05', eta = '2027-01-12', consignee = 'Entoen General Trading, Dubai', bl_status = 'customer_confirmed' where id = $1`, [f3, cora.id, book.id]);
  await q(`insert into job_file_containers (job_file_id, container_no, seal_no) values ($1, 'TSTU4001120', 'TS-778104')`, [f3]);
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, ms_name, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms-c', 'cora@x.ae', 'Cora', $2, $3, now() + interval '1 hour', $4) on conflict do nothing`, [cora.id, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's' });
  await q(`insert into outlook_inbox (user_id, ms_message_id, internet_message_id, from_addr, subject, received_at, status) values ($1, 'MS-pa1', '<pa1@agent>', 'ops@hl.example', 's', now(), 'filed')`, [cora.id]);
  await tx((c) => fileOnShipment(c, cora, f3, { internet_message_id: '<pa1@agent>', conversation_id: null, from_addr: 'ops@hl.example', from_name: 'Hapag Agency', to_addrs: 'cora@x.ae', cc_addrs: null,
    subject: 'Pre-alert HL30112026', received_at: new Date().toISOString(), has_attachments: true, web_link: null, body_excerpt: 'Please find the pre-alert documents.' } as any, 'tag'));
  await q(`update email_messages set attachment_count = 2 where message_id = '<pa1@agent>'`);
  ol.setNetwork((async (u: any) => {
    const s = String(u); const j = (x: any) => new Response(JSON.stringify(x), { status: 200 });
    if (/MS-pa1\/attachments\?/.test(s)) return j({ value: [{ id: 'A1', name: 'MBL HLDUB3011260.pdf', contentType: 'application/pdf', size: 900, isInline: false }, { id: 'A2', name: 'Invoice 7781.pdf', contentType: 'application/pdf', size: 900, isInline: false }] });
    if (/MS-pa1\/attachments\/A1/.test(s)) return j({ contentBytes: Buffer.alloc(900, 1).toString('base64') });
    if (/MS-pa1\/attachments\/A2/.test(s)) return j({ contentBytes: Buffer.alloc(900, 2).toString('base64') });
    return new Response('{}', { status: 404 });
  }) as typeof fetch);
  setAiNetwork((async (_u: any, init: any) => {
    const b = String(init.body);
    const input = b.includes('File: MBL') ? { kind: 'mbl', bl_no: 'HLDUB3011260', vessel: 'HAPAG LLOYD', voyage: '0011', atd: '2026-12-05', eta: '2027-01-12', pol: 'Dublin', pod: 'Jebel Ali',
      shipper: 'OCEAN GROUT LTD', consignee: 'ENTOEN GENERAL TRADING LLC', containers: [{ no: 'TSTU4001120', seal: 'TS-778104' }] }
      : { kind: 'invoice', invoice_no: '7781', invoice_currency: 'USD', invoice_lines: [{ description: 'Ocean freight', amount: 9500, currency: 'USD' }, { description: 'Origin THC', amount: 500, currency: 'USD' }, { description: 'Congestion surcharge', amount: 500, currency: 'USD' }] };
    return new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'prealert_document', input }] }), { status: 200 });
  }) as typeof fetch);
  const e = (await one(`select id from email_messages where message_id = '<pa1@agent>'`)).id;
  assert.deepEqual((await prealertMails(5)).map((m: any) => m.id), [e]);
  const r: any = await readPrealertMail(cora, e);
  assert.deepEqual([r.documents, r.diffs, r.missing], [['mbl', 'invoice'], 0, 0]);
  const g: any = await getJobFile(cora, f3);
  assert.equal(g.stage, 'prealert_verified', 'everything matches the booking: verified by itself');
  assert.deepEqual((await q(`select doc_type, side from jf_documents where email_id = $1 order by doc_type`, [e])).map((d: any) => [d.doc_type, d.side]), [['bill_of_lading', 'vendor'], ['vendor_invoice', 'vendor']]);
  assert.deepEqual([g.vendor_invoices[0].status, Number(g.vendor_invoices[0].difference)], ['pending', 500]);
  assert.deepEqual(await prealertMails(5), [], 'read once');
});
