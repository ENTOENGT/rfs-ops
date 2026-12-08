/** 8 Dec brief: (1) export customers / vendors; (2) a reminder by hand any time; (3) quotation follow-up; (4) the quotation's
 *  buttons by status and role; (5) Superadmin delete / restore; (6) one continuous conversation with the customer and one per
 *  vendor — against a simulated Outlook mailbox that keeps every email and answers "reply" the way Outlook does. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster, exportMaster } from '../src/server/masters';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import * as ol from '../src/server/outlook';
import * as vr from '../src/server/vendorreqs';
import * as qt from '../src/server/quotations';
import { fileOnShipment } from '../src/server/inbox';
import { emailDraft, emailSend, listEmails } from '../src/server/emails';
import { runQuoteFollowups } from '../src/server/chase';
import { deleteImpact, deleteRecord, listDeleted, restoreRecord } from '../src/server/deletion';
import { quotationPdf } from '../src/server/quotepdf';

let admin: Actor, cora: Actor, sam: Actor, cust: string, vA: string, vB: string, fileId: string;
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

// ------------------------------------------------------------ a small Outlook: messages by internet id, reply keeps the conversation
type Mail = { id: string; imid: string; conv: string; to: string[]; subject: string; replyTo: string | null; sent: boolean };
const box = new Map<string, Mail>();                         // by Outlook id
const byImid = (i: string) => [...box.values()].find((m) => m.imid === i);
const log: Mail[] = [];                                      // what was sent, in order
let k = 0;
const json = (j: any, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'Content-Type': 'application/json' } });
const fake = (async (url: any, init: any = {}) => {
  const u = decodeURIComponent(String(url));
  if (u.endsWith('/me/messages') && init.method === 'POST') {
    const b = JSON.parse(init.body); k++;
    const m: Mail = { id: `NEW-${k}`, imid: `<new-${k}@rfs.test>`, conv: `CONV-${k}`, to: b.toRecipients.map((r: any) => r.emailAddress.address), subject: b.subject, replyTo: null, sent: false };
    box.set(m.id, m); return json({ id: m.id, internetMessageId: m.imid, conversationId: m.conv }, 201);
  }
  const f = /internetMessageId eq '(.+?)'/.exec(u);
  if (f) { const m = byImid(f[1]); return json({ value: m && (m.sent || m.id.startsWith('IN-')) ? [{ id: m.id }] : [] }); }
  const cr = /\/me\/messages\/([^/]+)\/createReply$/.exec(u);
  if (cr) { const o = box.get(cr[1])!; k++;
    const m: Mail = { id: `R-${k}`, imid: `<reply-${k}@rfs.test>`, conv: o.conv, to: [], subject: `RE: ${o.subject.replace(/^RE: /, '')}`, replyTo: o.imid, sent: false };
    box.set(m.id, m); return json({ id: m.id, subject: m.subject, internetMessageId: m.imid, conversationId: m.conv, body: { content: '' } }); }
  const pa = /\/me\/messages\/(R-\d+)$/.exec(u);
  if (pa && init.method === 'PATCH') { box.get(pa[1])!.to = JSON.parse(init.body).toRecipients.map((r: any) => r.emailAddress.address); return json({}); }
  if (/\/attachments$/.test(u)) return json({});
  const se = /\/me\/messages\/([^/]+)\/send$/.exec(u);
  if (se) { const m = box.get(se[1])!; m.sent = true; log.push(m); return new Response(null, { status: 202 }); }
  return json({ value: [] });
}) as typeof fetch;
/** An email that arrived in the mailbox (the customer's enquiry, a vendor's reply), filed on the enquiry. */
async function arrives(from: string, subject: string, conv: string, replyOf?: string) {
  k++; const m: Mail = { id: `IN-${k}`, imid: `<in-${k}@ext.test>`, conv, to: [cora.email], subject, replyTo: replyOf ?? null, sent: true };
  box.set(m.id, m);
  await tx((c) => fileOnShipment(c, cora, fileId, { internet_message_id: m.imid, conversation_id: conv, from_addr: from, from_name: from, to_addrs: cora.email, cc_addrs: null,
    subject, received_at: new Date(Date.now() - 60_000).toISOString(), has_attachments: false, web_link: null, body_excerpt: 'text' }, 'auto'));
  return m;
}
const send = async (b: any) => { const d: any = await emailDraft(cora, b); return emailSend(cora, { ...b, to: d.recipients.filter((r: any) => r.place !== 'cc' && r.side !== 'ours').map((r: any) => r.email),
  cc: [], subject: d.subject, body: d.body }); };
