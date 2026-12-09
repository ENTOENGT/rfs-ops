/** 4 Dec (commit 5 part C, migration 055): local charges in AED on a USD quotation with a total per currency (point 9);
 *  a revised quotation goes with the option(s) worked on, unless others are ticked (point 10). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as rt from '../src/server/routing';
import * as qt from '../src/server/quotations';
import { emailDraft } from '../src/server/emails';
import { quotationPdf } from '../src/server/quotepdf';
import { customerView, totalsText, ratesText } from '../src/lib/quoteView';

let admin: Actor, cora: Actor, cust: string, fileId: string;
const routes: Record<string, string> = {};
const D = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Retail', email: 'info@desert.ae' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, direction: 'import', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB', origin: 'Shanghai', port_of_loading: 'CNSHA',
    destination: 'Dubai', port_of_discharge: 'AEJEA', cargo_description: 'Tiles', needs_clearance: true })).id;
  const g = await rt.routeAction(cora, fileId, { step: 'add', origin_city: 'Ningbo', pol: 'CNNGB', origin_country: 'China' });
  for (const r of g.routes) routes[r.pol] = r.id;
});

test('point 9: the view keeps each currency apart, rounds each to the nearest whole number and gives one total at the stated rate', () => {
  const v = customerView([
    { description: 'Ocean freight', quantity: 2, sell_rate: '1203.00' },
    { description: 'DO fee', quantity: 1, sell_rate: '231.46', sell_currency: 'AED', sell_original: '850.00', sell_fx: '0.272300', section: 'local' },
    { description: 'Clearance', quantity: 1, sell_rate: '93.00', sell_currency: 'AED', sell_original: '341.53', sell_fx: '0.272300', section: 'local' },
    { description: 'Inspection', quantity: 1, sell_rate: '50.00', sell_currency: 'AED', sell_original: '183.62', sell_fx: '0.272300', optional: true },
  ], 'USD');
  assert.deepEqual(v.lines.map((l) => [l.currency, l.amount]), [['USD', '2406.00'], ['AED', '850.47'], ['AED', '341.53'], ['AED', '183.62']]);
  const t = v.totals(undefined);
  assert.deepEqual(t.by_currency, [{ currency: 'USD', amount: '2406.00' }, { currency: 'AED', amount: '1192.00' }], '"if applicable" not counted; each currency rounded');
  assert.equal(totalsText(t), 'USD 2,406.00 + AED 1,192.00');
  assert.equal(t.consolidated?.amount, '2730.58', '1192 AED × 0.2723 = 324.58 USD');
  assert.equal(ratesText(t), '1 USD = 3.6724 AED');
  assert.equal(customerView([{ description: 'x', quantity: 1, sell_rate: '995' }], 'AED').totals(undefined).consolidated, null, 'one currency: no second total');
});

let quoteId: string;
test('point 9: a USD quotation with local charges in AED — saved, totals per currency in the email, PDF and print copy', async () => {
  quoteId = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
    lines: [
      { description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '1000', sell_rate: '1250', route_id: routes.CNSHA },
      { description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '900', sell_rate: '1150', route_id: routes.CNNGB },
      // typed in AED: the selling in USD follows amount × rate
      { description: 'Customs clearance', charge_unit: 'shipment', quantity: '1', cost_rate: '100', sell_rate: '0', section: 'local', sell_currency: 'AED', sell_original: '600', sell_fx: '0.2723', route_id: routes.CNSHA },
      // with a margin: the AED amount follows the selling
      { description: 'Delivery', charge_unit: 'trip', quantity: '1', cost_rate: '100', margin_type: 'amount', margin_value: '36.15', section: 'local', sell_currency: 'AED', sell_fx: '0.2723', route_id: routes.CNNGB },
    ] })).id;
  const ls = await q('select description, sell_rate, sell_currency, sell_original, sell_fx from quotation_lines where quotation_id = $1 order by sort_order', [quoteId]);
  assert.deepEqual(ls.slice(2).map((l: any) => [l.sell_rate, l.sell_currency, l.sell_original]), [['163.38', 'AED', '600.00'], ['136.15', 'AED', '500.00']]);
  await assert.rejects(qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', currency: 'USD',
    lines: [{ description: 'DO', charge_unit: 'shipment', quantity: '1', cost_rate: '1', sell_rate: '0', sell_currency: 'AED', sell_original: '10', sell_fx: 'x' }] }), /exchange rate from AED to USD/);
  await qt.quotationAction(cora, quoteId, { action: 'submit' });
  if ((await one('select status from quotations where id = $1', [quoteId])).status !== 'approved') await qt.quotationAction(admin, quoteId, { action: 'approve' });

  const mail: any = await emailDraft(cora, { kind: 'quotation', id: quoteId });
  assert.match(mail.body, /Customs clearance – AED 600\.00/);
  assert.match(mail.body, /Option 1 total: USD 1,250\.00 \+ AED 600\.00 \(all in USD 1,413\.38 at 1 USD = 3\.6724 AED\)/);
  assert.match(mail.body, /exclusive of VAT. VAT will be applied/, 'the VAT note');
  assert.match(mail.blocks[0].html, /Local charges \(AED\)/);
  assert.deepEqual(mail.picked?.sort(), [routes.CNSHA, routes.CNNGB].sort(), 'version 1: every option goes');

  const copy: any = await qt.customerCopy(cora, quoteId);
  assert.deepEqual(copy.options.map((o: any) => o.totals.by_currency.map((b: any) => `${b.currency} ${b.amount}`)), [['USD 1250.00', 'AED 600.00'], ['USD 1150.00', 'AED 500.00']]);
  assert.ok(!JSON.stringify(copy).includes('cost'), 'no cost on the customer copy');

  // without the second total
  await q('update quotations set show_consolidated = false where id = $1', [quoteId]);
  assert.equal((await qt.customerCopy(cora, quoteId) as any).options[0].totals.consolidated, null);
  const pdf = await quotationPdf(cora, quoteId);
  assert.ok(pdf.bytes.length > 2000 && Buffer.from(pdf.bytes.slice(0, 5)).toString() === '%PDF-');
});

test('point 10: the revision goes with the changed option only; others can be ticked; version and options recorded', async () => {
  await qt.quotationAction(cora, quoteId, { action: 'revise', reason: 'Better rate from Ningbo' });
  const x: any = await qt.getQuotation(cora, quoteId);
  await qt.updateQuotation(cora, quoteId, { lines: x.lines.map((l: any) => l.route_id === routes.CNNGB && l.description === 'Ocean freight' ? { ...l, sell_rate: '1100' } : l) });
  await qt.quotationAction(cora, quoteId, { action: 'submit' });
  if ((await one('select status from quotations where id = $1', [quoteId])).status !== 'approved') await qt.quotationAction(admin, quoteId, { action: 'approve' });
  const g: any = await qt.getQuotation(cora, quoteId);
  assert.deepEqual([g.version_no, g.revised_options], [2, [routes.CNNGB]]);

  let mail: any = await emailDraft(cora, { kind: 'quotation', id: quoteId });
  assert.deepEqual(mail.picked, [routes.CNNGB], 'only the option worked on');
  assert.deepEqual(mail.route_options.map((o: any) => [o.option_no, o.revised]), [[1, false], [2, true]]);
  assert.doesNotMatch(mail.body, /CNSHA/);
  assert.match(mail.body, /revised in revision 1/);
  assert.equal((mail.body.match(/answer\//g) ?? []).length, 1, 'answer buttons for the option that goes out only');
  // the person ticks the other option too
  mail = await emailDraft(cora, { kind: 'quotation', id: quoteId, options: `${routes.CNSHA},${routes.CNNGB}` });
  assert.match(mail.body, /CNSHA/);
  assert.equal((await qt.customerCopy(cora, quoteId, 'pdf', [routes.CNNGB]) as any).options.length, 1, 'the PDF follows the ticks');
  // prepared → the version and options are kept on the quotation
  const { emailPrepared } = await import('../src/server/emails');
  await emailPrepared(cora, { kind: 'quotation', id: quoteId, options: [routes.CNNGB], to: ['info@desert.ae'], subject: 's', body: 'b' });
  const s = await one('select sent_version, sent_options from quotations where id = $1', [quoteId]);
  assert.deepEqual([s.sent_version, s.sent_options], [2, [routes.CNNGB]]);
  assert.ok(await one(`select 1 from quotation_events where quotation_id = $1 and details like '%version 2, option 2 (revised)%'`, [quoteId]));
});

// ---- 4 Dec follow-up: the revised quotation goes with ONLY the picked option(s), marked REVISED QUOTATION, the same in every copy
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
/** The words in the PDF the customer gets (pdftotext; the test is skipped where it is not installed). */
const pdfText = (bytes: Uint8Array) => { const f = join(mkdtempSync(join(tmpdir(), 'qpdf-')), 'q.pdf'); writeFileSync(f, bytes); return execFileSync('pdftotext', ['-layout', f, '-']).toString(); };
let hasPdfText = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { hasPdfText = false; }

