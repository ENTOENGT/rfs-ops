/** 7 Dec brief, batch 2: agents by country; replying to an agent inside the CRM; the 2 h / 3 h reminders (two at most, never by
 *  themselves, UAE working hours); the sent tick comes from Outlook's answer (the send returns at once with who it went to). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as ol from '../src/server/outlook';
import * as vr from '../src/server/vendorreqs';
import { fileOnShipment } from '../src/server/inbox';
import { emailDraft, emailSend } from '../src/server/emails';
import { saveCoverage, vendorDirectory } from '../src/server/agents';
import { ensurePortsLoaded } from '../src/server/ports';
import { runAgentChase, workMinutes } from '../src/server/chase';

let admin: Actor, cora: Actor, sam: Actor, cust: string, fileId: string, de: string, de2: string, cn: string;
const sends: any[] = [];
before(async () => {
  await resetDb();
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', APP_URL: 'https://rfsops.netlify.app' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Machines', email: 'buy@desert.ae', country_code: 'ae', city: 'Dubai', customer_type: 'direct' })).id;
  de = (await createMaster(admin, 'vendors', { name: 'Hamburg Freight GmbH', vendor_type: 'freight_agent', email: 'rates@hhfreight.de', contact_person: 'Jan Meyer', country_code: 'DE', city: 'Hamburg' })).id;
  de2 = (await createMaster(admin, 'vendors', { name: 'Euro Cargo BV', vendor_type: 'freight_agent', email: 'quotes@eurocargo.nl', country_code: 'NL', city: 'Rotterdam' })).id;
  cn = (await createMaster(admin, 'vendors', { name: 'Shenzhen Link', vendor_type: 'freight_agent', email: 'sales@szlink.cn', country_code: 'CN', city: 'Shenzhen' })).id;
  await ensurePortsLoaded();
  await saveCoverage(admin, de2, { scope: 'country', country_code: 'DE', priority: 1, modes: ['sea_fcl'] });   // the Dutch agent also covers Germany, preferred
  await ol.setPilot(admin, cora.id, true);
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms', $2, $3, $4, now() + interval '1 hour', $5)`, [cora.id, cora.email, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  ol.setNetwork((async (url: any, init: any = {}) => {
    const u = String(url);
    // 8 Dec: a new email is made as a draft, then sent (so its own id is known)
    if (u.endsWith('/me/messages') && init.method === 'POST') { const m = JSON.parse(init.body); sends.push(m); const k = sends.length;
      return new Response(JSON.stringify({ id: `NEW-${k}`, internetMessageId: `<sent-${k}@rfs.test>`, conversationId: `CONV-${k}` }), { status: 201, headers: { 'Content-Type': 'application/json' } }); }
    if (/\/me\/messages\/NEW-\d+\/send$/.test(u)) return new Response(null, { status: 202 });
    return new Response('{"value":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch);
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_loading: 'Hamburg', port_of_discharge: 'Jebel Ali', cargo_description: 'Machine parts 1x40HC' })).id;
});

test('agents by country: based there or covering it; contact, city, modes and preferred are given', async () => {
  const d: any = await vendorDirectory(cora);
  const inDE = d.vendors.filter((v: any) => v.country_code === 'DE' || v.covers.includes('DE')).map((v: any) => v.name);
  assert.deepEqual(inDE, ['Euro Cargo BV', 'Hamburg Freight GmbH']);
  const nl = d.vendors.find((v: any) => v.name === 'Euro Cargo BV');
  assert.deepEqual([nl.city, nl.country_code, nl.preferred, nl.modes], ['Rotterdam', 'NL', true, ['sea_fcl']]);
  assert.ok(d.countries.some((c: any) => c.code === 'DE') && d.countries.some((c: any) => c.code === 'CN'));
  assert.ok(!d.vendors.some((v: any) => v.country_code === 'CN' && v.covers.includes('DE')));
});

test('working hours: Monday–Friday 09:00–18:00 Dubai time; weekends and nights do not count', () => {
  const at = (s: string) => new Date(`${s}+04:00`);
  assert.equal(workMinutes(at('2026-12-07T10:00:00'), at('2026-12-07T12:00:00')), 120, 'Monday morning');
  assert.equal(workMinutes(at('2026-12-11T17:00:00'), at('2026-12-14T10:00:00')), 120, 'Friday 17:00 → Monday 10:00');
  assert.equal(workMinutes(at('2026-12-12T10:00:00'), at('2026-12-13T16:00:00')), 0, 'Saturday and Sunday');
  assert.equal(workMinutes(at('2026-12-07T20:00:00'), at('2026-12-08T08:00:00')), 0, 'the night');
});

let reqId = '';
test('rate request sent → 2 working hours without a reply → the owners are told once → reminder 1 → 3 hours → reminder 2 → no more', async () => {
  const r = await vr.createVendorRequest(cora, { vendor_ids: [de], service: 'rate', job_file_id: fileId, description: '1x40HC Hamburg → Jebel Ali' });
  reqId = r.id;
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: reqId });
  const sent: any = await emailSend(cora, { kind: 'vendor_request', id: reqId, to: ['rates@hhfreight.de'], cc: [], subject: d.subject, body: d.body, new_thread: true });
  assert.deepEqual(sent.to, ['rates@hhfreight.de'], 'the send answers with who it went to — the tick shows from that');
  assert.ok((await one('select chase_from from vendor_requests where id = $1', [reqId])).chase_from, 'the clock started');
  // 8 Dec (point 2): a person may send a reminder before the automatic one is due — it does not touch the automatic sequence
  const early: any = await emailDraft(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder' });
  assert.match(early.body, /Gentle reminder on our rate request VR-\d+ \(reminder 1\)/);
  await emailSend(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder', to: ['rates@hhfreight.de'], cc: [], subject: early.subject, body: early.body, new_thread: true });
  assert.equal((await one('select reminders_sent from vendor_requests where id = $1', [reqId])).reminders_sent, 0, 'the automatic count is untouched');
  // Monday 09:00 sent; 11:01 → due
  await q(`update vendor_requests set chase_from = '2026-12-07T09:00:00+04:00' where id = $1`, [reqId]);
  await q('delete from notifications');
  assert.equal((await runAgentChase(new Date('2026-12-07T10:59:00+04:00'))).told, 0, '1 h 59 m: not yet');
  assert.equal((await runAgentChase(new Date('2026-12-07T11:01:00+04:00'))).told, 1);
  assert.equal((await runAgentChase(new Date('2026-12-07T11:30:00+04:00'))).told, 0, 'told once');
  const n = await q(`select user_id, title from notifications where event = 'reminder_due' order by user_id`);
  assert.deepEqual(new Set(n.map((x: any) => x.user_id)), new Set([cora.id, sam.id]));
  assert.match(n[0].title, /Hamburg Freight GmbH has not answered VR-\d+ in 2 working hours — send reminder 1 of 2/);
  // reminder 1: same subject (same conversation — 9 Dec: as a reply in the agent's thread), says which reminder
  const r1: any = await emailDraft(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder' });
  assert.equal(r1.subject, `RE: ${d.subject}`);
  assert.match(r1.body, /Gentle reminder on our rate request VR-\d+ \(reminder 2\)/, 'numbered with every reminder this agent got');
  await emailSend(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder', to: ['rates@hhfreight.de'], cc: [], subject: r1.subject, body: r1.body, new_thread: true });
  assert.equal((await one('select reminders_sent from vendor_requests where id = $1', [reqId])).reminders_sent, 1);
  const again: any = await emailDraft(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder' });   // by hand, any time
  assert.match(again.body, /\(reminder 3\)/);
  // 3 working hours after reminder 1 (Friday 16:00 → Monday 10:00 = 3 h)
  await q(`update vendor_requests set chase_from = '2026-12-11T16:00:00+04:00' where id = $1`, [reqId]);
  assert.equal((await runAgentChase(new Date('2026-12-14T09:30:00+04:00'))).told, 0, '2 h 30 m');
  assert.equal((await runAgentChase(new Date('2026-12-14T10:01:00+04:00'))).told, 1);
  const r2: any = await emailDraft(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder' });
  await emailSend(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder', to: ['rates@hhfreight.de'], cc: [], subject: r2.subject, body: r2.body, new_thread: true });
  await q(`update vendor_requests set chase_from = now() - interval '30 days' where id = $1`, [reqId]);
  assert.equal((await runAgentChase()).told, 0, 'after reminder 2: nothing more');
  assert.ok(await emailDraft(cora, { kind: 'vendor_request', id: reqId, update: 'agent_reminder' }), 'a person can still send one by hand');
  assert.equal((await one('select reminders_sent from vendor_requests where id = $1', [reqId])).reminders_sent, 2, 'the automatic sequence stopped at 2');
});

test('the agent answers (any email) → the reminders end; "Stop reminders" ends them too', async () => {
  const r = await vr.createVendorRequest(cora, { vendor_ids: [de2], service: 'rate', job_file_id: fileId, description: '1x40HC Hamburg → Jebel Ali' });
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: r.id });
  await emailSend(cora, { kind: 'vendor_request', id: r.id, to: ['quotes@eurocargo.nl'], cc: [], subject: d.subject, body: d.body, new_thread: true });
  await q(`update vendor_requests set chase_from = now() - interval '30 days' where id = $1`, [r.id]);
  await tx((c) => fileOnShipment(c, cora, fileId, { internet_message_id: '<ack1@x>', conversation_id: null, from_addr: 'quotes@eurocargo.nl', from_name: 'Euro Cargo', to_addrs: cora.email,
    cc_addrs: null, subject: `RE: ${r.request_no}`, received_at: new Date().toISOString(), has_attachments: false, web_link: null, body_excerpt: 'Received, will revert' }, 'auto'));
  await q('delete from notifications');
  await runAgentChase();
  assert.equal((await one(`select count(*)::int n from notifications where event = 'reminder_due' and vendor_request_id = $1`, [r.id])).n, 0);
  // stop by hand
  const r3 = await vr.createVendorRequest(cora, { vendor_ids: [cn], service: 'rate', job_file_id: fileId, description: 'x' });
  await q(`update vendor_requests set chase_from = now() - interval '30 days' where id = $1`, [r3.id]);
  await vr.vendorRequestAction(cora, r3.id, { what: 'stop_reminders' });
  await runAgentChase();
  assert.equal((await one(`select count(*)::int n from notifications where event = 'reminder_due' and vendor_request_id = $1`, [r3.id])).n, 0);
});

test('the agent asks for something → reply from the CRM: to the agent, the others in CC with the owners, kept on the enquiry and the request', async () => {
  const no = (await one('select request_no from vendor_requests where id = $1', [reqId])).request_no;
  await tx((c) => fileOnShipment(c, cora, fileId, { internet_message_id: '<ask1@x>', conversation_id: null, from_addr: 'rates@hhfreight.de', from_name: 'Jan Meyer',
    to_addrs: cora.email, cc_addrs: 'ops@hhfreight.de', subject: `RE: ${no} rate request`,
    received_at: new Date().toISOString(), has_attachments: false, web_link: null, body_excerpt: 'Please send the cargo weight and the HS code.' }, 'auto'));
  const e = await one(`select id, vendor_request_id from email_messages where message_id = '<ask1@x>'`);
  assert.equal(e.vendor_request_id, reqId, 'matched to the rate request');
  const d: any = await emailDraft(sam, { kind: 'reply', id: e.id });
  assert.deepEqual(d.recipients.map((x: any) => [x.email, x.place]), [['rates@hhfreight.de', 'to'], ['ops@hhfreight.de', 'cc'], [cora.email.toLowerCase(), 'cc']]);
  assert.match(d.subject, /^RE: \[ENQ-[^\]]+\] Shipment Enquiry .* – Our ref\. VR-\d+$/);   // 9 Dec: the agent thread's own subject
  assert.match(d.body, /^Dear Jan,/);
  assert.equal(d.upload_file_id, fileId, 'files can be added');
  await emailSend(cora, { kind: 'reply', id: e.id, to: ['rates@hhfreight.de'], cc: ['ops@hhfreight.de'], subject: d.subject, body: 'Dear Jan,\n\nWeight 12,000 kg, HS 8483.\n\nRegards', new_thread: true });
  const out = await one(`select vendor_request_id, subject, status from email_messages where job_file_id = $1 and direction = 'out' order by created_at desc limit 1`, [fileId]);
  assert.deepEqual([out.vendor_request_id, out.subject, out.status], [reqId, d.subject, 'sent']);
  assert.ok(await one(`select 1 from vendor_request_events where request_id = $1 and title = 'Replied to the agent'`, [reqId]));
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Replied to the agent from RFS CRM'`, [fileId]));
});
