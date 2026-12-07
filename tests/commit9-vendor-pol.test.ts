/** 7 Dec: (1) the vendor gave two options, only one was ticked when the rate was saved — the other can be added later;
 *  (2) the port of loading / origin are not asked from the customer: the vendor's email gives them and they go on the enquiry
 *  and the quotation. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as qt from '../src/server/quotations';
import { setAiNetwork } from '../src/server/ai';
import { fileOnShipment } from '../src/server/inbox';
import { addLeftOption, applyQuote, quoteBox, readQuote } from '../src/server/quotereader';

let admin: Actor, cora: Actor, sam: Actor, cust: string, agent: string;
let answer: any = {};
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
const TWO = {
  has_rate: true, total: 2400, currency: 'USD', carrier: 'MSC', routing: 'Direct', transit_days: 14, valid_until: D(20), summary: 'Two options',
  port_of_loading: 'Nhava Sheva', origin: 'Mumbai, India',
  options: [
    { label: 'MSC direct', total: 2400, currency: 'USD', carrier: 'MSC', routing: 'Direct', transit_days: 14, port_of_loading: 'Nhava Sheva' },
    { label: 'CMA CGM via Colombo', total: 2000, currency: 'USD', carrier: 'CMA CGM', routing: 'Via Colombo', transit_days: 22, port_of_loading: 'Mundra' },
  ],
};

// an import enquiry with no port of loading and no origin — saved without being asked for them
async function setup() {
  const fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_discharge: 'Jebel Ali', destination: 'Dubai', cargo_description: 'Garments 1x40HC', gross_weight_kg: '12000' })).id;
  const r = await vr.createVendorRequest(cora, { vendor_id: agent, service: 'rate', job_file_id: fileId, description: '1x40HC India → Jebel Ali' });
  const m = { internet_message_id: `<${Math.random()}@x>`, conversation_id: null, from_addr: 'rates@gulfagents.ae', from_name: 'Ravi', to_addrs: 'cora@x.ae', cc_addrs: null,
    subject: `RE: ${r.request_no}`, received_at: new Date(Date.now() + 60000).toISOString(), has_attachments: false, web_link: null, body_excerpt: 'Ex Nhava Sheva MSC direct USD 2400, ex Mundra CMA via CMB USD 2000' };
  await tx((c) => fileOnShipment(c, cora, fileId, m, 'tag'));
  const e = await one('select id from email_messages where message_id = $1', [m.internet_message_id]);
  return { fileId, r, emailId: e.id };
}

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Garments', email: 'buy@desert.ae' })).id;
  agent = (await createMaster(admin, 'vendors', { name: 'Gulf Agents', vendor_type: 'freight_agent', email: 'rates@gulfagents.ae' })).id;
  setAiNetwork((async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'record_rate', input: answer }] }), { status: 200 })) as typeof fetch);
});

test('no port of loading on the enquiry: not asked from the customer, then taken from the vendor\'s email', async () => {
  const { fileId, emailId } = await setup();
  const g: any = await getJobFile(cora, fileId);
  assert.ok(!g.enquiry_gaps.some((x: any) => x.key === 'port_of_loading'), 'the customer is not asked for the port of loading');
  answer = { ...TWO, options: undefined };
  const s: any = (await readQuote(cora, emailId)).suggestion;
  assert.deepEqual([s.answers.pol, s.answers.origin], ['Nhava Sheva', 'Mumbai, India']);
  await applyQuote(cora, s.id, {});
  const f = await one('select port_of_loading, origin from job_files where id = $1', [fileId]);
  assert.deepEqual([f.port_of_loading, f.origin], ['Nhava Sheva', 'Mumbai, India']);
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Port of loading taken from the vendor''s email'`, [fileId]));
  // the quotation says it: POL Nhava Sheva, POD Jebel Ali
  const rq = await one(`select id from vendor_requests where job_file_id = $1`, [fileId]);
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
    lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2400', margin_type: 'percent', margin_value: '10', vendor_request_id: rq.id }] })).id;
  const x: any = await qt.getQuotation(cora, id);
  assert.deepEqual([x.details[0].pol, x.details[0].pod, x.details[0].line], ['Nhava Sheva', 'Jebel Ali', 'MSC']);
});

test('a port already on the enquiry is never overwritten — a different one from the vendor is only noted', async () => {
  const { fileId, emailId } = await setup();
  await q(`update job_files set port_of_loading = 'Chennai' where id = $1`, [fileId]);
  answer = { ...TWO, options: undefined };
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, {});
  assert.equal((await one('select port_of_loading from job_files where id = $1', [fileId])).port_of_loading, 'Chennai');
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title like 'The vendor quotes from Nhava Sheva; the enquiry says Chennai%'`, [fileId]));
});

test('two options, only one ticked: the other is listed and can be added later as its own option, once', async () => {
  const { fileId, emailId } = await setup();
  answer = TWO;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, { main: 0, extra: [] });                    // the mistake: only MSC ticked
  let box: any = await quoteBox(cora, fileId);
  assert.deepEqual(box.left.map((x: any) => x.options.map((o: any) => [o.i, o.label, o.pol])), [[[1, 'CMA CGM via Colombo', 'Mundra']]]);
  const res: any = await addLeftOption(cora, s.id, { option: 1 });
  assert.match(res.added, /option 2: CMA CGM via Colombo/);
  const routes = await q('select option_no, pol, pod, label from enquiry_routes where job_file_id = $1 order by option_no', [fileId]);
  assert.deepEqual(routes.map((r: any) => [r.option_no, r.pol, r.pod, r.label]), [[1, 'Nhava Sheva', 'Jebel Ali', null], [2, 'Mundra', 'Jebel Ali', 'CMA CGM via Colombo']]);
  const rates = await q(`select quoted_cost::text, carrier, status from vendor_requests where job_file_id = $1 order by created_at`, [fileId]);
  assert.deepEqual(rates.map((r: any) => [r.quoted_cost, r.carrier, r.status]), [['2400.00', 'MSC', 'quoted'], ['2000.00', 'CMA CGM', 'quoted']]);
  box = await quoteBox(cora, fileId);
  assert.deepEqual(box.left, [], 'nothing left to add');
  await assert.rejects(addLeftOption(cora, s.id, { option: 1 }), /already on this enquiry/);
  await assert.rejects(addLeftOption(cora, s.id, { option: 0 }), /already on this enquiry/);
});

test('a rate saved before this change (no record of the ticked option) still shows the right option as left', async () => {
  const { fileId, emailId } = await setup();
  answer = TWO;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, { main: 1, extra: [] });                    // CMA saved
  await q(`update ai_suggestions set applied_keys = '["quoted_cost","currency"]' where id = $1`, [s.id]);   // as saved before 7 Dec
  const box: any = await quoteBox(cora, fileId);
  assert.deepEqual(box.left[0].options.map((o: any) => o.label), ['MSC direct']);
  await addLeftOption(cora, s.id, { option: 0 });
  assert.deepEqual((await quoteBox(cora, fileId) as any).left, []);
});

test('no adding once the customer has confirmed', async () => {
  const { fileId, emailId } = await setup();
  answer = TWO;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, { main: 0, extra: [] });
  await q(`update job_files set stage = 'customer_confirmed' where id = $1`, [fileId]);
  assert.deepEqual((await quoteBox(cora, fileId) as any).left, []);
  await assert.rejects(addLeftOption(cora, s.id, { option: 1 }), /confirmed|locked/i);
});