test('revised quotation: original shows all three; then only the picked option(s), REVISED QUOTATION on top, same in print, PDF and email', { skip: !hasPdfText && 'pdftotext not installed' }, async () => {
  const f = (await createJobFile(cora, { customer_id: cust, salesman_id: (await one(`select id from users where full_name = 'Sam Sales'`)).id, direction: 'import', mode: 'sea_fcl',
    status: 'enquiry', incoterm: 'FOB', origin: 'Shanghai', port_of_loading: 'CNSHA', destination: 'Dubai', port_of_discharge: 'AEJEA', cargo_description: 'Tiles' })).id;
  await rt.routeAction(cora, f, { step: 'add', origin_city: 'Ningbo', pol: 'CNNGB', origin_country: 'China' });
  const g = await rt.routeAction(cora, f, { step: 'add', origin_city: 'Shenzhen', pol: 'CNSZX', origin_country: 'China' });
  const R: Record<string, string> = Object.fromEntries(g.routes.map((r: any) => [r.pol, r.id]));
  const L = (rid: string, sell: string) => ({ description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '1200', sell_rate: sell, route_id: rid });
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: f, currency: 'USD', valid_until: D(10),
    lines: [L(R.CNSHA, '1500'), L(R.CNNGB, '1700'), L(R.CNSZX, '1900')] })).id;
  assert.equal((await one('select status from quotations where id = $1', [id])).status, 'approved', 'inside the cap: approved when saved');
  const opts = (c: any) => (c.options ?? []).map((o: any) => o.option_no);

  // 1. the original: all three options, no REVISED label
  let copy: any = await qt.customerCopy(cora, id);
  assert.deepEqual([opts(copy), copy.revision], [[1, 2, 3], null]);
  let txt = pdfText((await quotationPdf(cora, id)).bytes);
  assert.doesNotMatch(txt, /REVISED/);
  assert.match(txt, /Option 1:[\s\S]*Option 2:[\s\S]*Option 3:/);
  const { emailPrepared } = await import('../src/server/emails');
  await emailPrepared(cora, { kind: 'quotation', id, to: ['info@desert.ae'], subject: 'Quotation', body: 'x' });

  // 2. the customer negotiates option 2: we change it to 1,600 — the version sent is kept, this becomes revision 1
  const x: any = await qt.getQuotation(cora, id);
  await qt.updateQuotation(cora, id, { lines: x.lines.map((l: any) => (l.route_id === R.CNNGB ? { ...l, sell_rate: '1600' } : l)) });
  const g2: any = await qt.getQuotation(cora, id);
  assert.deepEqual([g2.version_no, g2.status, g2.revised_options], [2, 'approved', [R.CNNGB]]);
  assert.ok(await one(`select 1 from quotation_versions where quotation_id = $1 and version_no = 1 and reason = 'revised'`, [id]), 'the sent version is kept');
  copy = await qt.customerCopy(cora, id);
  assert.deepEqual([opts(copy), copy.revision.no], [[2], 1], 'only option 2, revision 1');
  assert.deepEqual(copy.options[0].totals.by_currency, [{ currency: 'USD', amount: '1600.00' }], 'only the new price');
  txt = pdfText((await quotationPdf(cora, id)).bytes);
  assert.match(txt, /REVISED QUOTATION/);
  assert.match(txt, /Revision 1/);
  assert.match(txt, /Option 2:/);
  assert.doesNotMatch(txt, /Option [13]:|CNSHA|CNSZX|1,700|1,500|1,900/);
  let mail: any = await emailDraft(cora, { kind: 'quotation', id });
  assert.deepEqual(mail.picked, [R.CNNGB]);
  assert.doesNotMatch(mail.body, /CNSHA|CNSZX|1,700\.00/);

  // 3. the person ticks options 1 and 3 instead: saved, and print, download (PDF) and email all follow it
  await qt.quotationAction(cora, id, { action: 'pick_options', options: [R.CNSHA, R.CNSZX] });
  copy = await qt.customerCopy(cora, id);
  assert.deepEqual(opts(copy), [1, 3]);
  txt = pdfText((await quotationPdf(cora, id)).bytes);
  assert.match(txt, /Option 1:[\s\S]*Option 3:/);
  assert.doesNotMatch(txt, /Option 2:|CNNGB/);
  mail = await emailDraft(cora, { kind: 'quotation', id });
  assert.deepEqual(mail.picked, [R.CNSHA, R.CNSZX]);
  assert.match(mail.body, /CNSHA[\s\S]*CNSZX/);
  assert.doesNotMatch(mail.body, /CNNGB/);
  assert.equal((mail.body.match(/answer\//g) ?? []).length, 2, 'answer buttons for options 1 and 3 only');
  await assert.rejects(qt.quotationAction(cora, id, { action: 'pick_options', options: [] }), /at least one option/);

  // the original quotation stays as it was sent
  const v1 = await one(`select snapshot from quotation_versions where quotation_id = $1 and version_no = 1 and reason = 'revised'`, [id]);
  assert.deepEqual(v1.snapshot.lines.map((l: any) => Number(l.sell_rate)), [1500, 1700, 1900]);
});

test('origin charges, freight and local charges each in their own block with a subtotal; the total in every currency at the bottom', { skip: !hasPdfText && 'pdftotext not installed' }, async () => {
  await q(`insert into settings (key, value) values ('fx_EUR', '4.30'::jsonb) on conflict (key) do update set value = excluded.value`);
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'air', currency: 'USD', valid_until: D(10), origin: 'Barcelona', destination: 'Dubai (DWC)',
    lines: [
      { description: 'Pick up', charge_unit: 'shipment', quantity: '1', cost_rate: '250', sell_rate: '0', section: 'origin', sell_currency: 'EUR', sell_original: '270', sell_fx: '1.17' },
      { description: 'Terminal fee', charge_unit: 'kg', quantity: '634', cost_rate: '0.05', sell_rate: '0', section: 'origin', sell_currency: 'EUR', sell_original: '0.05', sell_fx: '1.17' },
      { description: 'Air freight (7L via DWC)', charge_unit: 'kg', quantity: '634', cost_rate: '2.00', sell_rate: '2.50' },
      { description: 'Delivery order', charge_unit: 'shipment', quantity: '1', cost_rate: '50', sell_rate: '0', section: 'local', sell_currency: 'AED', sell_original: '250', sell_fx: '0.2723' },
    ] })).id;
  if ((await one('select status from quotations where id = $1', [id])).status !== 'approved') await qt.quotationAction(admin, id, { action: 'approve' });
  const mail: any = await emailDraft(cora, { kind: 'quotation', id });
  assert.match(mail.body, /Origin charges \(EUR\):\n• Pick up – EUR 270\.30[\s\S]*Origin charges total: EUR 302\.00\n\nFreight \(USD\):[\s\S]*Freight total: USD 1,585\.00\n\nLocal charges \(AED\):[\s\S]*Local charges total: AED 250\.00/);
  assert.match(mail.body, /Total: USD 1,585\.00 \+ AED 250\.00 \+ EUR 302\.00 \(all in USD 2,006\.42 at 1 EUR = 1\.17 USD, 1 USD = 3\.6724 AED\)/);
  const txt = pdfText((await quotationPdf(cora, id)).bytes);
  assert.match(txt, /Origin charges \(EUR\)[\s\S]*Freight \(USD\)[\s\S]*Local charges \(AED\)[\s\S]*Total in USD[\s\S]*Total in AED[\s\S]*Total in EUR[\s\S]*All in USD/);
  assert.match((await one('select section from quotation_lines where quotation_id = $1 and description = $2', [id, 'Pick up'])).section, /^origin$/);
});
