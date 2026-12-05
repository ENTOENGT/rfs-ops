/** 4 Dec (commit 5 part A, migration 054): the approval cap, the pipeline names, the email opened in the CRM / Outlook app, LCL for the LCL team only. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { COMMERCIAL_TILES } from '../src/server/commercial';
import { canSeeLcl } from '../src/server/lcl';
import { viewMessage, messageEml } from '../src/server/mailview';

let admin: Actor, cora: Actor, other: Actor;
before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  other = await mkUser(admin, 'Otto Coord', 'coordinator');
});

test('point 2: the pipeline keeps its stages and order, with the new names', () => {
  assert.deepEqual(COMMERCIAL_TILES.slice(0, 10).map(([k, n]) => `${k}=${n}`), ['c_enquiry=New Enquiries', 'c_cargo=Awaiting Cargo Details', 'c_rates=Awaiting Agents Rates', 'c_quoting=Pending Quotation',
    'c_approval=Manager Approval Pending', 'c_sent=Awaiting Customer Approval', 'c_confirmed=Yet to Book', 'c_booking=Pending Booking', 'c_prealert=Awaiting Pre-Alert',
    'c_awaiting_job=Pending Handover to Operations']);
});

test('point 4: LCL Management only for the LCL team (and the Super Admin) — even if another role is given an LCL right', async () => {
  const lt = await mkUser(admin, 'Lina LCL', 'lcl_team'), lead = await mkUser(admin, 'Leo LCL Lead', 'lcl_team_leader', 'lcl'), mgr = await mkUser(admin, 'Lily LCL Mgr', 'lcl_manager', 'lcl');
  const ops = await mkUser(admin, 'Fred Freight', 'freight_ops', 'sea_import');
  assert.deepEqual([lt, lead, mgr, admin].map(canSeeLcl), [true, true, true, true]);
  assert.deepEqual([cora, ops].map(canSeeLcl), [false, false]);
  assert.ok(lead.has('users.manage_department') && mgr.has('users.manage_department'), 'the Team Leader and Manager add people to the LCL team');
  assert.equal(Number((await one(`select count(*) n from role_permissions rp join roles r on r.id = rp.role_id where rp.permission_code like 'lcl.%' and r.code not like 'lcl%'`)).n), 0);
  // a right given by mistake to an Operations role still opens nothing outside the LCL team
  await q(`insert into role_permissions (role_id, permission_code) select id, 'lcl.view' from roles where code = 'freight_ops' on conflict do nothing`);
  assert.equal(canSeeLcl((await loadActor(ops.id))!), false);
});

test('point 3: the email opens inside the CRM and in the Outlook app — only from your own mailbox', async () => {
  const ol = await import('../src/server/outlook');
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, ms_name, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms-c', 'cora@x.ae', 'Cora', $2, $3, now() + interval '1 hour', $4)`, [cora.id, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's' });
  const inbox = (await one(`insert into outlook_inbox (user_id, ms_message_id, internet_message_id, from_addr, subject, received_at, status, web_link)
    values ($1, 'MS-1', '<e1@x>', 'buyer@entoen.ae', 'Rates please', now(), 'unmatched', 'https://outlook.office.com/x') returning id`, [cora.id])).id;
  ol.setNetwork((async (u: any, init: any) => {
    const s = String(u); const j = (x: any) => new Response(JSON.stringify(x), { status: 200 });
    if (s.endsWith('MS-1/$value')) return new Response('From: buyer@entoen.ae\r\nSubject: Rates please\r\n\r\nNeed rates', { status: 200 });
    if (/MS-1\?/.test(s)) return j({ subject: 'Rates please', from: { emailAddress: { name: 'Buyer', address: 'buyer@entoen.ae' } }, toRecipients: [{ emailAddress: { address: 'cora@x.ae' } }],
      ccRecipients: [], receivedDateTime: '2026-12-04T08:00:00Z', body: { contentType: 'html', content: '<p>Need rates</p>' }, webLink: 'https://outlook.office.com/x', hasAttachments: false });
    return new Response('{}', { status: 404 });
  }) as typeof fetch);
  const m: any = await viewMessage(cora, { inbox_id: inbox });
  assert.deepEqual([m.subject, m.html, m.web_link], ['Rates please', '<p>Need rates</p>', 'https://outlook.office.com/x']);
  // 5 Dec: "Open in Outlook app" = the email itself as an .eml file, which the Outlook program opens
  const f = await messageEml(cora, { inbox_id: inbox });
  assert.deepEqual([f.headers.get('content-type'), f.headers.get('content-disposition')], ['message/rfc822', 'attachment; filename="Rates please.eml"']);
  assert.match(await f.text(), /Subject: Rates please/);
  await assert.rejects(viewMessage(other, { inbox_id: inbox }), /not found/i, 'someone else\'s mailbox');
  await assert.rejects(messageEml(other, { inbox_id: inbox }), /not found/i, 'someone else\'s mailbox: no file either');
});

test('point 1: inside the cap a quotation is approved when saved; outside it waits for "Send for approval"', async () => {
  const qt = await import('../src/server/quotations');
  const { createMaster } = await import('../src/server/masters');
  const cust = (await createMaster(admin, 'customers', { name: 'Cap Test LLC', email: 'cap@test.ae' })).id;
  const mk = async (sell: string) => (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', currency: 'AED',
    lines: [{ description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '1000', sell_rate: sell }] })).id;
  const ok = await mk('1130'), low = await mk('1020');                  // 11.5% and 1.96%
  assert.equal((await one('select status from quotations where id = $1', [ok])).status, 'approved', 'inside the cap: approved when saved, no button');
  assert.deepEqual([(await qt.getQuotation(cora, low)).status, (await qt.getQuotation(cora, low)).needs_approval], ['draft', true]);
  // changed to a low margin: back to draft for approval; changed back inside the cap: approved again
  await qt.updateQuotation(cora, ok, { lines: [{ description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '1000', sell_rate: '1010' }] });
  assert.equal((await one('select status from quotations where id = $1', [ok])).status, 'draft');
  await qt.updateQuotation(cora, ok, { lines: [{ description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '1000', sell_rate: '1200' }] });
  assert.equal((await one('select status from quotations where id = $1', [ok])).status, 'approved');
});
