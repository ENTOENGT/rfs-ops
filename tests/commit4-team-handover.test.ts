/** 1 Dec: a handed-over enquiry goes to the TEAM (Sea-Import, Sea-Export…), not only one person — and so does Documentation. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile, listJobFiles, getJobFile } from '../src/server/jobfiles';
import { setStage, createOperationalJob } from '../src/server/commercial';
import { doReceived, takeJob } from '../src/server/handlers';
import { updateUser } from '../src/server/team';

let admin: Actor, cm: Actor, sam: Actor, imp1: Actor, imp2: Actor, exp1: Actor, d1: Actor, d2: Actor, dExp: Actor, cust: string;
const told = (u: Actor, id: string) => one('select title from notifications where user_id = $1 and job_file_id = $2 order by created_at desc limit 1', [u.id, id]);
const queue = async (a: Actor) => ((await listJobFiles(a, { view: 'team_queue' })) as any).rows.map((r: any) => r.id);

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cm = await mkUser(admin, 'Carl Commercial', 'commercials_manager');
  const cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  imp1 = await mkUser(admin, 'Ian Import', 'freight_ops', 'sea_import');
  imp2 = await mkUser(admin, 'Isla Import', 'freight_ops', 'sea_import');
  exp1 = await mkUser(admin, 'Ed Export', 'freight_ops', 'sea_export');
  d1 = await mkUser(admin, 'Dan Docs', 'documentation_executive');
  d2 = await mkUser(admin, 'Dee Docs', 'documentation_executive');
  dExp = await mkUser(admin, 'Eve Docs', 'documentation_executive');
  for (const [u, div] of [[d1, 'import_handler'], [d2, 'import_handler'], [dExp, 'export_handler']] as const) await updateUser(admin, u.id, { division: div });
  [d1, d2, dExp] = await Promise.all([d1, d2, dExp].map(async (u) => (await loadActor(u.id))!));   // signed in again: with the division
  cust = (await createMaster(sam, 'customers', { name: 'Gamma Imports' })).id;
});

test('Sea FCL import → the whole Sea-Import team is told and has it in its queue; one of them takes it', async () => {
  const id = (await createJobFile(sam, { customer_id: cust, direction: 'import', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB', delivery_address: 'Dubai',
    port_of_loading: 'Nhava Sheva', port_of_discharge: 'Jebel Ali', cargo_description: 'Rice' })).id;
  await tx((c) => setStage(c, sam, id, 'customer_confirmed'));
  await createOperationalJob(cm, id, { job_no: 'SI-1', skip_prealert_reason: 'test', bl_override_reason: 'test' });
  for (const u of [imp1, imp2]) { assert.match((await told(u, id))?.title ?? '', /handed over to Sea-Import — take it from the team queue/); assert.ok((await queue(u)).includes(id)); }
  assert.equal(await told(exp1, id), null, 'the Sea-Export team is not told');
  assert.ok(!(await queue(exp1)).includes(id));
  await takeJob(imp2, id, 'ops');
  assert.equal((await getJobFile(imp1, id)).ops_handler_name, 'Isla Import');
  await assert.rejects(takeJob(imp1, id, 'ops'), /Isla Import already has it/);
  await assert.rejects(takeJob(exp1, id, 'ops'), (e: any) => ['FORBIDDEN', 'NOT_FOUND', 'TAKEN'].includes(e.code));

  // DO in → the Documentation Import Handler division is told (not the Export Handler); one of them takes it
  await doReceived(imp2, id, {});
  for (const u of [d1, d2]) { assert.match((await told(u, id))?.title ?? '', /Documentation Import Handler: take it from the team queue/); assert.ok((await queue(u)).includes(id)); }
  assert.equal(await told(dExp, id), null);
  assert.ok(!(await queue(dExp)).includes(id), 'another division\'s queue');
  assert.equal((await getJobFile(d1, id)).can.take_docs, true);
  await takeJob(d1, id, 'docs');
  assert.equal((await getJobFile(d2, id)).docs_handler_name, 'Dan Docs');
});
