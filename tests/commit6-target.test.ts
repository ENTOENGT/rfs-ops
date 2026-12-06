/** 6 Dec: (1) local charges shown in USD stay USD in the revised quotation after a negotiation; (2) the customer gave a target,
 *  the vendor then came down — the team is told, the quotation warns when it goes BELOW the customer's target, and one click
 *  raises it to exactly that target (the better rate becomes our margin). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as qt from '../src/server/quotations';
import * as vr from '../src/server/vendorreqs';
import { answerQuote, answerLinks } from '../src/server/quoteanswers';
import { nativeLine, customerView } from '../src/lib/quoteView';

const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
const RATE = '0.272294';
let admin: Actor, cora: Actor, sam: Actor, cust: string, vendor: string;
before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Furniture LLC', email: 'buy@desert.ae' })).id;
  vendor = (await createMaster(admin, 'vendors', { name: 'MSC', vendor_type: 'shipping_line', email: 'rates@msc.example' })).id;
});
const file = async () => (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
  origin: 'Ho Chi Minh City', port_of_loading: 'VNSGN', destination: 'Jebel Ali', port_of_discharge: 'Jebel Ali', cargo_description: 'Furniture 1x40HC' })).id;
const sell = async (id: string) => Number(customerView(await q('select * from quotation_lines where quotation_id = $1', [id]), 'USD').totals(undefined).total);

test('local charges switched to USD stay USD in the revised quotation; AED ones stay AED', async () => {
  const f = await file();
  const thc = nativeLine({ description: 'THC', charge_unit: 'container', quantity: '1', margin_type: '', margin_value: '', section: 'local' }, 'AED', '1100', '1100', 'USD', RATE);
  const thcUsd = { ...thc, sell_currency: null, sell_original: null, sell_fx: null };          // "Customer sees" changed to USD
  const dpc = nativeLine({ description: 'DPC', charge_unit: 'document', quantity: '1', margin_type: '', margin_value: '', section: 'local' }, 'AED', '55', '55', 'USD', RATE);
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: f, currency: 'USD', valid_until: D(10), lines: [
    { description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2750', margin_type: 'percent', margin_value: '10' }, thcUsd, dpc] })).id;
  await q(`update quotations set status = 'sent', sent_at = now() where id = $1`, [id]);
  await qt.quotationAction(cora, id, { action: 'match_target', target: String(Math.round(await sell(id)) - 50) });
  const v2: any = await qt.getQuotation(cora, id);
  assert.equal(v2.version_no, 2);
  const [t, d] = [v2.lines.find((l: any) => l.description === 'THC'), v2.lines.find((l: any) => l.description === 'DPC')];
  assert.deepEqual([t.cost_currency, t.cost_original, t.sell_currency, t.sell_rate], ['AED', '1100.00', null, '299.52'], 'THC: cost AED 1,100, customer sees USD 299.52 — kept');
  assert.deepEqual([d.sell_currency, d.sell_original], ['AED', '55.00'], 'DPC stays AED 55');
  const copy: any = await qt.customerCopy(cora, id).catch(async () => { await qt.quotationAction(admin, id, { action: 'approve' }); return qt.customerCopy(cora, id); });
  assert.deepEqual(copy.lines.map((l: any) => `${l.description} ${l.currency}`), ['Ocean freight USD', 'THC USD', 'DPC AED']);
});

test('customer target → vendor comes down → the team is told, the quotation warns below the target, one click raises it to the target', async () => {
  const f = await file();
  const r = await vr.createVendorRequest(cora, { vendor_ids: [vendor], service: 'rate', job_file_id: f, description: '1x40HC VNSGN → Jebel Ali' });
  await vr.vendorRequestAction(cora, r.id, { status: 'quoted', currency: 'USD', quoted_cost: '2750', rate_valid_until: D(10) });
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: f, currency: 'USD', valid_until: D(10), lines: [
    { description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2750', margin_type: 'percent', margin_value: '10', vendor_request_id: r.id }] })).id;
  assert.equal(await sell(id), 3060, 'the customer was sent USD 3,060 (3,055.56 rounded)');
  // the customer asks for USD 2,950
  await answerLinks(id, 1, [null]);
  const tok = (await one(`select token from quote_answers where quotation_id = $1 and version_no = 1`, [id])).token;
  await answerQuote(tok, { answer: 'negotiate', target_rate: '2950', comment: 'Our target is 2950' }, '1.2.3.4');
  let g: any = await qt.getQuotation(cora, id);
  assert.deepEqual(g.customer_targets.map((x: any) => [x.target, x.now, x.below]), [[2950, 3060, false]]);

  // the vendor comes down to USD 2,500 → the team gets "quote the customer's target, not lower"
  await vr.vendorRequestAction(cora, r.id, { what: 'revise_rate', quoted_cost: '2500', note: 'Better rate for this customer' });
  const n = await one(`select title from notifications where user_id = $1 and event = 'quote_target' order by created_at desc limit 1`, [sam.id]);
  assert.ok(n, 'the Salesman is told');
  assert.match(n.title, /vendor now USD 2500\.00 \(was 2750\.00\).*the customer asked for USD 2,950 — quote that, not lower/);

  // the coordinator revises with the new cost and the usual 10% margin: USD 2,777.78 — below the customer's own target
  await qt.quotationAction(cora, id, { action: 'revise', reason: 'Better vendor rate' });
  const x: any = await qt.getQuotation(cora, id);
  await qt.updateQuotation(cora, id, { lines: x.lines.map((l: any) => ({ ...l, cost_rate: '2500' })) });
  g = await qt.getQuotation(cora, id);
  assert.deepEqual(g.customer_targets.map((t: any) => [t.target, t.below, t.gap]), [[2950, true, 170]], 'warned: USD 170 below what the customer asked');
  // one click: raised to exactly the customer's target, in place (no extra revision), approved again inside the cap
  await qt.quotationAction(cora, id, { action: 'match_target', target: '2950', raise: true });
  g = await qt.getQuotation(cora, id);
  assert.deepEqual([g.version_no, await sell(id), g.customer_targets[0].below], [2, 2950, false]);
  assert.equal(g.lines[0].sell_rate, '2950.00');
  assert.ok(Number(g.totals.margin_pct) > 15, `our margin grows to ${g.totals.margin_pct}%`);
  assert.ok(await one(`select 1 from quotation_events where quotation_id = $1 and title = 'Selling raised to the customer''s target'`, [id]));
  // never lowered by mistake through this button
  await assert.rejects(qt.quotationAction(cora, id, { action: 'match_target', target: '2950', raise: true }), /already at the customer's target/);
});
