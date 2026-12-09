/** 1 Dec (commit 4, part 1, migration 049): approval only when it matters, round-off for the customer, lines in two currencies,
 *  the customer's target worked out (match from our margin, or ask the vendor from THEIR rate), "Thanks and Regards". */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as qt from '../src/server/quotations';
import { negotiationPlan, setVendorAsk } from '../src/server/negotiate';
import { customerRounded } from '../src/lib/quoteRound';
import { settleTotal } from '../src/server/quotereader';
import { emailDraft } from '../src/server/emails';

let admin: Actor, cora: Actor, sam: Actor, cust: string, fileId: string, rate: any, rate2: any;

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(sam, 'customers', { name: 'Red Chief', email: 'buy@redchief.in' })).id;
  const line = (await createMaster(admin, 'vendors', { name: 'MSC Agency', vendor_type: 'shipping_line', email: 'rates@msc.example' })).id;
  const line2 = (await createMaster(admin, 'vendors', { name: 'Hapag Agency', vendor_type: 'shipping_line', email: 'rates@hl.example' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_loading: 'Nhava Sheva', port_of_discharge: 'Jebel Ali', cargo_description: 'Rice' })).id;
  rate = await vr.createVendorRequest(admin, { vendor_id: line, service: 'rate', job_file_id: fileId, description: '1x40HC' });
  await vr.vendorRequestAction(admin, rate.id, { status: 'quoted', currency: 'AED', charges: [
    { section: 'freight', description: 'Ocean freight', quantity: 1, amount: '3500', currency: 'AED' },
    { section: 'origin', description: 'Origin THC', quantity: 1, amount: '500', currency: 'AED' }] });
  rate2 = await vr.createVendorRequest(admin, { vendor_id: line2, service: 'rate', job_file_id: fileId, description: '1x40HC' });
  await vr.vendorRequestAction(admin, rate2.id, { status: 'quoted', quoted_cost: '3300', currency: 'AED' });
});

const mkQuote = async (cost: string, sell: string) => (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'AED',
  lines: [{ description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: cost, sell_rate: sell, vendor_request_id: rate.id }] })).id;

test('point 1: the Salesman approves only below 5% margin or above AED 100,000; otherwise it goes straight through', async () => {
  const ok = await mkQuote('4000', '4600');                                          // 13% margin, small: no Salesman
  await qt.quotationAction(cora, ok, { action: 'submit' });
  assert.equal((await qt.getQuotation(cora, ok)).status, 'approved');
  const low = await mkQuote('4000', '4150');                                         // 3.6%: Salesman (and a manager, below 10%)
  await qt.quotationAction(cora, low, { action: 'submit' });
  let d: any = await qt.getQuotation(cora, low);
  assert.deepEqual([d.status, d.approvals.salesman, d.needs_manager], ['pending_approval', 'waiting', true]);
  const mid = await mkQuote('4000', '4300');                                         // 7%: inside the cap — 4 Dec: no approval at all
  await qt.quotationAction(cora, mid, { action: 'submit' });
  d = await qt.getQuotation(cora, mid);
  assert.equal(d.status, 'approved', 'no manager either (before 4 Dec it went to a manager below 10%)');
  const big = await mkQuote('100000', '120000');                                     // above AED 100,000: Salesman
  await qt.quotationAction(cora, big, { action: 'submit' });
  d = await qt.getQuotation(cora, big);
  assert.deepEqual([d.status, d.approvals.salesman, d.needs_manager], ['pending_approval', 'waiting', true], 'above AED 100,000: Salesman, then a manager');
});

test('point 13: the customer sees each total to the nearest whole number, no rounding line; our lines and margin stay as they are', async () => {
  const r = customerRounded([{ quantity: '1', sell_rate: '4000' }, { quantity: '1', sell_rate: '312.40' }, { quantity: '1', sell_rate: '50', optional: true }]);
  assert.deepEqual([r.lines[0].sell_rate, r.lines[1].sell_rate, r.lines[2].sell_rate, r.round_off], ['3999.60', '312.40', '50', -0.4]);
  assert.equal(customerRounded([{ quantity: '1', sell_rate: '4315.60' }]).lines[0].sell_rate, '4316.00', 'up when nearer');
  const two = customerRounded([{ quantity: '1', sell_rate: '105.40', route_id: 'a' }, { quantity: '1', sell_rate: '206.70', route_id: 'b' }]);
  assert.deepEqual([two.lines[0].sell_rate, two.lines[1].sell_rate], ['105.00', '207.00'], 'each option on its own');
  assert.equal(customerRounded([{ quantity: '7', sell_rate: '101.10' }]).round_off, 0, 'no line it fits into exactly: left as it is');

  const id = await mkQuote('4000', '4613.40');
  await qt.quotationAction(cora, id, { action: 'submit' });
  const d: any = await qt.getQuotation(cora, id);
  assert.equal(d.totals.sell_total, '4613.40', 'inside the CRM: the real figure');
  assert.equal(d.round_off.total, -0.4);
  const copy: any = await qt.customerCopy(cora, id);
  assert.deepEqual([copy.total, copy.lines.length], ['4613.00', 1], 'customer copy: rounded, no extra line');
  const mail: any = await emailDraft(cora, { kind: 'quotation', id });
  assert.match(mail.body, /AED 4,613\.00/);
  assert.doesNotMatch(mail.body, /4,613\.40/);
});

