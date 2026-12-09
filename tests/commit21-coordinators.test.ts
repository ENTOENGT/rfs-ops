/** 9 Dec — one Salesman can have several Coordinators (main + others). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createUser, updateUser, userAssignments, listUsers } from '../src/server/team';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import { lookups, createCustomer } from '../src/server/admin';

let admin: Actor, mgr: Actor, cora: Actor, colin: Actor, carl: Actor, sam: Actor, sue: Actor;
const enq = { direction: 'import', mode: 'sea_fcl', status: 'enquiry', incoterm: 'EXW', pickup_address: 'Seller warehouse', delivery_address: 'Customer warehouse, Dubai' };
async function rejects(p: Promise<unknown>, msg: RegExp) {
  await assert.rejects(p, (e: any) => { assert.match(e.message, msg); return true; });
}

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  mgr = await mkUser(admin, 'Manny Manager', 'commercials_manager');
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  colin = await mkUser(admin, 'Colin Coord', 'coordinator');
  carl = await mkUser(admin, 'Carl Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id, coordinator_ids: [colin.id] });
  sue = await mkUser(admin, 'Sue Sales', 'sales', undefined, { coordinator_id: carl.id });
});

test('Salesman with a main and other Coordinators: saved, listed, history kept', async () => {
  const u = (await listUsers(mgr)).users.find((x: any) => x.id === sam.id);
  assert.equal(u.coordinator_name, 'Cora Coord');
  assert.equal(u.other_coordinators, 'Colin Coord');
  assert.equal((await listUsers(mgr)).users.find((x: any) => x.id === colin.id).salesmen_count, 1);
  // add Carl as well, then remove Colin
  await updateUser(mgr, sam.id, { coordinator_ids: [colin.id, carl.id] });
  await updateUser(mgr, sam.id, { coordinator_ids: [carl.id] });
  const v = (await listUsers(mgr)).users.find((x: any) => x.id === sam.id);
  assert.equal(v.other_coordinators, 'Carl Coord');
  assert.equal((await listUsers(mgr)).users.find((x: any) => x.id === carl.id).salesmen_count, 2, 'Carl: Sue (main) + Sam (other)');
  const h = (await userAssignments(mgr, sam.id)).filter((x: any) => x.field === 'coordinators');
  assert.ok(h.some((x: any) => x.new_label === 'Carl Coord, Colin Coord') && h.some((x: any) => x.old_label === 'Carl Coord, Colin Coord'));
  // the main Coordinator is still Cora and needs no reason when only the others change
  assert.equal((await one('select coordinator_id from users where id = $1', [sam.id])).coordinator_id, cora.id);
  // wrong people are refused
  await rejects(updateUser(mgr, sam.id, { coordinator_ids: [sue.id] }), /Coordinator role/);
  await rejects(createUser(mgr, { full_name: 'No Main', email: 'nomain@x.ae', role_id: sam.role_id, division: 'imports', coordinator_ids: [cora.id] }), /main Coordinator first/);
  // lookups carry every Coordinator of the Salesman
  const lk: any = await lookups(sam);
  assert.deepEqual([...lk.me_coordinator_ids].sort(), [cora.id, carl.id].sort());
});

test('Enquiries: each of the Salesman\'s Coordinators handles their own; the Salesman can choose', async () => {
  const cust = (await createCustomer(sam, { name: 'Multi Coord Trading' })).id;
  // Sam opens it: the main Coordinator by default
  const a = await createJobFile(sam, { ...enq, customer_id: cust });
  assert.equal((await getJobFile(sam, a.id)).coordinator_name, 'Cora Coord');
  // Sam picks Carl (one of his own Coordinators)
  const b = await createJobFile(sam, { ...enq, customer_id: cust, coordinator_id: carl.id });
  assert.equal((await getJobFile(sam, b.id)).coordinator_name, 'Carl Coord');
  // Sam cannot pick a Coordinator who is not his
  const c = await createJobFile(sam, { ...enq, customer_id: cust, coordinator_id: colin.id });
  assert.equal((await getJobFile(sam, c.id)).coordinator_name, 'Cora Coord', 'not his — falls back to the main one');
  // Carl opens one for Sam: it stays with Carl
  const d = await createJobFile(carl, { ...enq, customer_id: cust, salesman_id: sam.id });
  assert.equal((await getJobFile(carl, d.id)).coordinator_name, 'Carl Coord');
  // Carl sees Sam's customer; Colin (removed) does not
  const names = async (a: Actor) => ((await lookups(a)) as any).customers.map((x: any) => x.name);
  assert.ok((await names(carl)).includes('Multi Coord Trading'));
  assert.ok(!(await names(colin)).includes('Multi Coord Trading'));
});
