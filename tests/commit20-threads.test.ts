/**
 * 9 Dec — email threading, the whole workflow of the brief, with a fake Outlook that behaves like the real one: each person's
 * own mailbox; "reply" keeps the conversation of the email it answers; a reply built by hand (MIME) joins the conversation of
 * the email named in its In-Reply-To. Two colleagues: Sally receives the enquiry, Cora handles the agents and the quotation
 * (so Cora's mailbox does NOT hold the customer's first emails — the hard case).
 * After every step: customer emails stay in the customer's conversation, agent A's in A's, agent B's in B's; subjects kept.
 */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as qt from '../src/server/quotations';
import * as ol from '../src/server/outlook';
import { emailDraft, emailSend } from '../src/server/emails';
import { fileOnShipment } from '../src/server/inbox';
import { baseSubject } from '../src/server/threads';

// ------------------------------------------------------------ the fake Outlook
type Msg = { id: string; box: string; internetMessageId: string; conversationId: string; subject: string; from: string; to: string[]; inReplyTo?: string; references?: string[]; sent?: boolean; how?: string };
const all: Msg[] = [];
let n = 0;
const boxOf: Record<string, string> = { 'Bearer access-sally': 'sally', 'Bearer access-cora': 'cora' };
const mailOf: Record<string, string> = { sally: 'sally@rfs.test', cora: 'cora@rfs.test' };
const convOf = (mid?: string) => all.find((m) => m.internetMessageId === mid)?.conversationId;
const fake = (async (url: any, init: any = {}) => {
  const u = decodeURIComponent(String(url)), box = boxOf[init.headers?.Authorization];
  const json = (j: any, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'Content-Type': 'application/json' } });
  if (!box) return json({ error: { message: 'no box' } }, 401);
  const f = /internetMessageId eq '([^']+)'/.exec(u);
  if (f) return json({ value: all.filter((m) => m.box === box && m.internetMessageId === f[1]).map((m) => ({ id: m.id })) });
  if (/\/v1\.0\/me\/messages$/.test(u) && init.method === 'POST') {
    const id = `M${++n}`, mid = `<m${n}@${box}.rfs.test>`;
    if (init.headers['Content-Type'] === 'text/plain') {                  // a whole email (MIME), e.g. a reply built by hand
      const mime = Buffer.from(String(init.body), 'base64').toString('utf8'), head = mime.split('\r\n\r\n')[0];
      const h = (k: string) => new RegExp(`^${k}: (.*)$`, 'mi').exec(head)?.[1]?.trim();
      const subj = (h('Subject') ?? '').replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString());
      const irt = h('In-Reply-To');
      all.push({ id, box, internetMessageId: mid, conversationId: convOf(irt) ?? `C${n}`, subject: subj, from: mailOf[box], to: (h('To') ?? '').split(/,\s*/),
        inReplyTo: irt, references: (h('References') ?? '').split(' ').filter(Boolean), how: 'mime' });
    } else {
      const b = JSON.parse(String(init.body));
      all.push({ id, box, internetMessageId: mid, conversationId: `C${n}`, subject: b.subject, from: mailOf[box], to: b.toRecipients.map((r: any) => r.emailAddress.address), how: 'new' });
    }
    const m = all[all.length - 1];
    return json({ id, internetMessageId: m.internetMessageId, conversationId: m.conversationId }, 201);
  }
  const cr = /\/me\/messages\/([^/]+)\/createReply$/.exec(u);
  if (cr) {
    const src = all.find((m) => m.id === cr[1] && m.box === box)!;
    const id = `M${++n}`;
    all.push({ id, box, internetMessageId: `<m${n}@${box}.rfs.test>`, conversationId: src.conversationId, subject: /^re:/i.test(src.subject) ? src.subject : `RE: ${src.subject}`,
      from: mailOf[box], to: [src.from], inReplyTo: src.internetMessageId, how: 'reply' });
    const m = all[all.length - 1];
    return json({ id, subject: m.subject, internetMessageId: m.internetMessageId, conversationId: m.conversationId, body: { content: '<div>earlier</div>' } });
  }
  const pt = /\/me\/messages\/([^/?]+)$/.exec(u);
  if (pt && init.method === 'PATCH') { const m = all.find((x) => x.id === pt[1])!; m.to = JSON.parse(String(init.body)).toRecipients.map((r: any) => r.emailAddress.address); return json({}); }
  if (/\/attachments$/.test(u)) return json({});
  const sd = /\/me\/messages\/([^/]+)\/send$/.exec(u);
  if (sd) { all.find((x) => x.id === sd[1])!.sent = true; return new Response(null, { status: 202 }); }
  return json({ error: { message: `unknown ${u}` } }, 404);
}) as typeof fetch;

