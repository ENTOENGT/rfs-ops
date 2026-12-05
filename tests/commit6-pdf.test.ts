/** 5 Dec: the quotation PDF — "Page X of Y" and the digital-document line on every page, for one page and many; long names and
 *  cargo stay inside their columns; the Excel copy carries the same line. */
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
import * as qt from '../src/server/quotations';
import { quotationPdf, DIGITAL_NOTE } from '../src/server/quotepdf';

let hasPdfText = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { hasPdfText = false; }
const save = (b: Uint8Array) => { const f = join(mkdtempSync(join(tmpdir(), 'qp-')), 'q.pdf'); writeFileSync(f, b); return f; };
const pages = (f: string) => Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [f]).toString())![1]);
const pageText = (f: string, n: number) => execFileSync('pdftotext', ['-layout', '-f', String(n), '-l', String(n), f, '-']).toString();

let admin: Actor, cora: Actor, cust: string;
before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  cust = (await createMaster(admin, 'customers', { name: 'Al Habibi General Trading & Contracting Furniture Industries LLC (Branch of Abu Dhabi)', email: 'x@y.ae',
    address: 'Warehouse 14, Street 22, Jebel Ali Free Zone South, PO Box 123456, Dubai, United Arab Emirates' })).id;
});
const make = async (n: number) => {
  const lines = Array.from({ length: n }, (_, i) => ({ description: `Charge ${i + 1} — terminal handling, port dues and documentation at Jebel Ali (as per receipt)`, charge_unit: 'container',
    quantity: '1', cost_rate: '50', sell_rate: '0', section: 'local', sell_currency: 'AED', sell_original: '100', sell_fx: '0.2723' }));
  lines.unshift({ description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '1000', sell_rate: '1500' } as any);
  const x = await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', currency: 'USD', valid_until: new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10),
    cargo_description: 'Wooden furniture, flat-packed — 1,240 cartons on 48 pallets, fragile, keep dry, no stacking above 2 metres', lines });
  if ((await one('select status from quotations where id = $1', [x.id])).status !== 'approved') await q(`update quotations set status = 'approved', approved_at = now() where id = $1`, [x.id]);
  return x.id;
};

test('one page: "Page 1 of 1" and the digital-document line; no REVISED label', { skip: !hasPdfText && 'pdftotext not installed' }, async () => {
  const id = await make(3);
  const f = save((await quotationPdf(cora, id)).bytes);
  assert.equal(pages(f), 1);
  const t = pageText(f, 1);
  assert.match(t, /Page 1 of 1/);
  assert.ok(t.includes(DIGITAL_NOTE));
  assert.doesNotMatch(t, /REVISED/);
  assert.match(t, /Al Habibi General Trading & Contracting\s+Furniture/, 'the long name wraps inside its column');
});

test('many pages: every page numbered "Page X of Y" with the line, and the table says "(continued)"', { skip: !hasPdfText && 'pdftotext not installed' }, async () => {
  const id = await make(59);
  const f = save((await quotationPdf(cora, id)).bytes);
  const n = pages(f);
  assert.ok(n >= 3, `${n} pages`);
  for (let i = 1; i <= n; i++) {
    const t = pageText(f, i);
    assert.match(t, new RegExp(`Page ${i} of ${n}`), `page ${i}`);
    assert.ok(t.includes(DIGITAL_NOTE), `the line on page ${i}`);
  }
  assert.match(pageText(f, 2), /Charges \(continued\)/);
  assert.match(pageText(f, n), /Thanks and Regards/);
});

test('the Excel copy ends with the same line', async () => {
  const id = await make(2);
  const r: any = await qt.customerExcel(cora, id);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body);
  const vals: string[] = []; wb.worksheets[0].eachRow((row) => vals.push(String(row.getCell(1).value ?? '')));
  assert.equal(vals.at(-1), DIGITAL_NOTE);
});
