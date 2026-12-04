/** 1 Dec (commit 4, part 4, migration 052): Land teams, Documentation divisions, the agreed transport cost to the transporter,
 *  extra costs kept apart from the agreed cost, and the cost / selling sheet through Accounts. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as qt from '../src/server/quotations';
import { routeFor, docsDivisionOf } from '../src/server/handlers';
import { agreedTransportCost } from '../src/server/handover';
import { emailDraft } from '../src/server/emails';
import { costAction, costSheet, lineDepartment } from '../src/server/costsheet';

let admin: Actor, cora: Actor, acc: Actor, opsMgr: Actor, fileId: string, quoteId: string, trucker: string;

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  acc = await mkUser(admin, 'Anna Accounts', 'finance');
  opsMgr = await mkUser(admin, 'Omar Ops', 'operations_manager');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  await q(`update settings set value = '100'::jsonb where key = 'quote_salesman_margin_pct'`);   // keep the Salesman step simple here: Sam approves
  const cust = (await createMaster(sam, 'customers', { name: 'Entoen Trading' })).id;
  const line = (await createMaster(admin, 'vendors', { name: 'MSC Agency', vendor_type: 'shipping_line' })).id;
  trucker = (await createMaster(admin, 'vendors', { name: 'Desert Trucks', vendor_type: 'transporter', email: 'book@desert.ae' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_loading: 'Nhava Sheva', port_of_discharge: 'Jebel Ali', delivery_address: 'Al Quoz, Dubai', cargo_description: 'Rice' })).id;
  const rate = await vr.createVendorRequest(admin, { vendor_id: line, service: 'rate', job_file_id: fileId, description: '1x40' });
  await vr.vendorRequestAction(admin, rate.id, { status: 'quoted', quoted_cost: '1000', currency: 'USD' });
  quoteId = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'AED', lines: [
    { description: 'Ocean freight', charge_unit: 'container', quantity: '1', cost_rate: '3672.50', sell_rate: '4300', vendor_request_id: rate.id },
    { description: 'Delivery to Al Quoz', charge_unit: 'trip', quantity: '1', cost_rate: '450', sell_rate: '650' }] })).id;
  await qt.quotationAction(cora, quoteId, { action: 'submit' });
  await qt.quotationAction(sam, quoteId, { action: 'salesman_approve' });
  await qt.quotationAction(admin, quoteId, { action: 'approve' });   // 4 Dec: above the approval cap (forced in this test) a manager approves too
  await qt.quotationAction(cora, quoteId, { action: 'send' });
  await q(`update quotations set status = 'accepted' where id = $1`, [quoteId]);
  await q(`update job_files set stage = 'handed_over', coordinator_id = $2 where id = $1`, [fileId, cora.id]);
});

test('point 19 / 20: road shipments go to the Land teams; Documentation division by direction and mode', async () => {
  assert.equal((await routeFor(await import('../src/server/db').then((m) => m.pool()), 'import', 'road'))?.code, 'land_import');
  assert.equal((await routeFor(await import('../src/server/db').then((m) => m.pool()), 'export', 'road'))?.code, 'land_export');
  assert.deepEqual([docsDivisionOf({ mode: 'road', direction: 'import' }), docsDivisionOf({ mode: 'sea_fcl', direction: 'export' }), docsDivisionOf({ mode: 'air', direction: 'import' })],
    ['land_handler', 'export_handler', 'import_handler']);
});

test('point 21: the transporter gets the agreed transport COST from the quotation — never our selling', async () => {
  assert.deepEqual(await agreedTransportCost(fileId), { amount: 450, currency: 'AED', lines: ['Delivery to Al Quoz'] });
  const t = await vr.createVendorRequest(cora, { vendor_id: trucker, service: 'trucking', job_file_id: fileId, description: 'Deliver 1x40 Jebel Ali → Al Quoz' });
  const d: any = await emailDraft(cora, { kind: 'vendor_request', id: t.id });
  assert.match(d.body, /Agreed rate: AED 450\.00 \(Delivery to Al Quoz\), as agreed\./);
  assert.doesNotMatch(d.body, /650/);
});

test('points 22 / 23: agreed, extra and billable kept apart; Submit to Accounts checks first; Accounts approve and lock', async () => {
  assert.deepEqual([lineDepartment({ description: 'Ocean freight', vendor_type: 'shipping_line' }), lineDepartment({ description: 'Delivery to Al Quoz' }), lineDepartment({ description: 'Customs clearance' })],
    ['vendor', 'transport', 'documentation']);
  let s: any = (await costSheet(cora, fileId)).now;
  assert.deepEqual([s.original.total, s.selling.confirmed, s.totals.actual_cost, s.totals.gross_profit], [4122.5, 4950, 4122.5, 827.5]);
  assert.ok(s.problems.includes('No vendor invoice on the shipment yet'));
  await assert.rejects(costAction(cora, fileId, { action: 'submit' }), /No vendor invoice/);

  // an extra cost: reason required; pending is not counted; approved is extra, not "agreed"
  await assert.rejects(costAction(cora, fileId, { action: 'add', department: 'operations', description: 'Port waiting', amount: 300, currency: 'AED' }), /Say why/);
  await costAction(cora, fileId, { action: 'add', department: 'operations', description: 'Port waiting', amount: 300, currency: 'AED', reason: 'Truck waited 6 h at the gate', recoverable: true, sell_amount: 400 });
  s = (await costSheet(cora, fileId)).now;
  const x = s.additional.lines[0];
  assert.deepEqual([s.additional.pending_total, s.totals.actual_cost], [300, 4122.5], 'waiting for approval: not counted');
  await assert.rejects(costAction(cora, fileId, { action: 'approve', id: x.id }), /Only a manager or Accounts/);
  await costAction(acc, fileId, { action: 'approve', id: x.id });   // Accounts (or an Operations / Documentation manager who sees the job)
  s = (await costSheet(cora, fileId)).now;
  assert.deepEqual([s.original.total, s.additional.approved_total, s.billable.total, s.totals.actual_cost], [4122.5, 300, 0, 4422.5], 'the agreed cost never changes');
  await costAction(cora, fileId, { action: 'customer', id: x.id, answer: 'approved', note: 'Customer email 3 Dec' });
  await q(`insert into jf_documents (job_file_id, doc_type, file_name, storage_path, mime_type, size_bytes, version) values ($1, 'vendor_invoice', 'Inv.pdf', 'x/inv', 'application/pdf', 1, 1)`, [fileId]);
  s = (await costSheet(cora, fileId)).now;
  assert.deepEqual(s.problems, ['No supporting document: Port waiting']);
  const doc = (await one(`insert into jf_documents (job_file_id, doc_type, file_name, storage_path, mime_type, size_bytes, version) values ($1, 'other', 'Gate receipt.pdf', 'x/gr', 'application/pdf', 1, 1) returning id`, [fileId])).id;
  await q('update shipment_charges set document_id = $2 where id = $1', [x.id, doc]);
  s = (await costSheet(cora, fileId)).now;
  assert.deepEqual([s.problems, s.selling.final, s.totals.gross_profit], [[], 5350, 927.5]);

  await costAction(cora, fileId, { action: 'submit' });
  let c: any = await costSheet(acc, fileId);
  assert.deepEqual([c.sheets[0].version, c.sheets[0].status, c.locked], [1, 'submitted', 'submitted']);
  assert.ok(await one(`select 1 from notifications where user_id = $1 and title like '%cost sheet v1 to review'`, [acc.id]), 'Accounts are told');
  await assert.rejects(costAction(cora, fileId, { action: 'add', department: 'transport', description: 'x', amount: 1, reason: 'y' }), /with Accounts/);
  await assert.rejects(costAction(cora, fileId, { action: 'accounts_approve' }), /Only Accounts/);
  await costAction(acc, fileId, { action: 'accounts_approve', vat_pct: 0 });
  c = await costSheet(cora, fileId);
  assert.deepEqual([c.sheets[0].status, Number(c.sheets[0].vat_pct), c.locked], ['approved', 0, 'approved']);
  assert.equal(c.sheets[0].snapshot.totals.gross_profit, 927.5, 'kept as it was sent');
  await assert.rejects(costAction(cora, fileId, { action: 'add', department: 'transport', description: 'x', amount: 1, reason: 'y' }), /reopen/);
  await costAction(acc, fileId, { action: 'accounts_reopen', note: 'Late port invoice' });
  assert.equal((await costSheet(cora, fileId)).locked, null, 'reopened: a revision can be made and sent as v2');
});