// an email from outside arrives in a colleague's mailbox (answering `answers`, or a new one) and is filed on the enquiry
async function arrives(box: string, from: string, subject: string, answers: string | null, by: Actor, text = '') {
  const id = `M${++n}`, mid = `<x${n}@outside.test>`;
  all.push({ id, box, internetMessageId: mid, conversationId: convOf(answers ?? undefined) ?? `C${n}`, subject, from, to: [mailOf[box]], inReplyTo: answers ?? undefined });
  const m = all[all.length - 1];
  await tx((c) => fileOnShipment(c, by, fileId, { internet_message_id: mid, conversation_id: m.conversationId, from_addr: from, from_name: null, to_addrs: mailOf[box], cc_addrs: null,
    subject, received_at: new Date().toISOString(), body_excerpt: text, has_attachments: false, web_link: null }, 'conversation'));
  return mid;
}
const lastSent = () => all.filter((m) => m.sent).slice(-1)[0];

let admin: Actor, sally: Actor, cora: Actor, cust: string, agentA: string, agentB: string, fileId: string, reqA: string, reqB: string;
const send = async (a: Actor, kind: string, id: string, to: string[], update?: string) => {
  const d: any = await emailDraft(a, { kind, id, ...(update ? { update } : {}) });
  await emailSend(a, { kind, id, update: d.update ?? update, to, cc: [], subject: d.subject, body: d.body });
  return { d, m: lastSent() };
};