const last = () => log[log.length - 1];

before(async () => {
  await resetDb();
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', APP_URL: 'https://rfsops.netlify.app' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Machines', email: 'buy@desert.ae', country_code: 'AE', city: 'Dubai', customer_type: 'direct', contact_person: 'Omar' })).id;
  vA = (await createMaster(admin, 'vendors', { name: 'Hamburg Freight', vendor_type: 'freight_agent', email: 'rates@hhfreight.de', country_code: 'DE', city: 'Hamburg' })).id;
  vB = (await createMaster(admin, 'vendors', { name: 'Euro Cargo', vendor_type: 'freight_agent', email: 'quotes@eurocargo.nl', country_code: 'NL', city: 'Rotterdam' })).id;
  await ol.setPilot(admin, cora.id, true);
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms', $2, $3, $4, now() + interval '1 hour', $5)`, [cora.id, cora.email, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  ol.setNetwork(fake);
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_loading: 'Hamburg', port_of_discharge: 'Jebel Ali', destination: 'Dubai', cargo_description: 'Machine parts 1x40HC' })).id;
});

// ------------------------------------------------------------ (6) threads
let enq: Mail, reqA: string, reqB: string, qid: string;
test('two vendors: each gets its own conversation; a reminder and a reply to its question stay in that vendor\'s conversation', async () => {
  enq = await arrives('buy@desert.ae', 'Rate request Hamburg to Jebel Ali', 'CONV-CUST');
  reqA = (await vr.createVendorRequest(cora, { vendor_id: vA, service: 'rate', job_file_id: fileId, description: '1x40HC' })).id;
  reqB = (await vr.createVendorRequest(cora, { vendor_id: vB, service: 'rate', job_file_id: fileId, description: '1x40HC' })).id;
  await send({ kind: 'vendor_request', id: reqA }); const a1 = last();
  await send({ kind: 'vendor_request', id: reqB }); const b1 = last();
  assert.deepEqual([a1.replyTo, b1.replyTo, a1.conv !== b1.conv], [null, null, true], 'two new conversations');
  assert.deepEqual([a1.to, b1.to], [['rates@hhfreight.de'], ['quotes@eurocargo.nl']]);
  // a reminder to A before A answered: continues A's own conversation (our first email), never B's or the customer's
  await send({ kind: 'vendor_request', id: reqA, update: 'agent_reminder' });
  assert.deepEqual([last().replyTo, last().conv, last().to], [a1.imid, a1.conv, ['rates@hhfreight.de']]);
  // A asks a question from another address, in its conversation, without our reference: tied to A's request by the conversation
  const ask = await arrives('ops@hhfreight-group.com', 'RE: please confirm cargo ready date', a1.conv, a1.imid);
  const e = await one('select id, vendor_request_id from email_messages where message_id = $1', [ask.imid]);
  assert.equal(e.vendor_request_id, reqA);
  // the reply from the CRM answers that email, in A's conversation
  const r: any = await emailDraft(cora, { kind: 'reply', id: e.id });
  await emailSend(cora, { kind: 'reply', id: e.id, to: ['ops@hhfreight-group.com'], cc: [], subject: r.subject, body: 'Cargo ready 15 Dec.' });
  assert.deepEqual([last().replyTo, last().conv], [ask.imid, a1.conv]);
  // B's next email (a reminder) is still B's conversation
  await send({ kind: 'vendor_request', id: reqB, update: 'agent_reminder' });
  assert.deepEqual([last().replyTo, last().conv], [b1.imid, b1.conv]);
  // the sent emails know their own ids now
  assert.ok(await one(`select 1 from email_messages where message_id = $1 and direction = 'out' and vendor_request_id = $2`, [a1.imid, reqA]));
});

