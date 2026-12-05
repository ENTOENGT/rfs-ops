/** 5 Dec (migration 057): "Awaiting Cargo Details" — the missing details are asked by email, the enquiry waits there, what was
 *  asked and when is kept, and it moves on when the details come. Also counted on the pipeline and in the lists. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile, updateJobFile, getJobFile, cargoReceived, listJobFiles } from '../src/server/jobfiles';
import { emailDraft, emailPrepared } from '../src/server/emails';
import { saveContact } from '../src/server/contacts';
import { commercialOverview } from '../src/server/commercial';

let admin: Actor, sam: Actor, cust: string;
before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  const cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(sam, 'customers', { name: 'Eta Trading' })).id;
  await saveContact(admin, cust, { full_name: 'Nina Buyer', email: 'nina@eta.ae', is_primary: true });
});
const tile = async (k: string) => (await commercialOverview(admin, {})).tiles.find((t: any) => t.key === k)?.count;

test('a complete enquiry stays in New Enquiries; nothing to ask', async () => {
  const f = await createJobFile(sam, { customer_id: cust, division: 'exports', mode: 'air', status: 'enquiry', incoterm: 'FOB', port_of_loading: 'DXB', pickup_address: 'Jebel Ali FZ',
    cargo_lines: [{ package_type: 'Cartons', pieces: 5, length: 40, width: 30, height: 30, dim_unit: 'cm', weight_kg: 60 }], cargo_description: 'Dates' });
  const g: any = await getJobFile(sam, f.id);
  assert.equal(g.stage, 'enquiry');
  assert.ok(!g.enquiry_gaps.some((x: any) => x.built_in), 'no built-in detail missing');
});

test('missing details asked by email → "Awaiting Cargo Details"; asked once, then only what is still missing; filled in → back to New Enquiries', async () => {
  const f = await createJobFile(sam, { customer_id: cust, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'CIF', port_of_discharge: 'Jebel Ali' });
  const before = await tile('c_cargo');
  const d: any = await emailDraft(sam, { kind: 'enquiry_missing', id: f.id });
  assert.ok(d.asked.some((x: any) => x.label === 'Commodity') && d.asked.some((x: any) => x.label === 'Cargo weight'));
  await emailPrepared(sam, { kind: 'enquiry_missing', id: f.id, to: ['nina@eta.ae'], subject: d.subject, body: d.body });
  let g: any = await getJobFile(sam, f.id);
  assert.equal(g.stage, 'cargo_awaited');
  assert.equal(g.stage_name, 'Awaiting cargo details');
  assert.ok(g.enquiry_gaps.every((x: any) => x.asked_at), 'each pending detail shows when it was asked');
  assert.equal(await tile('c_cargo'), before + 1, 'counted on the pipeline');
  assert.ok((await listJobFiles(sam, { view: 'c_cargo' })).rows.some((r: any) => r.id === f.id), 'in the "Awaiting Cargo Details" list');
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Missing details asked from the customer' and new_value like '%asked: %Commodity%'`, [f.id]));
  assert.ok(await one(`select 1 from email_messages where job_file_id = $1 and direction = 'out'`, [f.id]), 'the email is kept on the enquiry');

  // part of it comes: the commodity and weight are no longer asked; the enquiry keeps waiting for the rest
  await updateJobFile(sam, f.id, { cargo_description: 'Rice', gross_weight_kg: 18000 });
  g = await getJobFile(sam, f.id);
  assert.equal(g.stage, 'cargo_awaited');
  const d2: any = await emailDraft(sam, { kind: 'enquiry_missing', id: f.id });
  assert.doesNotMatch(d2.body, /description of the goods|total cargo weight/, 'what was given is not asked again');

  // the rest comes: back to New Enquiries, ready for rates
  const det: Record<string, string> = {};
  for (const x of g.enquiry_gaps) det[x.key] = x.label === 'Hazardous (DG) cargo' ? 'no' : x.label === 'Cargo ready date' ? '2026-12-20' : 'x';
  await updateJobFile(sam, f.id, { enquiry_details: det });
  g = await getJobFile(sam, f.id);
  assert.deepEqual([g.stage, g.enquiry_gaps.length], ['enquiry', 0]);
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Stage: Enquiry' and remarks = 'All missing details received'`, [f.id]));
  assert.equal(g.cargo_asked.length >= 2, true, 'the history of what was asked stays');
});

test('the user can move on without every detail ("Details received — move on")', async () => {
  const f = await createJobFile(sam, { customer_id: cust, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'CIF', port_of_discharge: 'Jebel Ali' });
  const d: any = await emailDraft(sam, { kind: 'enquiry_missing', id: f.id });
  await emailPrepared(sam, { kind: 'enquiry_missing', id: f.id, to: ['nina@eta.ae'], subject: d.subject, body: d.body });
  await cargoReceived(sam, f.id, { note: 'Customer confirmed by phone' });
  assert.equal((await getJobFile(sam, f.id)).stage, 'enquiry');
  await assert.rejects(cargoReceived(sam, f.id, {}), /not waiting/);
});
