/** 6 Dec: separate BUYING and SELLING exchange rates, for imports and for exports (cross trade = export). Costs move at the
 *  buying rate, the customer's figures at the selling rate; a blank rate falls back to the general one. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import { calcLocal } from '../src/server/localcharges';
import { saveSettings } from '../src/server/workflow';
import * as qt from '../src/server/quotations';
import { fxFor, fxRate, fxDir } from '../src/lib/currency';
import { nativeLine } from '../src/lib/quoteView';

let admin: Actor, cora: Actor, sam: Actor, cust: string;
before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Furniture LLC', email: 'buy@desert.ae' })).id;
});

test('which rate: import / export (cross trade = export); blank falls back to the general rate', () => {
  const all = { USD: 3.6725, EUR: 4.3, import_buy_USD: 3.70, import_sell_USD: 3.65, export_sell_USD: 3.68 };
  assert.deepEqual([fxDir('import'), fxDir('export'), fxDir('cross_trade'), fxDir('domestic'), fxDir(null)], ['import', 'export', 'export', 'import', 'import']);
  assert.equal(fxFor(all, 'import', 'buy').USD, 3.70);
  assert.equal(fxFor(all, 'import', 'sell').USD, 3.65);
  assert.equal(fxFor(all, 'export', 'buy').USD, 3.6725, 'not set → general');
  assert.equal(fxFor(all, 'cross_trade', 'sell').USD, 3.68);
  assert.equal(fxFor(all, 'export', 'sell').EUR, 4.3);
  assert.equal(fxRate('AED', 'USD', fxFor(all, 'import', 'buy')), 0.27027);
});

test('Settings: the 16 buying/selling rates are saved and checked', async () => {
  await saveSettings(admin, { fx_import_buy_USD: '3.70', fx_import_sell_USD: '3.65', fx_export_buy_USD: '3.66', fx_export_sell_USD: '3.69' });
  const rows = await q(`select key, value from settings where key like 'fx\\_%\\_%\\_USD' order by key`);
  assert.deepEqual(rows.map((r: any) => `${r.key}=${r.value}`), ['fx_export_buy_USD=3.66', 'fx_export_sell_USD=3.69', 'fx_import_buy_USD=3.7', 'fx_import_sell_USD=3.65']);
  await assert.rejects(saveSettings(admin, { fx_import_sell_EUR: '-1' }), /Import selling EUR rate/);
});

test('local charges: cost at the buying rate, selling at the selling rate — per direction', async () => {
  const mk = async (division: string) => (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division, mode: 'sea_fcl', status: 'enquiry', incoterm: division === 'exports' ? 'CFR' : 'FOB',
    origin: 'Ho Chi Minh City', port_of_loading: division === 'exports' ? 'Jebel Ali' : 'VNSGN', destination: 'Jebel Ali', port_of_discharge: 'Jebel Ali', cargo_description: 'Furniture 1x40HC' })).id;
  const imp: any = await calcLocal(cora, { file_id: await mk('imports'), currency: 'USD' });
  assert.deepEqual([imp.fx, imp.fx_sell], ['0.27027', '0.273973'], 'import: 1 / 3.70 buying, 1 / 3.65 selling');
  const l = imp.lines.find((x: any) => Number(x.cost_original) > 0);
  assert.equal(Number(l.cost_rate), Math.round(Number(l.cost_original) * 0.27027 * 100) / 100);
  assert.equal(Number(l.sell_rate), Math.round(Number(l.sell_original) * 0.273973 * 100) / 100);
  const exp: any = await calcLocal(cora, { file_id: await mk('exports'), currency: 'USD' });
  if (exp.card) assert.deepEqual([exp.fx, exp.fx_sell], ['0.273224', '0.271003'], 'export: 1 / 3.66 buying, 1 / 3.69 selling');
});

test('a quotation keeps both rates on the line: margin includes the rate difference; saving again changes nothing', async () => {
  const thc = nativeLine({ description: 'THC', charge_unit: 'container', quantity: '1', margin_type: '', margin_value: '', section: 'local' }, 'AED', '1100', '1100', 'USD', '0.27027', '0.273973');
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', direction: 'import', currency: 'USD', valid_until: '2026-12-30', lines: [thc] })).id;
  const row = async () => one('select cost_fx, cost_rate, sell_fx, sell_rate from quotation_lines where quotation_id = $1', [id]);
  const r0 = await row();
  assert.deepEqual([r0.cost_fx, r0.cost_rate, r0.sell_fx, r0.sell_rate], ['0.270270', '297.30', '0.273973', '301.37']);
  const x: any = await qt.getQuotation(cora, id);
  await qt.updateQuotation(cora, id, { lines: x.lines });
  assert.deepEqual(await row(), r0);
});
