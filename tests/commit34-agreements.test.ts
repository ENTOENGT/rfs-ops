/** 12 Dec — trade agreements (CEPA): load a tariff schedule, today's rate by date, shown in the HS check. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { resetDb, mkUser } from './helpers';
import { one } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { importAgreement, listAgreements, rateToday, yearOn } from '../src/server/agreements';
import { checkHs } from '../src/server/hscodes';

let admin: Actor, sam: Actor, file: string;
const india = { name: 'UAE–India CEPA', partner_country: 'IN', direction: 'into_uae', in_force: '2022-05-01', year1_from: '2023-05-01' };

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  sam = await mkUser(admin, 'Sam Sales', 'sales');
  // the same layout as the Ministry's file: a numbers row, the headings, codes as numbers (leading 0 lost), a categories sheet
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('UAE new tariff');
  ws.addRow([null, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  ws.addRow([null, 'Product\n(HS2022)', 'Description\n(HS2022)', 'UAE Tariff (%)', 'Offer', ...Array.from({ length: 10 }, (_, i) => `Year ${i + 1}`)]);
  ws.addRow([null, 2071100, '- - Not cut in pieces', 5, 'C', 4, 3, 2, 1, 0, 0, 0, 0, 0, 0]);
  ws.addRow([null, 31031100, '-- Superphosphates', 5, 'E', 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5, 0]);
  ws.addRow([null, 42021210, '- - - Trunks', 5, 'A', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  ws.addRow([null, 1031000, '- Pure-bred breeding animals', 'Prohibited', 'G', ...Array(10).fill('PROHIBITED')]);
  ws.addRow([null, 12345, 'not a code', 5, 'A', 0]);
  const ab = wb.addWorksheet('Abbrevations');
  ab.addRow([null, null, 'Category', 'Category Details']);
  ab.addRow([null, null, 'C', "Duty Exempted from 1st May'2027."]);
  file = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
});

test('the year: Year 1 from the date given, a new year each anniversary; the next change', () => {
  assert.equal(yearOn('2023-05-01', '2026-12-12', 10), 4);
  assert.equal(yearOn('2023-05-01', '2027-04-30', 10), 4);
  assert.equal(yearOn('2023-05-01', '2027-05-01', 10), 5);
  assert.equal(yearOn('2023-05-01', '2022-06-01', 10), 1, 'before Year 1: the Year 1 rate');
  assert.equal(yearOn('2023-05-01', '2040-01-01', 10), 10, 'after the last year: the last');
  assert.deepEqual(rateToday({ year1_from: '2023-05-01' }, { base: '5', years: ['4', '3', '2', '1', '0'] }, '2026-12-12'), { rate: '1', year: 4, next: '0% from 1 May 2027' });
});

test('check, then load; only the Super Admin / Commercials Manager; a newer file replaces', async () => {
  await assert.rejects(importAgreement(sam, { file, agreement: india, preview: true }), /Only the Super Admin/);
  await assert.rejects(importAgreement(admin, { file, agreement: { ...india, year1_from: '' }, preview: true }), /Year 1 rates apply from/);
  const p: any = await importAgreement(admin, { file, name: 'cepa.xlsx', agreement: india, preview: true });
  assert.equal(p.codes, 4);
  assert.equal(p.fixed, 2, 'two codes got their leading 0 back');
  assert.deepEqual(p.by_category, { C: 1, E: 1, A: 1, G: 1 });
  assert.match(p.problems[0], /"12345" is not an 8-digit HS code/);
  assert.equal(p.categories.C, "Duty Exempted from 1st May'2027.", 'the meaning from the file');
  assert.equal((await listAgreements()).length, 0, 'nothing saved by the check');
  await importAgreement(admin, { file, name: 'cepa.xlsx', agreement: india });
  await importAgreement(admin, { file, name: 'cepa-v2.xlsx', agreement: india });
  const l = await listAgreements();
  assert.deepEqual(l.map((x: any) => [x.name, x.codes, x.file_name]), [['UAE–India CEPA', 4, 'cepa-v2.xlsx']], 'no duplicates');
});

test('the HS check shows the agreement rate today, with the next change', async () => {
  const r = (await checkHs('0207.11.00, 31031100, 4202, 01031000')).results;
  const a = (i: number) => r[i].agreements[0];
  const today = new Date().toISOString().slice(0, 10);
  const y = yearOn('2023-05-01', today, 10);
  assert.equal(a(0).agreement, 'UAE–India CEPA');
  assert.equal(a(0).rate, ['4', '3', '2', '1', '0'][Math.min(y, 5) - 1]);
  assert.equal(a(0).base, '5');
  assert.equal(a(1).category, 'E');
  assert.equal(a(2).codes, 1, '4202: the heading — codes under it');
  assert.equal(a(3).rate, 'Prohibited');
});