test('customer: two quotations, a revision and a follow-up all continue the customer\'s conversation — never a vendor in it', async () => {
  const mk = async () => {
    const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
      lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2000', margin_type: 'percent', margin_value: '10' }] })).id;
    if ((await one('select status from quotations where id = $1', [id])).status !== 'approved') await qt.quotationAction(admin, id, { action: 'approve' });
    return id;
  };
  qid = await mk();
  await send({ kind: 'quotation', id: qid }); const q1 = last();
  assert.deepEqual([q1.replyTo, q1.conv, q1.to], [enq.imid, 'CONV-CUST', ['buy@desert.ae']], 'the first quotation answers the customer\'s enquiry');
  const q2id = await mk();
  await send({ kind: 'quotation', id: q2id });
  assert.deepEqual([last().replyTo, last().conv], [q1.imid, 'CONV-CUST'], 'the second quotation continues it (from our last email)');
  // revised quotation
  await qt.quotationAction(cora, qid, { action: 'revise', reason: 'Better rate' });
  await qt.quotationAction(admin, qid, { action: 'submit' }).catch(() => {});
  if ((await one('select status from quotations where id = $1', [qid])).status !== 'approved') await qt.quotationAction(admin, qid, { action: 'approve' });
  await send({ kind: 'quotation', id: qid });
  assert.equal(last().conv, 'CONV-CUST');
  assert.match(last().subject, /^RE: /);
  // follow-up
  await send({ kind: 'quotation', id: qid, update: 'quotation_followup' });
  assert.equal(last().conv, 'CONV-CUST');
  assert.ok(log.filter((m) => m.conv === 'CONV-CUST').every((m) => m.to.every((t) => !/hhfreight|eurocargo/.test(t))), 'no vendor in the customer\'s conversation');
  // the timeline: one customer conversation, one per vendor
  const L: any = await listEmails(cora, fileId);
  const threads = new Set(L.rows.map((m: any) => m.thread_vendor ?? 'Customer'));
  assert.deepEqual([...threads].sort(), ['Customer', 'Euro Cargo', 'Hamburg Freight']);
  assert.ok(L.rows.filter((m: any) => m.thread_vendor === 'Hamburg Freight').length >= 4, 'request, reminder, question, reply');
});

// ------------------------------------------------------------ (3) follow-up
test('quotation follow-up: last and next dates, told once when due, cleared by the follow-up, on both histories', async () => {
  let g: any = await qt.getQuotation(cora, qid);
  assert.equal(g.can.follow_up, true);
  assert.equal(g.followup.count, 1);
  await assert.rejects(qt.quotationAction(cora, qid, { action: 'set_followup', date: D(-1) }), /from today on/);
  await qt.quotationAction(cora, qid, { action: 'set_followup', date: D(0), note: 'Customer travelling, call Thursday' });
  g = await qt.getQuotation(cora, qid);
  assert.deepEqual([String(g.followup.next_on).slice(0, 10), g.followup.note], [D(0), 'Customer travelling, call Thursday']);
  await q('delete from notifications');
  assert.equal((await runQuoteFollowups()).told, 1);
  assert.equal((await runQuoteFollowups()).told, 0, 'told once');
  const n = await q(`select user_id, title from notifications where quotation_id = $1`, [qid]);
  assert.ok(n.some((x: any) => x.user_id === sam.id) && /Follow up quotation Q-\d+ with the customer — Customer travelling/.test(n[0].title));
  await send({ kind: 'quotation', id: qid, update: 'quotation_followup' });
  g = await qt.getQuotation(cora, qid);
  assert.deepEqual([g.followup.count, g.followup.next_on], [2, null], 'the follow-up sent today clears the planned date');
  assert.ok(g.events.some((e: any) => e.title === 'Follow-up sent to the customer'));
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Quotation follow-up sent to the customer'`, [fileId]));
});

// ------------------------------------------------------------ (2) reminder by hand, any time
test('a vendor reminder by hand right after the request (not due) goes out; the automatic schedule is untouched', async () => {
  const r = (await vr.createVendorRequest(cora, { vendor_id: vB, service: 'rate', job_file_id: fileId, description: 'LCL option' })).id;
  await send({ kind: 'vendor_request', id: r });
  await send({ kind: 'vendor_request', id: r, update: 'agent_reminder' });
  assert.match(last().subject, /^RE: /, 'in the same conversation');
  assert.equal((await one('select reminders_sent from vendor_requests where id = $1', [r])).reminders_sent, 0);
  const rec = await one(`select from_addr, to_addrs, sent_at, message_id, created_by_name from email_messages where vendor_request_id = $1 and template_key = 'agent_reminder'`, [r]);
  assert.ok(rec.sent_at && rec.message_id && rec.to_addrs === 'quotes@eurocargo.nl' && rec.created_by_name === 'Cora Coord', 'date, sender, recipient and reference kept');
});

