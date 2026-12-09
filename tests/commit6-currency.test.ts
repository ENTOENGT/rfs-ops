/** 6 Dec: local charges are AED and stay AED — cost and selling — on a USD quotation; freight keeps USD. The same figures on
 *  the quotation, the customer copy, the PDF, the email and after editing, negotiating and revising. Amounts from the
 *  user's screenshots (THC 1,100 · port handling 314 · DPC 55 · DO 580 · …). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import { calcLocal } from '../src/server/localcharges';
import * as qt from '../src/server/quotations';
import { quotationPdf } from '../src/server/quotepdf';
import { emailDraft } from '../src/server/emails';
import { nativeLine, customerView } from '../src/lib/quoteView';

let hasPdfText = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { hasPdfText = false; }
const pdfText = (b: Uint8Array) => { const f = join(mkdtempSync(join(tmpdir(), 'cur-')), 'q.pdf'); writeFileSync(f, b); return execFileSync('pdftotext', ['-layout', f, '-']).toString(); };
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

const LOCAL: [string, string][] = [['Terminal handling (THC) (40 ft)', '1100'], ['Port handling (40 ft)', '314'], ['DPC', '55'], ['Delivery order', '580'],
  ['Import declaration (FZE)', '105'], ['Token (40 ft)', '50'], ['Container maintenance / washing (40 ft)', '445'], ['Gate pass', '73.50'], ['Transportation Jebel Ali port to DIC (40 ft)', '1250']];
const WRONG = ['4,039.75', '1,153.17', '201.99', '2,130.05', '385.61', '183.63', '1,634.26', '269.93', '4,590.63'];
const RATE = '0.272294';                                           // USD for 1 AED (1 / 3.6725), as Settings gives it

let admin: Actor, cora: Actor, cust: string, fileId: string;
before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Furniture LLC', email: 'buy@desert.ae' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB', origin: 'Ho Chi Minh City',
    port_of_loading: 'VNSGN', destination: 'Jebel Ali', port_of_discharge: 'Jebel Ali', cargo_description: 'Furniture 1x40HC' })).id;
});
// the lines exactly as the form sends them: freight in USD with 10% margin, local charges AED (cost = selling, no margin)
const lines = () => [
  { description: 'Freight and charges (all-in)', charge_unit: 'shipment', quantity: '1', cost_rate: '2750', margin_type: 'percent', margin_value: '10', section: 'freight' },
  ...LOCAL.map(([d, a]) => nativeLine({ description: d, charge_unit: 'container', quantity: '1', margin_type: '', margin_value: '', section: 'local' }, 'AED', a, a, 'USD', RATE)),
];

test('the local charges card gives its AED amounts and the rate — nothing is guessed 1:1', async () => {
  const r: any = await calcLocal(cora, { file_id: fileId, currency: 'USD' });
  assert.equal(r.card.currency, 'AED');
  assert.equal(r.no_rate, false);
  assert.equal(Number(r.fx), Number(RATE));
  const l = r.lines.find((x: any) => Number(x.cost_original) > 0);
  assert.equal(Number(l.cost_rate), Math.round(Number(l.cost_original) * Number(RATE) * 100) / 100, 'the USD figure is worked out FROM the AED amount');
});

let id: string;
test('USD freight + AED local charges: each keeps its own currency; saving again and again changes nothing', async () => {
  id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10), lines: lines() })).id;
  const shown = async () => (await q(`select description, cost_currency, cost_original, cost_rate, sell_currency, sell_original, sell_rate from quotation_lines where quotation_id = $1 order by sort_order`, [id]));
  const first = await shown();
  assert.deepEqual(first.slice(1, 5).map((l: any) => [l.cost_currency, l.cost_original, l.sell_currency, l.sell_original]),
    [['AED', '1100.00', 'AED', '1100.00'], ['AED', '314.00', 'AED', '314.00'], ['AED', '55.00', 'AED', '55.00'], ['AED', '580.00', 'AED', '580.00']]);
  assert.equal(first[1].sell_rate, '299.52', 'inside the CRM: AED 1,100 counts as USD 299.52 — not USD 1,100');
  assert.equal(first[0].sell_rate, '3055.56', 'freight: USD 2,750 + 10% margin = USD 3,055.56');
  // edit and save three times, the way the form sends the lines back
  for (let i = 0; i < 3; i++) {
    const x: any = await qt.getQuotation(cora, id);
    await qt.updateQuotation(cora, id, { lines: x.lines });
  }
  assert.deepEqual(await shown(), first, 'no repeated conversion');
  const t = (await qt.getQuotation(cora, id) as any).totals;
  const aed = LOCAL.reduce((s, [, a]) => s + Number(a), 0);
  assert.equal(aed, 3972.5);
  assert.ok(Math.abs(Number(t.cost_total) - (2750 + aed * Number(RATE))) < 0.1, 'cost in USD = 2,750 + AED 3,972.50 at the rate');
  assert.ok(Number(t.margin_pct) > 5, `margin ${t.margin_pct}% — no longer the false 4.35% from AED read as USD`);
});

test('customer copy, PDF and email: AED 1,100 / 314 / 55 / 580 — never 4,039.75 etc.; totals per currency', { skip: !hasPdfText && 'pdftotext not installed' }, async () => {
  if ((await one('select status from quotations where id = $1', [id])).status !== 'approved') await qt.quotationAction(admin, id, { action: 'approve' });
  const copy: any = await qt.customerCopy(cora, id);
  assert.deepEqual(copy.lines.filter((l: any) => l.section === 'local').slice(0, 4).map((l: any) => `${l.currency} ${l.amount}`), ['AED 1100.00', 'AED 314.00', 'AED 55.00', 'AED 580.00']);
  assert.deepEqual(copy.totals.by_currency, [{ currency: 'USD', amount: '3056.00' }, { currency: 'AED', amount: '3973.00' }]);
  const txt = pdfText((await quotationPdf(cora, id)).bytes);
  for (const a of ['AED 1,100.00', 'AED 314.00', 'AED 55.00', 'AED 580.00', 'USD 3,056.00']) assert.ok(txt.includes(a), `PDF shows ${a}`);
  for (const w of WRONG) assert.ok(!txt.includes(w), `PDF never shows ${w}`);
  const mail: any = await emailDraft(cora, { kind: 'quotation', id });
  assert.match(mail.body, /Terminal handling \(THC\) \(40 ft\) – AED 1,100\.00/);
  for (const w of WRONG) assert.ok(!mail.body.includes(w));
});

test('negotiation and revision: only the USD freight moves; the AED local charges stay AED 1,100 etc.', async () => {
  await q(`update quotations set status = 'sent', sent_at = now() where id = $1`, [id]);     // the customer has it, then negotiates
  const before = customerView(await q('select * from quotation_lines where quotation_id = $1', [id]), 'USD').totals(undefined);
  await qt.quotationAction(cora, id, { action: 'match_target', target: String(Math.round(Number(before.total)) - 100) });
  const x: any = await qt.getQuotation(cora, id);
  assert.equal(x.version_no, 2);
  const loc = x.lines.filter((l: any) => l.section === 'local');
  assert.deepEqual(loc.slice(0, 4).map((l: any) => [l.cost_currency, l.cost_original, l.sell_currency, l.sell_original]),
    [['AED', '1100.00', 'AED', '1100.00'], ['AED', '314.00', 'AED', '314.00'], ['AED', '55.00', 'AED', '55.00'], ['AED', '580.00', 'AED', '580.00']]);
  assert.ok(Number(x.lines[0].sell_rate) < 3055.56, 'the cut is on the freight');
  const v1 = await one(`select snapshot from quotation_versions where quotation_id = $1 and version_no = 1 and reason = 'revised'`, [id]);
  assert.equal(v1.snapshot.lines[1].cost_original, '1100.00', 'the original version keeps its AED figures too');
});

test('a quotation with only AED charges: plain AED everywhere, nothing converted', async () => {
  const l = LOCAL.slice(0, 3).map(([d, a]) => nativeLine({ description: d, charge_unit: 'container', quantity: '1', margin_type: '', margin_value: '', section: 'local' }, 'AED', a, a, 'AED', '1'));
  const a = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', currency: 'AED', valid_until: D(10), lines: l })).id;
  const rows = await q('select cost_rate, sell_rate, sell_currency from quotation_lines where quotation_id = $1 order by sort_order', [a]);
  assert.deepEqual(rows.map((r: any) => [r.cost_rate, r.sell_rate, r.sell_currency]), [['1100.00', '1100.00', null], ['314.00', '314.00', null], ['55.00', '55.00', null]]);
  const v = customerView(await q('select * from quotation_lines where quotation_id = $1', [a]), 'AED').totals(undefined);
  assert.deepEqual([v.by_currency, v.consolidated], [[{ currency: 'AED', amount: '1469.00' }], null]);
});
