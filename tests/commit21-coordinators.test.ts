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
  // 10 Dec: the customer is Cora's — Carl does not see it until Sam lets him see all his customers
  const names = async (a: Actor) => ((await lookups(a)) as any).customers.map((x: any) => x.name);
  assert.ok(!(await names(carl)).includes('Multi Coord Trading'), 'not given to Carl');
  await assert.rejects(createJobFile(carl, { ...enq, customer_id: cust, salesman_id: sam.id }), /another Salesman/);
  const { splitCustomers, customerSplit } = await import('../src/server/commercial');
  await assert.rejects(splitCustomers(carl, { what: 'sees_all', salesman_id: sam.id, coordinator_id: carl.id, sees_all: true }), /Only the Salesman/);
  await splitCustomers(sam, { what: 'sees_all', salesman_id: sam.id, coordinator_id: carl.id, sees_all: true });
  // Carl opens one for Sam: it stays with Carl
  const d = await createJobFile(carl, { ...enq, customer_id: cust, salesman_id: sam.id });
  assert.equal((await getJobFile(carl, d.id)).coordinator_name, 'Carl Coord');
  assert.ok((await names(carl)).includes('Multi Coord Trading'));
  assert.ok(!(await names(colin)).includes('Multi Coord Trading'));
  assert.ok((await customerSplit(carl, sam.id)).customers.some((x: any) => x.name === 'Multi Coord Trading'), 'allowed: sees all on Split customers too');
  await splitCustomers(sam, { what: 'sees_all', salesman_id: sam.id, coordinator_id: carl.id, sees_all: false });
  assert.ok(!(await names(carl)).includes('Multi Coord Trading'), 'only his own again');
  assert.ok(!(await customerSplit(carl, sam.id)).customers.some((x: any) => x.name === 'Multi Coord Trading'));
});