// ------------------------------------------------------------ (4) buttons by status and role
test('the quotation\'s buttons follow its status and the person\'s role; expired keeps PDF / Print; drafts can be previewed', async () => {
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
    lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '1000', margin_type: 'percent', margin_value: '2' }] })).id;   // low margin: stays a draft
  const can = async (a: Actor) => (await qt.getQuotation(a, id) as any).can;
  let c = await can(cora);
  if ((await one('select status from quotations where id = $1', [id])).status === 'draft') {
    assert.deepEqual([c.edit, c.submit, c.preview, c.email, c.customer_copy, c.follow_up, c.delete], [true, true, true, false, false, false, false]);
    const pdf = await quotationPdf(cora, id, undefined, true);
    assert.ok(pdf.bytes.length > 1000, 'a draft PDF can be made for a preview');
    assert.match((await qt.customerCopy(cora, id, 'print', undefined, true) as any).stamp, /^DRAFT/);
    await assert.rejects(qt.customerCopy(cora, id), /Only an approved quotation/, 'without preview the customer copy still waits for approval');
    await assert.rejects(emailDraft(cora, { kind: 'quotation', id }), /Only an approved quotation/);
    await qt.quotationAction(cora, id, { action: 'submit' });
    await qt.quotationAction(admin, id, { action: 'approve' }).catch(() => {});
    if ((await one('select status from quotations where id = $1', [id])).status === 'pending_approval') await qt.quotationAction(admin, id, { action: 'salesman_approve' });
  }
  c = await can(cora);
  assert.deepEqual([c.email, c.follow_up, c.accept, c.revise, c.customer_copy, c.send, c.cancel, c.delete], [true, true, true, true, true, true, true, false]);
  assert.equal((await can(admin)).delete, true, 'Delete only for the Superadmin');
  assert.equal((await can(sam)).follow_up, true, 'the Salesman can follow up too');
  // the validity ends: PDF / Print / Excel stay (stamped); sending and confirming wait for a revision — shown, not hidden
  await q(`update quotations set valid_until = $2 where id = $1`, [id, D(-1)]);
  const g: any = await qt.getQuotation(cora, id);
  assert.deepEqual([g.status, g.can.customer_copy, g.can.email, g.can.accept, g.can.follow_up, g.can.revise], ['expired', true, false, false, false, true]);
  assert.match((await qt.customerCopy(cora, id) as any).stamp, /^Validity ended on/);
  await assert.rejects(emailDraft(cora, { kind: 'quotation', id }), /validity of this quotation has ended/);
});