before(async () => {
  await resetDb();
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', APP_URL: 'https://rfsops.netlify.app' });
  ol.setNetwork(fake);
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sally = await mkUser(admin, 'Sally Sales', 'sales', undefined, { coordinator_id: cora.id });
  for (const [a, k] of [[sally, 'sally'], [cora, 'cora']] as const) {
    await ol.setPilot(admin, a.id, true);
    await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, ms_name, refresh_token_enc, access_token_enc, access_expires_at, scope)
      values ($1, $2, $3, $4, $5, $6, now() + interval '1 hour', $7)`, [a.id, `ms-${k}`, mailOf[k], a.full_name, ol.seal('r'), ol.seal(`access-${k}`), ol.SCOPES]);
  }
  cust = (await createMaster(sally, 'customers', { name: 'Desert Retail', email: 'omar@desert.ae' })).id;
  agentA = (await createMaster(admin, 'vendors', { name: 'Alpha Freight', vendor_type: 'freight_agent', email: 'rates@alpha.example' })).id;
  agentB = (await createMaster(admin, 'vendors', { name: 'Beta Logistics', vendor_type: 'freight_agent', email: 'quotes@beta.example' })).id;
  fileId = (await createJobFile(sally, { customer_id: cust, salesman_id: sally.id, division: 'exports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    pickup_address: 'Jebel Ali FZ', port_of_loading: 'Jebel Ali', port_of_discharge: 'Hamburg', origin: 'Dubai', destination: 'Hamburg', cargo_description: 'Furniture' })).id;
});

const SUBJ = 'Rate needed: 2x40HC Jebel Ali to Hamburg';
const convs: Record<string, string> = {};
const party = async () => Object.fromEntries((await q(`select message_id, party, party_vendor_id from email_messages where job_file_id = $1`, [fileId])).map((r: any) => [r.message_id, r]));
const checkEvery = async () => {
  // every email sent so far: to one party only, in that party's conversation, with that conversation's subject
  for (const m of all.filter((x) => x.sent)) {
    const who = m.to.every((t) => t.endsWith('@desert.ae')) ? 'customer' : m.to.every((t) => t.endsWith('@alpha.example')) ? 'A' : m.to.every((t) => t.endsWith('@beta.example')) ? 'B' : 'mixed';
    assert.notEqual(who, 'mixed', `${m.subject} went to ${m.to.join(', ')}`);
    if (convs[who]) assert.equal(m.conversationId, convs[who], `${who}: "${m.subject}" left its conversation`);
    else convs[who] = m.conversationId;
  }
  assert.equal(new Set(Object.values(convs)).size, Object.keys(convs).length, 'two parties share a conversation');
  const p = await party();
  for (const m of all) { const r = p[m.internetMessageId]; if (!r) continue;
    const who = [m.from, ...m.to].some((t) => t.endsWith('@desert.ae')) ? 'customer' : [m.from, ...m.to].some((t) => t.endsWith('@alpha.example')) ? agentA : agentB;
    if (who === 'customer') assert.equal(r.party, 'customer', m.subject); else assert.deepEqual([r.party, r.party_vendor_id], ['agent', who], m.subject); }
};

test('the whole workflow: one customer thread, one thread per agent, subjects kept — checked after every step', async () => {
  // 1. the customer's enquiry arrives in Sally's mailbox
  const enq = await arrives('sally', 'omar@desert.ae', SUBJ, null, sally, 'Please quote 2x40HC');
  convs.customer = convOf(enq)!;
  // 2. Sally acknowledges: a reply to the customer's own email
  let s = await send(sally, 'job_file', fileId, ['omar@desert.ae']);
  assert.equal(s.d.thread.subject, `RE: ${SUBJ}`);
  assert.equal(s.m.how, 'reply'); assert.equal(s.m.subject, `RE: ${SUBJ}`);
  await checkEvery();
  // 3. Cora asks agent A and agent B for rates: two NEW conversations, each its own subject
  reqA = (await vr.createVendorRequest(cora, { vendor_id: agentA, service: 'rate', job_file_id: fileId, description: '2x40HC JEA → HAM' })).id;
  reqB = (await vr.createVendorRequest(cora, { vendor_id: agentB, service: 'rate', job_file_id: fileId, description: '2x40HC JEA → HAM' })).id;
  const rA = await send(cora, 'vendor_request', reqA, ['rates@alpha.example'], 'agent_rate_request');
  const rB = await send(cora, 'vendor_request', reqB, ['quotes@beta.example'], 'agent_rate_request');
  assert.equal(rA.d.thread ?? null, null); assert.equal(rA.m.how, 'new'); assert.equal(rB.m.how, 'new');
  assert.notEqual(rA.m.conversationId, convs.customer);
  assert.notEqual(rA.m.subject, rB.m.subject, 'each agent has its own subject');
  assert.match(rA.m.subject, /Our ref\. VR-\d+$/);
  await checkEvery();
  // 4. agent A asks for missing details; 5. Cora answers from the CRM (Reply on that email)
  const askA = await arrives('cora', 'rates@alpha.example', `RE: ${rA.m.subject}`, rA.m.internetMessageId, cora, 'What is the cargo weight?');
  const askId = (await one('select id from email_messages where message_id = $1', [askA])).id;
  s = await send(cora, 'reply', askId, ['rates@alpha.example']);
  assert.equal(s.m.how, 'reply'); assert.equal(baseSubject(s.m.subject), rA.m.subject);
  await checkEvery();
  // 6. agent B sends its rate
  await arrives('cora', 'quotes@beta.example', `RE: ${rB.m.subject}`, rB.m.internetMessageId, cora, 'USD 1,450 per 40HC');
  await checkEvery();
  // 7. the quotation goes to the customer — from CORA, whose mailbox has none of the customer's emails: built by hand,
  //    answering Sally's acknowledgement, with the whole chain and the customer's own subject
  const x = await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10),
    lines: [{ description: 'Ocean freight JEA → HAM 40HC', charge_unit: 'container', quantity: '2', cost_rate: '1450', sell_rate: '1650' }] });
  await q(`update quotations set status = 'approved', approved_at = now() where id = $1`, [x.id]);
  s = await send(cora, 'quotation', x.id, ['omar@desert.ae']);
  assert.equal(s.m.how, 'mime'); assert.equal(s.m.subject, `RE: ${SUBJ}`);
  assert.equal(s.m.inReplyTo, all.find((m) => m.box === 'sally' && m.sent)!.internetMessageId, 'answers the latest customer email');
  assert.deepEqual(s.m.references!.slice(0, 1), [enq], 'the chain starts with the customer\'s enquiry');
  assert.ok(!s.m.references!.some((r) => [rA.m.internetMessageId, rB.m.internetMessageId, askA].includes(r)), 'no agent email in the customer\'s chain');
  await checkEvery();
  // 8. the customer negotiates (answering the quotation) — 9. the revised quotation answers that, in Cora's own mailbox now
  await arrives('cora', 'omar@desert.ae', `RE: ${SUBJ}`, s.m.internetMessageId, cora, 'Can you do 1,550?');
  s = await send(cora, 'quotation', x.id, ['omar@desert.ae'], 'quotation_revision');
  assert.equal(s.m.how, 'reply');
  await checkEvery();
  // 10. Cora asks agent A for a better rate (reply on A's last email) — 11. A sends revised rates
  const aLast = (await one(`select id from email_messages where message_id = $1`, [askA])).id;
  s = await send(cora, 'reply', aLast, ['rates@alpha.example']);
  await arrives('cora', 'rates@alpha.example', `RE: ${rA.m.subject}`, s.m.internetMessageId, cora, 'Revised: USD 1,380');
  await checkEvery();
  // 12. follow-up reminder to the customer — 13. booking confirmed to the customer, booking instruction to agent B
  await send(cora, 'quotation', x.id, ['omar@desert.ae'], 'quotation_followup');
  await send(cora, 'job_file', fileId, ['omar@desert.ae'], 'shipment_update:booking_confirmed');
  s = await send(cora, 'vendor_request', reqB, ['quotes@beta.example'], 'booking_instruction');
  assert.equal(baseSubject(s.m.subject), rB.m.subject, 'agent B keeps its own subject');
  // 14. a later update to the customer — sent by Sally (her mailbox has the start of the thread, not the latest emails)
  s = await send(sally, 'job_file', fileId, ['omar@desert.ae'], 'shipment_update:schedule_change');
  assert.equal(baseSubject(s.m.subject), SUBJ);
  await checkEvery();
  // every customer email continued the customer's conversation; each agent stayed in its own
  const sentTo = (sfx: string) => all.filter((m) => m.sent && m.to.every((t) => t.endsWith(sfx)));
  assert.equal(sentTo('@desert.ae').length, 6);   // acknowledgement, quotation, revision, follow-up, booking, update
  assert.ok(sentTo('@desert.ae').every((m) => baseSubject(m.subject) === SUBJ));
  assert.ok(sentTo('@alpha.example').every((m) => baseSubject(m.subject) === rA.m.subject));
  assert.ok(sentTo('@beta.example').every((m) => baseSubject(m.subject) === rB.m.subject));
});

test('the Emails tab: each email under its party; a vendor\'s email the CRM could not link to a rate request still is not the customer\'s', async () => {
  // agent B writes from a colleague's address at the same company, about nothing we asked: still agent B, never the customer
  await arrives('cora', 'ops@beta.example', 'Vessel schedule update', null, cora);
  const r = await one(`select party, party_vendor_id from email_messages where from_addr = 'ops@beta.example'`);
  assert.deepEqual([r.party, r.party_vendor_id], ['agent', agentB]);
  const d: any = await emailDraft(cora, { kind: 'job_file', id: fileId });
  assert.equal(d.thread.with, 'the customer');
});

test('9 Dec: an agent\'s contact (other company domain) is that agent in the email threads; contacts need agent rights', async () => {
  const { saveAgentContact, listAgentContacts } = await import('../src/server/contacts');
  await assert.rejects(saveAgentContact(sally, agentA, { full_name: 'Ana', email: 'ana@alpha-group.example' }), (e: any) => e.code === 'FORBIDDEN');
  const r: any = await saveAgentContact(admin, agentA, { salutation: 'ms', full_name: 'Ana Silva', role: 'Pricing', phone: '+44 20 7946 0000', email: 'ana@alpha-group.example' });
  assert.deepEqual(r.contacts.map((c: any) => [c.salutation, c.full_name, c.role, c.phone]), [['Ms', 'Ana Silva', 'Pricing', '+44 20 7946 0000']]);
  await assert.rejects(saveAgentContact(admin, agentA, { full_name: 'Nobody' }), /phone number or an email/);
  await arrives('cora', 'ana@alpha-group.example', 'Space update for your booking', null, cora);
  const e = await one(`select party, party_vendor_id from email_messages where from_addr = 'ana@alpha-group.example'`);
  assert.deepEqual([e.party, e.party_vendor_id], ['agent', agentA]);
  assert.equal((await listAgentContacts(cora, agentA) as any).contacts.length, 1);
});
