/** 8 Dec: the enquiry follows its most advanced live quotation — a third quotation made and cancelled while two are with the
 *  customer must not pull the enquiry back to "Quotation draft". */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as qt from '../src/server/quotations';

let admin: Actor, cora: Actor, cust: string, fileId: string;
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
const stage = async () => (await one('select stage from job_files where id = $1', [fileId])).stage;
const quote = async () => (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
  lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2000', margin_type: 'percent', margin_value: '10' }] })).id;
const send = async (id: string) => {
  if ((await one('select status from quotations where id = $1', [id])).status !== 'approved') await qt.quotationAction(admin, id, { action: 'approve' });
  await qt.quotationAction(cora, id, { action: 'send' });
};

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Stage Test LLC', email: 'a@st.ae' })).id;
  fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_discharge: 'Jebel Ali', destination: 'Dubai', cargo_description: 'Shoes 1x40' })).id;
});

test('two quotations with the customer, a third made then cancelled: the enquiry stays "Sent to customer"', async () => {
  const a = await quote(); await send(a);
  const b = await quote(); await send(b);
  assert.equal(await stage(), 'sent_to_customer');
  const c = await quote();
  assert.equal(await stage(), 'sent_to_customer', 'a new draft does not pull it back');
  await qt.quotationAction(cora, c, { action: 'cancel', reason: 'Not needed' });
  assert.equal(await stage(), 'sent_to_customer', 'cancelling it does not either');
  // reworking one sent quotation while the other is still with the customer: still "Sent to customer"
  await qt.quotationAction(cora, a, { action: 'revise', reason: 'New rate' });
  assert.equal(await stage(), 'sent_to_customer');
  // the last one with the customer cancelled: the enquiry follows the one being reworked
  await qt.quotationAction(cora, b, { action: 'cancel', reason: 'Customer chose another option' });
  assert.equal(await stage(), 'quotation_draft');
  await qt.quotationAction(cora, a, { action: 'cancel', reason: 'Customer went quiet' });
  assert.equal(await stage(), 'rates_received', 'no live quotation left: back to the rates');
});

test('the one-time fix moves enquiries that were already pulled back forward again, and notes it', async () => {
  const a = await quote(); await send(a);
  await q(`update job_files set stage = 'quotation_draft' where id = $1`, [fileId]);          // as the old behaviour left it
  await q(readFileSync('db/migrations/061_quote_stage_fix.sql', 'utf8'));
  assert.equal(await stage(), 'sent_to_customer');
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Stage corrected'`, [fileId]));
  await q(readFileSync('db/migrations/061_quote_stage_fix.sql', 'utf8'));                     // safe to run twice
  assert.equal((await one(`select count(*)::int n from job_file_events where job_file_id = $1 and title = 'Stage corrected'`, [fileId])).n, 1);
});