// ------------------------------------------------------------ (5) delete / restore
test('Superadmin delete: shown with its links, refused for others and for confirmed work, hidden everywhere, restorable, audited', async () => {
  const f2 = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'air', status: 'enquiry', incoterm: 'CPT',
    port_of_loading: 'Frankfurt', port_of_discharge: 'Dubai International (DXB)', destination: 'Dubai', cargo_description: 'Spare parts',
    cargo_lines: [{ package_type: 'Cartons', pieces: 2, length: 60, width: 40, height: 40, dim_unit: 'cm', weight_kg: 50 }] })).id;
  const q2 = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'air', job_file_id: f2, currency: 'USD', valid_until: D(10),
    lines: [{ description: 'Air freight', charge_unit: 'kg', quantity: '100', cost_rate: '3', margin_type: 'percent', margin_value: '15' }] })).id;
  const r2 = (await vr.createVendorRequest(cora, { vendor_id: vA, service: 'rate', job_file_id: f2, description: 'Air' })).id;
  const ref = (await one('select enquiry_ref from job_files where id = $1', [f2])).enquiry_ref;
  await assert.rejects(deleteImpact(cora, 'enquiry', f2), /Only a Superadmin/);
  await assert.rejects(deleteRecord(sam, { kind: 'enquiry', id: f2, reason: 'test', confirm: ref }), /Only a Superadmin/);
  const imp: any = await deleteImpact(admin, 'enquiry', f2);
  assert.deepEqual([imp.reference, imp.blockers], [ref, []]);
  assert.ok(imp.effects.some((x: string) => /1 quotation/.test(x)) && imp.effects.some((x: string) => /1 rate request/.test(x)));
  await assert.rejects(deleteRecord(admin, { kind: 'enquiry', id: f2, reason: 'Created twice', confirm: 'WRONG' }), new RegExp(`Type ${ref} to confirm`));
  await assert.rejects(deleteRecord(admin, { kind: 'enquiry', id: f2, reason: '', confirm: ref }), /Write why/);
  await deleteRecord(admin, { kind: 'enquiry', id: f2, reason: 'Created twice by mistake', confirm: ref });
  // hidden for everyone, nothing erased, no broken links
  await assert.rejects(getJobFile(cora, f2), /not found/i);
  await assert.rejects(qt.getQuotation(cora, q2), /not found/i);
  await assert.rejects(vr.getVendorRequest(cora, r2), /not found/i);
  assert.ok(!(await vr.listVendorRequests(admin, {}) as any[]).some((r: any) => r.id === r2), 'its rate request is not listed');
  assert.deepEqual((await q('select count(*)::int n from quotation_lines where quotation_id = $1', [q2]))[0].n, 1, 'the data is kept');
  assert.ok(await one(`select 1 from audit_log where entity_id = $1 and action = 'Deleted (hidden) by the Superadmin' and new_value = 'Created twice by mistake'`, [f2]));
  const list: any = await listDeleted(admin);
  assert.deepEqual(list.rows.map((r: any) => [r.kind, r.reference]), [['enquiry', ref]], 'its quotation comes back with it, so it is not listed on its own');
  await restoreRecord(admin, { kind: 'enquiry', id: f2 });
  assert.ok(await getJobFile(cora, f2)); assert.ok(await qt.getQuotation(cora, q2)); assert.ok(await vr.getVendorRequest(cora, r2));
  // one quotation alone; a confirmed quotation can't be deleted
  await deleteRecord(admin, { kind: 'quotation', id: q2, reason: 'Wrong currency', confirm: (await one('select quote_no from quotations where id = $1', [q2])).quote_no });
  assert.equal((await one('select deleted_at is not null d from quotations where id = $1', [q2])).d, true);
  await q(`update quotations set status = 'accepted' where id = $1`, [qid]);
  assert.match((await deleteImpact(admin, 'quotation', qid) as any).blockers[0], /customer confirmed/);
  await assert.rejects(deleteRecord(admin, { kind: 'quotation', id: qid, reason: 'x x x x x', confirm: 'x' }), /customer confirmed/);
});

// ------------------------------------------------------------ (1) export
test('export customers and vendors: Excel and CSV, with the filters, one row each, the Salesman only his own', async () => {
  await createMaster(admin, 'customers', { name: 'Sharjah Traders', email: 'a@sh.ae', country_code: 'AE', city: 'Sharjah', customer_type: 'forwarder' });
  const mi = (await createMaster(admin, 'customers', { name: 'Mumbai Imports', email: 'a@mi.in', country_code: 'IN', city: 'Mumbai', customer_type: 'direct' })).id;
  const other = await mkUser(admin, 'Olga Other', 'sales');
  await q(`insert into customer_salesmen (customer_id, user_id, is_main, created_by) values ($1, $2, true, $2)`, [mi, other.id]);   // another Salesman's customer
  const csv = await exportMaster(admin, 'customers', { country: 'AE' }, 'csv');
  const lines = csv.body.toString('utf8').replace(/^﻿/, '').trim().split('\r\n');
  assert.match(lines[0], /^Customer name,Code,TRN,Contact person,Contact number,Email,Customer type,Country,City,Active,Address,Remarks,Salesman$/);
  assert.deepEqual(lines.slice(1).map((l) => l.split(',')[0]).sort(), ['Desert Machines', 'Sharjah Traders']);
  assert.match(lines.find((l) => l.startsWith('Desert Machines'))!, /,United Arab Emirates,Dubai,Active,.*Sam Sales \(main\)/);
  const all = await exportMaster(admin, 'customers', {}, 'csv');
  assert.equal(all.count, 3, 'no filter: the whole list, each customer once');
  const xl = await exportMaster(admin, 'vendors', { country: 'DE' }, 'xlsx');
  assert.equal(xl.count, 1);
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xl.body as any);
  const ws = wb.worksheets[0];
  assert.equal(ws.getRow(2).getCell(1).value, 'Hamburg Freight');
  const mine = (await exportMaster(sam, 'customers', {}, 'csv')).body.toString('utf8');
  assert.ok(mine.includes('Desert Machines') && !mine.includes('Mumbai Imports'), 'a Salesman exports only the customers he may see (his own and unowned ones)');
  await assert.rejects(exportMaster(admin, 'drivers', {}, 'csv'), /Only customers and vendors/);
});
