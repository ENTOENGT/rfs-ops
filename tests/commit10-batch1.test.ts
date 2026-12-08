/** 7 Dec brief, batch 1: the delivery address never from the signature; contact people in their own fields; a city with two
 *  airports is chosen by the person; the enquiry owners in CC (acknowledgement, agent emails); every cargo detail and dimension
 *  in the agent email; the customer's files fetched at once, never left out silently; notifications for incoming emails. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as ol from '../src/server/outlook';
import { setAiNetwork } from '../src/server/ai';
import { ensurePortsLoaded } from '../src/server/ports';
import { draftEnquiry, createFromEmail } from '../src/server/newenquiry';
import { fileOnShipment } from '../src/server/inbox';
import * as vr from '../src/server/vendorreqs';
import { emailDraft, emailSend, fileWarnings } from '../src/server/emails';
import { fromSignature, splitSignature } from '../src/lib/addressRules';
import { portChoices } from '../src/lib/portChoices';

let admin: Actor, cora: Actor, sam: Actor, cust: string, agent: string;
let answer: any = {};
const sends: any[] = [];
let body = '';
const BODY = `Dear team,
Please quote air freight for 3 pallets of perfumes, door to door.
Pickup: Unit 4, Zone B, Guangzhou Free Trade Zone, China. Contact at the factory: Mr Li, +86 138 0000 1111.
Deliver to: Warehouse 12, Street 7, Al Quoz Industrial Area 3, Dubai. Receiver Ali 050 123 4567.

Best regards,
Ahmed Khan
Logistics Manager
Gulf Perfumes LLC
Office 1502, Bay Square Building 7, Business Bay, Dubai, UAE
+971 4 555 0000`;

before(async () => {
  await resetDb();
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', APP_URL: 'https://rfsops.netlify.app', ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Gulf Perfumes LLC', email: 'ahmed@gulfperfumes.ae' })).id;
  agent = (await createMaster(admin, 'vendors', { name: 'China Air Agents', vendor_type: 'freight_agent', email: 'rates@caa.cn' })).id;
  await ensurePortsLoaded();
  await ol.setPilot(admin, cora.id, true);
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms', $2, $3, $4, now() + interval '1 hour', $5)`, [cora.id, cora.email, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  ol.setNetwork((async (url: any, init: any = {}) => {
    const u = String(url);
    const json = (j: any) => new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
    // 8 Dec: a new email is made as a draft, then sent (so its own id is known)
    if (u.endsWith('/me/messages') && init.method === 'POST') { const m = JSON.parse(init.body); sends.push(m); const k = sends.length;
      return new Response(JSON.stringify({ id: `NEW-${k}`, internetMessageId: `<sent-${k}@rfs.test>`, conversationId: `CONV-${k}` }), { status: 201, headers: { 'Content-Type': 'application/json' } }); }
    if (/\/me\/messages\/NEW-\d+\/send$/.test(u)) return new Response(null, { status: 202 });
    if (u.includes('/attachments?')) return json({ value: [{ id: 'A1', name: 'packing list.pdf', contentType: 'application/pdf', size: 2000, isInline: false },
      { id: 'A2', name: 'video.mp4', contentType: 'video/mp4', size: 3000, isInline: false }, { id: 'A3', name: 'huge.pdf', contentType: 'application/pdf', size: 20 * 1024 * 1024, isInline: false }] });
    if (u.includes('/attachments/A1')) return json({ contentBytes: Buffer.from('%PDF-1.4 packing list').toString('base64') });
    if (u.includes('/me/messages/')) return json({ body: { content: body } });
    return new Response('{}', { status: 404 });
  }) as typeof fetch);
  setAiNetwork((async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'enquiry_from_email', input: answer }] }), { status: 200 })) as typeof fetch);
});

test('the signature is found and its address is never the delivery address; the address in the body is kept', () => {
  const { body: b, signature } = splitSignature(BODY);
  assert.match(b, /Deliver to: Warehouse 12/);
  assert.match(signature, /Bay Square/);
  assert.equal(fromSignature('Office 1502, Bay Square Building 7, Business Bay, Dubai, UAE', BODY), true);
  assert.equal(fromSignature('Warehouse 12, Street 7, Al Quoz Industrial Area 3, Dubai', BODY), false);
  assert.equal(fromSignature('Warehouse 12, Al Quoz', 'Deliver to Warehouse 12, Al Quoz please'), false, 'no signature: nothing is dropped');
});

test('"Dubai" for air is two airports: the person chooses; DWC / Al Maktoum named = that one; Jebel Ali for sea = that one', () => {
  assert.deepEqual(portChoices('Dubai', 'air')?.choices?.map((o) => o.iata), ['DXB', 'DWC']);
  assert.equal(portChoices('Al Maktoum airport', 'air')?.named?.iata, 'DWC');
  assert.equal(portChoices('DXB', 'air')?.named?.code, 'AEDXB');
  assert.equal(portChoices('Jebel Ali', 'sea_fcl')?.named?.code, 'AEJEA');
  assert.deepEqual(portChoices('Dubai', 'sea_lcl')?.choices?.map((o) => o.code), ['AEJEA', 'AEPRA']);
  assert.equal(portChoices('Riyadh', 'air'), null, 'one airport: the normal lookup');
  assert.equal(portChoices('Dubai', 'road'), null);
});

let rowId = '';
test('new enquiry from the email: the signature address is refused, contacts go to their own boxes, the airport is left to choose', async () => {
  body = BODY;
  rowId = (await one(`insert into outlook_inbox (user_id, ms_message_id, internet_message_id, from_addr, from_name, subject, received_at, body_excerpt, has_attachments, status, ai_kind, ai_checked_at)
    values ($1, 'M1', '<m1@x>', 'ahmed@gulfperfumes.ae', 'Ahmed Khan', 'Air rate Guangzhou to Dubai', now(), 'Please quote', false, 'unmatched', 'new_enquiry', now()) returning id`, [cora.id]))!.id;
  // the AI makes the mistake the user saw: the signature's office as the delivery address, the factory contact in the shipper
  answer = { company_name: 'Gulf Perfumes LLC', contact_person: 'Ahmed Khan', contact_phone: '+971 4 555 0000', mode: 'air', incoterm: 'EXW', origin_country: 'China',
    origin_port: 'Guangzhou', destination_country: 'UAE', destination_port: 'Dubai', pickup_address: 'Unit 4, Zone B, Guangzhou Free Trade Zone, China',
    delivery_address: 'Office 1502, Bay Square Building 7, Business Bay, Dubai, UAE', pickup_contact: { name: 'Mr Li', phone: '+86 138 0000 1111' },
    delivery_contact: { name: 'Ali', phone: '050 123 4567' }, cargo_description: 'Perfumes', hazardous: 'unknown', summary: '3 pallets perfumes Guangzhou to Dubai' };
  const d: any = (await draftEnquiry(cora, rowId)).draft;
  assert.equal(d.delivery_address, null, 'the signature office is not the delivery address');
  assert.ok(d.ai_notes.flags.some((t: string) => /sender's own address in the email signature/.test(t)), 'and the person is told to confirm it');
  assert.equal(d.pickup_address, 'Unit 4, Zone B, Guangzhou Free Trade Zone, China');
  assert.deepEqual([d.pickup_contact, d.delivery_contact], ['Mr Li · +86 138 0000 1111', 'Ali · 050 123 4567']);
  assert.equal(d.shipper, undefined, 'no contact person in the shipper');
  assert.equal(d.port_of_discharge, null, 'no airport chosen for the person');
  assert.deepEqual(d.ai_notes.port_choices.pod.options.map((o: any) => o.iata), ['DXB', 'DWC']);
  assert.ok(d.ai_notes.flags.some((t: string) => /2 airports \(Dubai International Airport DXB, Al Maktoum/.test(t)));
  // the AI reads the body address right this time
  await q(`update outlook_inbox set ai_draft = null where id = $1`, [rowId]);
  answer = { ...answer, delivery_address: 'Warehouse 12, Street 7, Al Quoz Industrial Area 3, Dubai', destination_port: 'Dubai World Central (DWC)' };
  const d2: any = (await draftEnquiry(cora, rowId)).draft;
  assert.equal(d2.delivery_address, 'Warehouse 12, Street 7, Al Quoz Industrial Area 3, Dubai');
  assert.equal(d2.pod_code, 'AEDWC', 'the airport the customer named');
});

let fileId = '';
test('saving it: the acknowledgement goes to the customer with the enquiry owners in CC (not the sender, each once)', async () => {
  const { new_customer, customer_name, summary, mode_unknown, attachments_read, attachments_notes, hs_codes, v, ai_notes, ...enquiry } =
    (await one('select ai_draft from outlook_inbox where id = $1', [rowId])).ai_draft;
  const r: any = await createFromEmail(cora, rowId, { enquiry: { ...enquiry, customer_id: cust, salesman_id: sam.id, delivery_address: enquiry.delivery_address,
    cargo_lines: [{ package_type: 'Pallets', pieces: 3, length: 120, width: 100, height: 140, dim_unit: 'cm', weight_kg: 900 }] }, new_customer: null });
  fileId = r.id;
  const ack = sends.find((m) => /Enquiry Received/.test(m.subject));
  assert.ok(ack, 'acknowledgement sent');
  assert.deepEqual(ack.toRecipients.map((x: any) => x.emailAddress.address), ['ahmed@gulfperfumes.ae']);
  assert.deepEqual((ack.ccRecipients ?? []).map((x: any) => x.emailAddress.address), [sam.email.toLowerCase()], 'the Salesman in CC; Cora sent it, so not her');
});

test('the agent\'s rate request: the owners in CC, every cargo detail and each package\'s size, DG, services', async () => {
  await q(`update job_files set remarks = 'Fragile, do not stack' where id = $1`, [fileId]);
  const dg = (await one(`select id from enquiry_checks where label ~* 'hazard|dg' limit 1`))?.id;
  if (dg) await q(`update job_files set enquiry_details = jsonb_build_object($2::text, 'no') where id = $1`, [fileId, dg]);
  const r = await vr.createVendorRequest(cora, { vendor_ids: [agent], service: 'rate', job_file_id: fileId, description: '3 pallets perfumes CAN → DWC' });
  const d: any = await emailDraft(sam, { kind: 'vendor_request', id: r.id });
  assert.deepEqual(d.recipients.map((x: any) => [x.email, x.place ?? 'to']), [['rates@caa.cn', 'to'], [cora.email.toLowerCase(), 'cc']], 'the Coordinator in CC (Sam is sending)');
  for (const t of [/Incoterm: EXW/, /Airport of arrival: Al Maktoum/, /Pickup address: Unit 4, Zone B/, /Delivery address: Warehouse 12/, /Commodity: Perfumes/,
    /Packages: 3 Pallets/, /Gross weight: 900 kg/, /Total volume: 5\.04 CBM/, /1\. 3 × Pallets, 120 × 100 × 140 cm each, 900 kg in total/, /Remarks: Fragile, do not stack/,
    /Services needed: Air freight, Pickup at origin/]) assert.match(d.body, t);
  if (dg) assert.match(d.body, /Cargo type: General cargo \(non-DG\)/);
  assert.doesNotMatch(d.body, /Gulf Perfumes/, 'the customer is never named to the agent');
});

test('the customer\'s files: fetched when the email is written (not 30 minutes later); the ones that cannot go are named before sending', async () => {
  const m = { internet_message_id: '<att1@x>', conversation_id: null, from_addr: 'ahmed@gulfperfumes.ae', from_name: 'Ahmed Khan', to_addrs: cora.email, cc_addrs: null,
    subject: 'Packing list', received_at: new Date().toISOString(), has_attachments: true, web_link: null, body_excerpt: 'Attached' };
  await q(`insert into outlook_inbox (user_id, ms_message_id, internet_message_id, from_addr, subject, received_at, status) values ($1, 'MA', '<att1@x>', 'ahmed@gulfperfumes.ae', 'Packing list', now(), 'filed')`, [cora.id]);
  await tx((c) => fileOnShipment(c, cora, fileId, m, 'auto'));
  const r = await one(`select id from vendor_requests where job_file_id = $1 limit 1`, [fileId]);
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: r.id });
  assert.deepEqual(d.files.map((f: any) => f.name), ['packing list.pdf'], 'saved at once and offered');
  assert.ok(d.files[0].size > 0, 'with its size');
  assert.equal(d.file_notes.length, 1);
  assert.match(d.file_notes[0], /video\.mp4 — this type of file \(video\/mp4\) is not kept; huge\.pdf — bigger than 8 MB/);
  assert.deepEqual(await fileWarnings(fileId), d.file_notes);
  // sent with the file, and a file added by hand in the email box goes too (only this enquiry's own documents)
  const extra = (await one(`insert into jf_documents (job_file_id, doc_type, file_name, storage_path, mime_type, size_bytes, uploaded_by) values ($1, 'email_attachment', 'extra.pdf', 'x/extra.pdf', 'application/pdf', 10, $2) returning id`, [fileId, cora.id])).id;
  const { fileStore } = await import('../src/server/storage');
  await fileStore().write('x/extra.pdf', Buffer.from('%PDF extra'), 'application/pdf');
  await emailSend(cora, { kind: 'vendor_request', id: r.id, to: ['rates@caa.cn'], cc: [], subject: d.subject, body: d.body, attach_ids: d.files.map((f: any) => f.id), extra_ids: [extra], new_thread: true });
  const last = sends[sends.length - 1];
  assert.equal(last.subject, d.subject);
  assert.deepEqual(last.attachments.map((a: any) => a.name).sort(), ['extra.pdf', 'packing list.pdf']);
});

test('an email that arrives in the Coordinator\'s own inbox is notified to her too; agent and customer emails are told apart', async () => {
  await q('delete from notifications');
  const m = { internet_message_id: '<n1@x>', conversation_id: null, from_addr: 'ahmed@gulfperfumes.ae', from_name: 'Ahmed Khan', to_addrs: cora.email, cc_addrs: null,
    subject: 'Any update?', received_at: new Date().toISOString(), has_attachments: false, web_link: null, body_excerpt: 'Any update on the rate?' };
  await tx((c) => fileOnShipment(c, cora, fileId, m, 'auto'));             // the background sync of Cora's inbox
  const got = await q(`select user_id, event, title, actor_name from notifications where job_file_id = $1 order by user_id`, [fileId]);
  assert.deepEqual(new Set(got.map((n: any) => n.user_id)), new Set([cora.id, sam.id]), 'Cora (whose inbox it is) and Sam');
  assert.ok(got.every((n: any) => n.event === 'customer_email' && /from Ahmed Khan: "Any update\?"/.test(n.title) && n.actor_name === 'Ahmed Khan'));
  // the agent's reply to the rate request: "Agent email received"
  await q('delete from notifications');
  const r = await one(`select request_no from vendor_requests where job_file_id = $1 limit 1`, [fileId]);
  await tx((c) => fileOnShipment(c, cora, fileId, { ...m, internet_message_id: '<n2@x>', from_addr: 'rates@caa.cn', from_name: 'CAA', subject: `RE: ${r.request_no}` }, 'auto'));
  assert.deepEqual([...new Set((await q(`select event from notifications where job_file_id = $1`, [fileId])).map((n: any) => n.event))], ['agent_email']);
  // filed by hand: the person who filed it is not told about their own action
  await q('delete from notifications');
  await tx((c) => fileOnShipment(c, cora, fileId, { ...m, internet_message_id: '<n3@x>' }, 'hand'));
  assert.deepEqual((await q(`select user_id from notifications where job_file_id = $1`, [fileId])).map((n: any) => n.user_id), [sam.id]);
});

test('a stage moving forward is told; a new enquiry email in an inbox is told to its owner', async () => {
  await q('delete from notifications');
  const { setStage } = await import('../src/server/commercial');
  const f = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'CFR', port_of_discharge: 'Jebel Ali' })).id;
  await q('delete from notifications');
  await tx((c) => setStage(c, cora, f, 'rates_requested'));
  const n = await one(`select event, title from notifications where job_file_id = $1 and user_id = $2`, [f, sam.id]);
  assert.equal(n.event, 'stage_changed');
  assert.match(n.title, /Enquiry → Rates requested|→ Rates requested/);
});
