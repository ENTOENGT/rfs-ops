/** 8 Dec: the AI copies totals only as the vendor wrote them — a total it worked out itself (often wrong) gives way to the
 *  lines added up; each option keeps its own split-up; GBP is a CRM currency. Case: Connoisseur, Etihad / Oman Air per kilo. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import { setAiNetwork } from '../src/server/ai';
import { fileOnShipment } from '../src/server/inbox';
import { applyQuote, readQuote, writtenIn } from '../src/server/quotereader';

let admin: Actor, cora: Actor, sam: Actor, cust: string, agent: string;
let answer: any = {};
const BODY = `AIRFREIGHT WAR AND FUEL GBP 1.85 PER KILO NETT COSTS
AIRLINE HANDLING GBP 38.00
SECURITY FEE GBP 30.00
COLLECTION GBP 70.00
BASED ON ETIHAD TO DXB
AIRFREIGHT WAR AND FUEL GBP 1.55 PER KILO NETT COSTS
AIRLINE HANDLING GBP 38.00
SECURITY FEE GBP 30.00
COLLECTION GBP 70.00
BASED ON OMAN AIR`;
const lines = (perKg: number) => [
  { section: 'freight', description: 'Airfreight war and fuel', basis: 'per kg', quantity: 250.5, amount: perKg, currency: 'GBP' },
  { section: 'origin', description: 'Collection', basis: 'per shipment', quantity: 1, amount: 70, currency: 'GBP' },
  { section: 'destination', description: 'Airline handling', basis: 'per shipment', quantity: 1, amount: 38, currency: 'GBP' },
  { section: 'destination', description: 'Security fee', basis: 'per shipment', quantity: 1, amount: 30, currency: 'GBP' },
];
// what the AI really answered: its own (wrong) totals 528 and 480
const AI = { has_rate: true, total: 528, currency: 'GBP', carrier: 'Etihad', summary: 'Etihad and Oman Air per kilo', charges: lines(1.85),
  options: [{ label: 'Etihad to DXB', total: 528, currency: 'GBP', carrier: 'Etihad', charges: lines(1.85) },
    { label: 'Oman Air to DXB', total: 480, currency: 'GBP', carrier: 'Oman Air', charges: lines(1.55) }] };

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(sam, 'customers', { name: 'Desert Machines', email: 'buy@desert.ae' })).id;
  agent = (await createMaster(admin, 'vendors', { name: 'Connoisseur International', vendor_type: 'freight_agent', email: 'rates@connoisseur.co.uk' })).id;
  setAiNetwork((async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'record_rate', input: answer }] }), { status: 200 })) as typeof fetch);
});

async function reply(body: string) {
  const fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'exports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    pickup_address: 'Jebel Ali FZ', port_of_loading: 'Jebel Ali', port_of_discharge: 'London Gateway', origin: 'Dubai', destination: 'London' })).id;
  const r = await vr.createVendorRequest(cora, { vendor_id: agent, service: 'rate', job_file_id: fileId, description: '250.5 kg London → DXB' });
  const m = { internet_message_id: `<${Math.random()}@x>`, conversation_id: null, from_addr: 'rates@connoisseur.co.uk', from_name: 'Connoisseur', to_addrs: 'cora@x.ae', cc_addrs: null,
    subject: `RE: ${r.request_no}`, received_at: new Date(Date.now() - 60000).toISOString(), has_attachments: false, web_link: null, body_excerpt: body };
  await tx((c) => fileOnShipment(c, cora, fileId, m, 'tag'));
  return { fileId, r, emailId: (await one('select id from email_messages where message_id = $1', [m.internet_message_id])).id };
}

test('writtenIn: only amounts the vendor wrote count', () => {
  for (const n of [1.85, 38, 70, 30]) assert.ok(writtenIn(BODY, n), `${n} is in the email`);
  for (const n of [528, 480, 601.43, 85, 3.8]) assert.ok(!writtenIn(BODY, n), `${n} is not`);
  assert.ok(writtenIn('all in USD 4,500.00', 4500) && writtenIn('total 601.43', 601.43) && !writtenIn('USD 14500', 4500));
});

test('per-kilo rates with no total: the lines are added up (601.43 / 526.28), never the AI\'s 528 / 480; each option keeps its split-up', async () => {
  const { fileId, r, emailId } = await reply(BODY);
  answer = AI;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  assert.equal(s.answers.quoted_cost, 601.43);
  assert.equal(s.answers.charges.length, 4);
  assert.deepEqual(s.answers.options.map((o: any) => [o.label, o.quoted_cost, o.currency, o.charges.length, o.note]),
    [['Etihad to DXB', 601.43, 'GBP', 4, null], ['Oman Air to DXB', 526.28, 'GBP', 4, null]]);
  assert.ok(!s.unclear.some((u: any) => /add up/.test(u.note)), 'no "lines add up to …" warning');
  // both offered: each rate saved in GBP with its own four lines (the quotation can then show them split up or all in)
  await applyQuote(cora, s.id, { main: 0, extra: [1], use_charges: true });
  const rates = await q(`select id, quoted_cost::text, currency, carrier from vendor_requests where job_file_id = $1 and service = 'rate' order by created_at`, [fileId]);
  assert.deepEqual(rates.map((x: any) => [x.quoted_cost, x.currency, x.carrier]), [['601.43', 'GBP', 'Etihad'], ['526.28', 'GBP', 'Oman Air']]);
  assert.equal(rates[0].id, r.id);
  for (const x of rates) assert.equal((await one('select count(*)::int n from vendor_rate_charges where request_id = $1', [x.id])).n, 4);
});

test('a total the vendor did write is kept, and still checked against the lines', async () => {
  const { emailId } = await reply(`${BODY}\nALL IN GBP 601.43 VIA ETIHAD`);
  answer = { ...AI, options: undefined, total: 601.43 };
  assert.equal(((await readQuote(cora, emailId)).suggestion as any).answers.quoted_cost, 601.43);
  const b = await reply(`${BODY}\nALL IN GBP 590.00`);
  answer = { ...AI, options: undefined, total: 590 };
  const s: any = (await readQuote(cora, b.emailId)).suggestion;
  assert.equal(s.answers.quoted_cost, 590);
  assert.match(s.answers.note, /add up to GBP 601\.43, not the GBP 590/);
});

test('8 Dec: the Superadmin adds a currency in Settings with its rates in the same save; it can be used, then removed', async () => {
  const { saveSettings, getSettings } = await import('../src/server/workflow');
  const { isCurrency, fxFor } = await import('../src/lib/currency');
  await assert.rejects(saveSettings(admin, { extra_currencies: [['USD', 'Dollar']] }), /3 letters/);
  await assert.rejects(saveSettings(admin, { extra_currencies: [['SA', 'Saudi']] }), /3 letters/);
  await assert.rejects(saveSettings(admin, { extra_currencies: [['SAR', '']] }), /name/);
  const s: any = (await saveSettings(admin, { extra_currencies: [['sar', 'Saudi riyal']], fx_SAR: '0.979', fx_import_buy_SAR: '0.98', fx_JPY: '0.024' })).settings;   // JPY not added: ignored
  assert.deepEqual(s.extra_currencies, [['SAR', 'Saudi riyal']]);
  assert.equal(s.fx_SAR, 0.979); assert.equal(s.fx_JPY, undefined);
  const a2 = (await loadActor(cora.id))!;
  assert.ok(isCurrency('SAR'));
  assert.deepEqual([fxFor({ SAR: 0.979, import_buy_SAR: 0.98 }, 'import', 'buy').SAR, fxFor({ SAR: 0.979 }, 'export', 'sell').SAR], [0.98, 0.979]);
  const { r } = await reply(BODY);
  await vr.vendorRequestAction(a2, r.id, { status: 'quoted', quoted_cost: 2000, currency: 'SAR' });
  assert.equal((await one('select currency from vendor_requests where id = $1', [r.id])).currency, 'SAR');
  // removed: no longer offered or accepted for new entries; what was saved keeps it
  await saveSettings(admin, { extra_currencies: [] });
  await loadActor(cora.id);
  assert.ok(!isCurrency('SAR'));
  const b = await reply(BODY);
  await assert.rejects(vr.vendorRequestAction(a2, b.r.id, { status: 'quoted', quoted_cost: 2000, currency: 'SAR' }), /Rate currency: AED, USD, EUR, INR, CNY or GBP/);
  assert.equal((await one('select currency from vendor_requests where id = $1', [r.id])).currency, 'SAR');
  assert.equal(((await getSettings(admin)).settings as any).extra_currencies.length, 0);
});
