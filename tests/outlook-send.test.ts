/** G3 step 2: sending a prepared email from the person's own Outlook (Microsoft replaced by a fake). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { saveContact } from '../src/server/contacts';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import { emailDraft, emailSend } from '../src/server/emails';
import * as ol from '../src/server/outlook';

let admin: Actor, sales: Actor, other: Actor, customer: string, vendor: string, fileId: string, reqId: string;
const sent: any[] = [];
let failNext = 0;
const fake = (async (url: any, init: any = {}) => {
  const u = String(url);
  const json = (j: any, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'Content-Type': 'application/json' } });
  // 8 Dec: a new email is made as a draft, then sent (so its own id is known)
  if (u.endsWith('/v1.0/me/messages') && init.method === 'POST') {
    assert.equal(init.headers.Authorization, 'Bearer access-sally');
    if (failNext > 0) { failNext--; return json({ error: { message: 'Mailbox is full' } }, 403); }
    sent.push({ message: JSON.parse(String(init.body)) });
    return json({ id: `NEW-${sent.length}`, internetMessageId: `<sent-${sent.length}@rfs.test>`, conversationId: `CONV-${sent.length}` }, 201);
  }
  if (/\/me\/messages\/NEW-\d+\/send$/.test(u)) return new Response(null, { status: 202 });
  // 27 Nov: replying in the same thread — find the earlier email, make the reply, put our text on top, send
  if (u.includes('/me/messages?$filter=')) { calls.push('find'); return json({ value: decodeURIComponent(u).includes("'<cust-1@desert.ae>'") ? [{ id: 'MSG-1' }] : [] }); }
  if (u.endsWith('/me/messages/MSG-1/createReply')) { calls.push('createReply'); return json({ id: 'DRAFT-1', subject: 'RE: Enquiry', body: { content: '<div>Omar: earlier mail</div>' } }); }
  if (u.endsWith('/me/messages/DRAFT-1') && init.method === 'PATCH') { calls.push('patch'); patched.push(JSON.parse(String(init.body))); return json({}); }
  if (u.endsWith('/me/messages/DRAFT-1/attachments')) { calls.push('attach'); return json({}); }
  if (u.endsWith('/me/messages/DRAFT-1/send')) { calls.push('send'); return new Response(null, { status: 202 }); }
  return json({ error: { message: 'unknown' } }, 404);
}) as typeof fetch;
const calls: string[] = [], patched: any[] = [];

async function connect(a: Actor, email: string) {
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, ms_name, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms-1', $2, $3, $4, $5, now() + interval '1 hour', $6)`, [a.id, email, a.full_name, ol.seal('refresh-x'), ol.seal('access-sally'), ol.SCOPES]);
}

before(async () => {
  await resetDb();
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', APP_URL: 'https://rfsops.netlify.app' });
  ol.setNetwork(fake);
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  sales = await mkUser(admin, 'Sally Sales', 'sales');
  other = await mkUser(admin, 'Otto Sales', 'sales');
  const mgr = await mkUser(admin, 'ComMgr', 'operations_manager', 'commercial');
  customer = (await createMaster(mgr, 'customers', { name: 'Desert Retail', email: 'info@desert.ae' })).id;
  await saveContact(admin, customer, { full_name: 'Omar Khan', role: 'Logistics', email: 'omar@desert.ae', is_primary: true });
  vendor = (await createMaster(mgr, 'vendors', { name: 'MSC', vendor_type: 'shipping_line', contact_person: 'Raj Patel', email: 'raj@msc.example' })).id;
  fileId = (await createJobFile(sales, { job_no: 'SI-OL-1', customer_id: customer, direction: 'import', mode: 'sea_fcl', status: 'open',
    origin: 'Ningbo', destination: 'Jebel Ali', cargo_description: 'Furniture' })).id;
  reqId = (await vr.createVendorRequest(sales, { vendor_id: vendor, service: 'rate', job_no: 'SI-OL-1', description: '1x40HC', needed_by: '2030-01-01' })).id;
});

test('not a pilot user, or not connected: nothing is sent', async () => {
  const b = { kind: 'job_file', id: fileId, to: ['omar@desert.ae'], subject: 'x', body: 'y' };
  await assert.rejects(emailSend(sales, b), (e: any) => e.code === 'FORBIDDEN');
  await ol.setPilot(admin, sales.id, true);
  await assert.rejects(emailSend(sales, b), (e: any) => e.code === 'NOT_CONNECTED');
  assert.equal(sent.length, 0);
});

test('sent from my Outlook: the edited text goes out, and it is noted as sent on the shipment', async () => {
  await connect(sales, 'sally@rfs.ae');
  const d = await emailDraft(sales, { kind: 'job_file', id: fileId });
  const r = await emailSend(sales, { kind: 'job_file', id: fileId, update: d.update, to: ['Omar@Desert.ae', 'not-an-email'], subject: d.subject, body: 'Dear Omar,\nChanged by me.' });
  assert.deepEqual(r.to, ['omar@desert.ae']);
  assert.equal(sent.length, 1);
  // 8 Dec: made as a draft and sent — Outlook keeps a sent draft in Sent Items by itself
  assert.equal(sent[0].message.subject, d.subject);
  assert.equal(sent[0].message.body.content, 'Dear Omar,\nChanged by me.');
  assert.deepEqual(sent[0].message.toRecipients, [{ emailAddress: { address: 'omar@desert.ae' } }]);
  const m = await one(`select status, from_addr, to_addrs from email_messages where job_file_id = $1 order by created_at desc limit 1`, [fileId]);
  assert.deepEqual(m, { status: 'sent', from_addr: 'sally@rfs.ae', to_addrs: 'omar@desert.ae' });
  const f = await getJobFile(sales, fileId);
  assert.ok(JSON.stringify(f).includes('Email sent to the customer'));
});

test('to an agent: noted on the agent request too', async () => {
  const d = await emailDraft(sales, { kind: 'vendor_request', id: reqId });
  await emailSend(sales, { kind: 'vendor_request', id: reqId, to: ['raj@msc.example'], subject: d.subject, body: d.body });
  assert.equal(sent.length, 2);
  assert.ok(await one(`select 1 from vendor_request_events where request_id = $1 and title = 'Email sent'`, [reqId]));
});

test('no address, or Microsoft refuses: a clear message and nothing is noted as sent', async () => {
  const before = Number((await one(`select count(*) n from email_messages where status = 'sent'`))!.n);
  await assert.rejects(emailSend(sales, { kind: 'job_file', id: fileId, to: [], subject: 's', body: 'b' }), /at least one email address/);
  failNext = 2;   // 9 Dec: the reply built by hand in the customer's thread, then the plain email — both refused
  await assert.rejects(emailSend(sales, { kind: 'job_file', id: fileId, to: ['omar@desert.ae'], subject: 's', body: 'b' }), /Mailbox is full/);
  assert.equal(Number((await one(`select count(*) n from email_messages where status = 'sent'`))!.n), before);
});

test('someone who cannot open the shipment cannot send about it', async () => {
  await ol.setPilot(admin, other.id, true);
  await assert.rejects(emailSend(other, { kind: 'job_file', id: fileId, to: ['omar@desert.ae'], subject: 's', body: 'b' }), (e: any) => ['NOT_FOUND', 'FORBIDDEN'].includes(e.code));
  assert.equal(sent.length, 2);
});

test('27 Nov: a customer email replies in the customer\'s own thread (one trail per enquiry); none in the mailbox → a new email', async () => {
  await q(`insert into email_messages (job_file_id, direction, status, from_addr, subject, message_id, source, created_by, sent_at)
    values ($1, 'in', 'received', 'omar@desert.ae', 'Enquiry', '<cust-1@desert.ae>', 'mailbox', $2, now())`, [fileId, sales.id]);
  calls.length = 0; const before = sent.length;
  const d: any = await emailDraft(sales, { kind: 'job_file', id: fileId });
  await emailSend(sales, { kind: 'job_file', id: fileId, update: d.update, to: ['omar@desert.ae'], subject: d.subject, body: 'Dear Omar,\nIn the same thread.' });
  // 8 Dec: our own earlier emails on this enquiry are tried first (newest first), then the customer's — the first found is answered
  assert.deepEqual(calls.filter((x) => x !== 'find'), ['createReply', 'patch', 'send']);
  assert.ok(calls.indexOf('find') === 0);
  assert.equal(sent.length, before, 'not a new email');
  assert.match(patched[0].body.content, /In the same thread[\s\S]*Omar: earlier mail/, 'our text on top, the earlier mails below');
  assert.deepEqual(patched[0].toRecipients.map((r: any) => r.emailAddress.address), ['omar@desert.ae']);
  // the vendor's own conversation: only emails with this vendor are tried — never the customer's (here none is in the mailbox → a new email)
  calls.length = 0;
  const v: any = await emailDraft(sales, { kind: 'vendor_request', id: reqId });
  await emailSend(sales, { kind: 'vendor_request', id: reqId, to: ['raj@msc.example'], subject: v.subject, body: v.body });
  assert.ok(calls.every((x) => x === 'find'), 'looked for earlier emails with this agent only');
  assert.equal(sent.length, before + 1);
});