test('point 10: agent lines in two currencies are all kept, each in its own currency, the total at the Settings rate', () => {
  const L = (d: string, a: number, c: string) => ({ section: 'freight', description: d, basis: null, quantity: 1, amount: a, currency: c });
  const r = settleTotal(null, 'USD', [L('Ocean freight', 1000, 'USD'), L('DO fee', 367.25, 'AED')], { USD: 3.6725 });
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[1].exchange_rate, 0.272294);
  assert.equal(r.total, 1100);
  assert.match(r.note!, /USD and AED.*1 AED = 0\.272294 USD/);
  const none = settleTotal(null, 'USD', [L('Ocean freight', 1000, 'USD'), L('Origin', 50, 'GBP')], { USD: 3.6725 });
  assert.deepEqual([none.lines.length, /No exchange rate from GBP/.test(none.note!)], [0, true], 'no rate: never added as if one currency');
  // the Barcelona airfreight quote: everything in EUR stays one currency
  const eur = settleTotal(null, 'EUR', [L('Terminal fee', 31.7, 'EUR'), L('Pick up', 270, 'EUR'), L('Airfreight 7L DWC', 1369.44, 'EUR')]);
  assert.deepEqual([eur.total, eur.lines.length], [1671.14, 3]);
});

test('points 11 / 12: the target worked out — match from our margin, or ask the agent from their own rate (not the customer\'s price)', async () => {
  const id = await mkQuote('4000', '4600');
  await qt.quotationAction(cora, id, { action: 'submit' });
  await qt.quotationAction(cora, id, { action: 'send' });
  const p: any = await negotiationPlan(cora, id, { target: '4200' });
  assert.deepEqual([p.now.sell, p.now.cost, p.match.margin, p.match.margin_pct], [4600, 4000, 200, 4.76]);
  assert.ok(p.match.approvals.some((x: string) => /Salesman/.test(x)), 'below 5%: the Salesman approves');
  // keep 10% at 4,200 → cost 3,780 → 220 off the vendor's 4,000 (never "4,200")
  assert.deepEqual([p.keep_cost, p.reduction, p.vendor.ask, p.vendor.expected_margin_pct], [3780, 220, 3780, 10]);
  assert.equal(p.vendor.charges.find((c: any) => c.description === 'Ocean freight').negotiable, 'Most likely');
  assert.deepEqual(p.vendor.others.map((o: any) => [o.vendor_name, o.fits]), [['Hapag Agency', true]], 'another agent fits at the target');
  await setVendorAsk(cora, { vendor_request_id: rate.id, amount: p.vendor.ask });
  const mail: any = await emailDraft(cora, { kind: 'vendor_request', id: rate.id, update: 'target_rate_request' });
  assert.match(mail.body, /a rate of AED 3,780\.00/);
  assert.doesNotMatch(mail.body, /4,200/);

  // point 12: match it ourselves → new version with the lower selling, then approval as usual
  await qt.quotationAction(cora, id, { action: 'match_target', target: 4200 });
  let d: any = await qt.getQuotation(cora, id);
  assert.deepEqual([d.status, d.version_no, d.totals.sell_total, d.lines[0].margin_type], ['draft', 2, '4200.00', null]);
  await qt.quotationAction(cora, id, { action: 'submit' });
  d = await qt.getQuotation(cora, id);
  assert.deepEqual([d.status, d.approvals.salesman], ['pending_approval', 'waiting']);
  assert.ok(d.events.some((e: any) => /target matched/i.test(e.title)));
});

test('point 4: with a signature picture the email ends "Thanks and Regards," only — no second name block', async () => {
  const id = await mkQuote('4000', '4600');
  await qt.quotationAction(cora, id, { action: 'submit' });
  let mail: any = await emailDraft(cora, { kind: 'quotation', id });
  assert.match(mail.body, /Thanks and Regards,\nCora Coord/);
  await q(`insert into user_signatures (user_id, mime, data, width, height) values ($1, 'image/png', '\\x00', 10, 10)`, [cora.id]);
  mail = await emailDraft(cora, { kind: 'quotation', id });
  assert.match(mail.body, /Thanks and Regards,$/);
  assert.doesNotMatch(mail.body, /Best regards/);
});
