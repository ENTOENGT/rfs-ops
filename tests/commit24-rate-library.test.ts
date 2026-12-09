/** 9 Dec — the agent rate library: every agent rate kept by port; only users given "rates.library" (plus the Super Admin) see it. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import { rateLibrary } from '../src/server/ratelibrary';

let admin: Actor, cora: Actor, lena: Actor, a1: any, a2: any;

before(async () => {
  await resetDb();
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  lena = await mkUser(admin, 'Lena Library', 'coordinator');
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  const cust = (await createMaster(sam, 'customers', { name: 'Port Trading', email: 'ops@porttrading.ae' })).id;
  const ag1 = (await createMaster(admin, 'vendors', { name: 'Shanghai Agents', vendor_type: 'overseas_agent', email: 'rates@sha.cn' })).id;
  const ag2 = (await createMaster(admin, 'vendors', { name: 'Ningbo Partners', vendor_type: 'overseas_agent', email: 'rates@ngb.cn' })).id;
  const fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    pickup_address: 'Shanghai port', delivery_address: 'Al Quoz, Dubai', port_of_loading: 'Shanghai', port_of_discharge: 'Jebel Ali' })).id;
  a1 = await vr.createVendorRequest(admin, { vendor_id: ag1, service: 'rate', job_file_id: fileId, description: '1x40 Shanghai → Jebel Ali' });
  a2 = await vr.createVendorRequest(admin, { vendor_id: ag2, service: 'rate', job_file_id: fileId, description: '1x40 Shanghai → Jebel Ali' });
  await vr.vendorRequestAction(admin, a1.id, { status: 'quoted', quoted_cost: '1800', currency: 'USD', carrier: 'MSC' });
  await vr.vendorRequestAction(admin, a2.id, { status: 'quoted', quoted_cost: '1650', currency: 'USD', carrier: 'COSCO' });
  await vr.vendorRequestAction(admin, a1.id, { what: 'revise_rate', quoted_cost: '1700', note: 'Better rate this week' });
});

test('only the users given the agent rate library see it (and the Super Admin)', async () => {
  await assert.rejects(rateLibrary(cora, {}), (e: any) => e.status === 403 || e.code === 'FORBIDDEN');
  await assert.rejects(rateLibrary(lena, {}), (e: any) => e.status === 403 || e.code === 'FORBIDDEN');
  await q(`insert into user_permission_overrides (user_id, permission_code, granted) values ($1, 'rates.library', true)`, [lena.id]);
  lena = (await loadActor(lena.id))!;
  assert.ok((await rateLibrary(lena, {})).rows.length);
  assert.ok((await rateLibrary(admin, {})).rows.length);
  await assert.rejects(rateLibrary(cora, {}), (e: any) => e.status === 403 || e.code === 'FORBIDDEN', 'others still cannot');
});

test('every agent rate kept by port, cheapest first; earlier revised rates kept too', async () => {
  const d: any = await rateLibrary(lena, {});
  assert.deepEqual(d.rows.map((r: any) => [r.pol, r.pod, r.vendor_name, r.quoted_cost, r.earlier]),
    [['SHANGHAI', 'JEBEL ALI', 'Ningbo Partners', '1650.00', false], ['SHANGHAI', 'JEBEL ALI', 'Shanghai Agents', '1700.00', false]]);
  assert.deepEqual(d.ports.map((g: any) => [g.pol, g.pod, g.rates, g.agents, g.cheapest.USD]), [['SHANGHAI', 'JEBEL ALI', 2, 2, 1650]]);
  const h: any = await rateLibrary(lena, { show: 'history' });
  assert.ok(h.rows.some((r: any) => r.earlier && Number(r.quoted_cost) === 1800 && r.vendor_name === 'Shanghai Agents'), 'the first rate of USD 1,800 is kept');
  assert.equal((await rateLibrary(lena, { pod: 'jebel' })).rows.length, 2);
  assert.equal((await rateLibrary(lena, { pod: 'Mundra' })).rows.length, 0);
  assert.equal((await rateLibrary(lena, { q: 'cosco' })).rows.length, 1);
});