test('10 Dec: each customer has its own Coordinator; while they are away another covers until a date', async () => {
  const { setCustomerCoordinator, customerOwners } = await import('../src/server/commercial');
  const { q: qq } = await import('../src/server/db');
  // Sam now has Cora (main) and Carl; Colin is not his
  const c1 = (await createCustomer(sam, { name: 'Alpha Foods' })).id;
  const c2 = (await createCustomer(sam, { name: 'Beta Foods' })).id;
  const c3 = (await createCustomer(sam, { name: 'Gamma Foods' })).id;
  await setCustomerCoordinator(sam, c1, { salesman_id: sam.id, coordinator_id: carl.id });
  await setCustomerCoordinator(sam, c2, { salesman_id: sam.id, coordinator_id: carl.id });
  await setCustomerCoordinator(sam, c3, { salesman_id: sam.id, coordinator_id: cora.id });
  const who = async (cust: string) => (await getJobFile(sam, (await createJobFile(sam, { ...enq, customer_id: cust })).id)).coordinator_name;
  assert.equal(await who(c1), 'Carl Coord', 'Alpha goes to Carl');
  assert.equal(await who(c3), 'Cora Coord', 'Gamma goes to Cora');
  // not his Coordinator; another Salesman; a past date — refused
  await assert.rejects(setCustomerCoordinator(sam, c1, { salesman_id: sam.id, coordinator_id: colin.id }), /one of Sam Sales's Coordinators/);
  await assert.rejects(setCustomerCoordinator(sue, c1, { salesman_id: sam.id, coordinator_id: cora.id }), /Only the Salesman/);
  await assert.rejects(setCustomerCoordinator(sam, c1, { salesman_id: sam.id, coordinator_id: carl.id, cover_coordinator_id: colin.id, cover_until: '2020-01-01' }), /until which date/);
  // Carl is on vacation: Colin (not even Sam's Coordinator) covers Alpha — and, ticked, Beta too — until a date
  const until = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const d: any = await setCustomerCoordinator(sam, c1, { salesman_id: sam.id, coordinator_id: carl.id, cover_coordinator_id: colin.id, cover_until: until, also_others: true });
  assert.ok(d.owners[0].cover_on && d.owners[0].cover_name === 'Colin Coord');
  assert.equal(await who(c1), 'Colin Coord');
  assert.equal(await who(c2), 'Colin Coord', 'the same cover for all of Carl\'s customers');
  assert.equal(await who(c3), 'Cora Coord', 'Cora\'s customers are not touched');
  assert.ok((((await lookups(colin)) as any).customers.map((x: any) => x.name)).includes('Alpha Foods'), 'the cover sees the customer');
  // the cover ends by itself after the date
  await qq(`update customer_salesmen set cover_until = current_date - 1 where customer_id = $1`, [c1]);
  assert.equal(await who(c1), 'Carl Coord');
  assert.ok(!(await customerOwners(sam, c1)).owners[0].cover_on);
  // or ended by hand
  await setCustomerCoordinator(sam, c2, { salesman_id: sam.id, coordinator_id: carl.id, cover_coordinator_id: null });
  assert.equal(await who(c2), 'Carl Coord');
  // the Commercials Manager changing the owners keeps each Coordinator
  const { setCustomerOwners } = await import('../src/server/commercial');
  await setCustomerOwners(mgr, c3, { owners: [{ user_id: sam.id, is_main: true }] });
  assert.equal(await who(c3), 'Cora Coord');
  const h = await qq(`select action from audit_log where entity_id = $1 and action like '%Coordinator%'`, [c1]);
  assert.ok(h.some((x: any) => x.action === 'Customer Coordinator changed') && h.some((x: any) => x.action === 'Coordinator cover set'));
});

test('10 Dec: Split customers — every customer belongs to one Coordinator; tick many and give them; a removed Coordinator\'s customers move', async () => {
  const { customerSplit, splitCustomers } = await import('../src/server/commercial');
  const s = await mkUser(admin, 'Sid Split', 'sales', undefined, { coordinator_id: cora.id, coordinator_ids: [carl.id] });
  const ids: string[] = [];
  for (const n of ['S1 Foods', 'S2 Foods', 'S3 Foods', 'S4 Foods']) ids.push((await createCustomer(s, { name: n })).id);
  let d: any = await customerSplit(s);
  assert.equal(d.salesman_id, s.id);
  assert.ok(d.can_edit);
  assert.deepEqual(d.customers.map((c: any) => c.coordinator_name), ['Cora Coord', 'Cora Coord', 'Cora Coord', 'Cora Coord'], 'new customers start with his first Coordinator');
  d = await splitCustomers(s, { salesman_id: s.id, coordinator_id: carl.id, customer_ids: [ids[2], ids[3]] });
  assert.deepEqual(d.customers.map((c: any) => c.coordinator_name), ['Cora Coord', 'Cora Coord', 'Carl Coord', 'Carl Coord']);
  assert.deepEqual(d.coordinators.map((k: any) => [k.name, k.customers]), [['Carl Coord', 2], ['Cora Coord', 2]]);
  const who = async (cust: string) => (await getJobFile(s, (await createJobFile(s, { ...enq, customer_id: cust })).id)).coordinator_name;
  assert.equal(await who(ids[3]), 'Carl Coord');
  assert.equal(await who(ids[0]), 'Cora Coord');
  // only his own Coordinators; only the Salesman or the Commercials Manager; a Coordinator only looks
  await assert.rejects(splitCustomers(s, { salesman_id: s.id, coordinator_id: colin.id, customer_ids: [ids[0]] }), /one of the Salesman's Coordinators/);
  await assert.rejects(splitCustomers(sam, { salesman_id: s.id, coordinator_id: carl.id, customer_ids: [ids[0]] }), /Only the Salesman/);
  const asCarl: any = await customerSplit(carl, s.id);
  assert.equal(asCarl.salesman_id, s.id); assert.equal(asCarl.can_edit, false);
  assert.ok((await customerSplit(mgr, s.id)).can_edit);
  // a new customer's first enquiry: it belongs to the Coordinator Sid picks for it
  const n5 = (await createCustomer(s, { name: 'S5 Foods' })).id;
  await createJobFile(s, { ...enq, customer_id: n5, coordinator_id: carl.id });
  assert.equal((await customerSplit(s)).customers.find((c: any) => c.id === n5).coordinator_name, 'Carl Coord');
  // Carl is removed from Sid: his customers go to Cora, none is left without a Coordinator
  await updateUser(mgr, s.id, { coordinator_ids: [] });
  assert.ok((await customerSplit(s)).customers.every((c: any) => c.coordinator_name === 'Cora Coord'));
});

test('10 Dec: the Commercials Manager opens any Coordinator\'s performance, picked by role and name', async () => {
  const { performance } = await import('../src/server/performance');
  const p = { from: '2020-01-01', to: '2099-12-31' };
  const d: any = await performance(mgr, { ...p, user_id: carl.id });
  assert.equal(d.person.name, 'Carl Coord');
  assert.ok(d.cards.some((c: any) => c.key === 'customers'), 'a Coordinator\'s customers given');
  assert.ok(d.people.some((x: any) => x.id === cora.id && x.role_name), 'the picker lists Coordinators with their role');
  await assert.rejects(performance(carl, { ...p, user_id: cora.id }), /your own performance/);
});
