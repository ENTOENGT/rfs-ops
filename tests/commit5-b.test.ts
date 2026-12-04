/** 4 Dec (commit 5 part B): HS code from a product description; earlier vendor rates for a similar shipment. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import { setAiNetwork } from '../src/server/ai';
import { suggestHs } from '../src/server/hscodes';
import { similarRates, reuseRate, compareShipments } from '../src/server/ratehistory';

let admin: Actor, cora: Actor, sam: Actor, cust: string, agent: string;
let ai: any = null;
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(sam, 'customers', { name: 'Gamma Imports' })).id;
  agent = (await createMaster(admin, 'vendors', { name: 'ABC Agent', vendor_type: 'overseas_agent', email: 'rates@abc.example' })).id;
  setAiNetwork((async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'hs_matches', input: ai ?? { matches: [] } }] }), { status: 200 })) as typeof fetch);
});

test('point 6: HS code from the product description — several matches, how sure, nothing chosen by itself', async () => {
  await q(`insert into hs_tariff (code, description, duty_pct, status) values ('38245000', 'Non-refractory mortars and concretes', 5, 'Active'),
    ('38244000', 'Prepared additives for cements, mortars or concretes', 5, 'Active'), ('32141000', 'Glaziers putty, grafting putty, resin cements', 5, 'Active'), ('64041100', 'Sports footwear', 5, 'Active')`);
  ai = { matches: [{ code: '32141000', confidence: 'medium', why: 'Epoxy grout is a resin-based filler' }, { code: '38245000', confidence: 'low', why: 'If cement-based' }, { code: '99999999', confidence: 'high' }],
    unclear: 'Is it epoxy (resin) or cement based?' };
  const r: any = await suggestHs('epoxy grout resin cements');
  assert.deepEqual(r.results.map((x: any) => [x.code, x.confidence]), [['32141000', 'medium'], ['38245000', 'low']], 'a code not in our list is dropped');
  assert.deepEqual([r.ambiguous, r.unclear], [true, 'Is it epoxy (resin) or cement based?']);
  // without the AI: the word matches, marked to check
  delete process.env.ANTHROPIC_API_KEY;
  const w: any = await suggestHs('mortars concretes');
  assert.equal(w.results[0].code, '38245000');
  assert.ok(w.results.every((x: any) => x.confidence !== 'high') && w.ambiguous);
  process.env.ANTHROPIC_API_KEY = 'fake-key-for-tests-only-0123456789';
  await assert.rejects(suggestHs('ab'), /at least 3 letters/);
});

test('point 8: an earlier rate for a similar shipment is shown (valid or expired), compared, and reused only when confirmed', async () => {
  const mk = async (extra: any) => (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', direction: 'import', mode: 'sea_fcl', status: 'enquiry',
    incoterm: 'FOB', port_of_loading: 'Nhava Sheva', port_of_discharge: 'Jebel Ali', cargo_description: 'Rice · 1x40HC', ...extra })).id;
  const old1 = await mk({}), old2 = await mk({}), other = await mk({ port_of_discharge: 'Hamad' }), now = await mk({});
  const quote = async (file: string, cost: string, until: string) => { const r = await vr.createVendorRequest(cora, { vendor_id: agent, service: 'rate', job_file_id: file, description: '1x40HC' });
    await vr.vendorRequestAction(cora, r.id, { status: 'quoted', quoted_cost: cost, currency: 'USD', rate_valid_until: until }); return r.id; };
  const valid = await quote(old1, '1500', D(11)), expired = await quote(old2, '1400', D(-3));
  await quote(other, '900', D(20));
  const r: any = await similarRates(cora, now);
  assert.deepEqual(r.rates.map((x: any) => [x.id, x.valid]), [[valid, true], [expired, false]], 'same route and mode only; valid first');
  assert.equal(r.rates[0].vendor_name, 'ABC Agent');
  assert.equal(r.rates[0].containers, '1x40HC');
  const { containersIn } = await import('../src/server/ratehistory');
  assert.equal(containersIn("Tiles · 2x40'HQ + 1 x 20"), '1x20GP, 2x40HC');
  await assert.rejects(reuseRate(cora, now, { vendor_request_id: valid }), /Confirm/);
  await assert.rejects(reuseRate(cora, now, { vendor_request_id: expired, confirm: true }), /expired/);
  const u: any = await reuseRate(cora, now, { vendor_request_id: valid, confirm: true });
  const n = await one('select quoted_cost, currency, rate_valid_until, description, job_file_id from vendor_requests where id = $1', [u.vendor_request_id]);
  assert.deepEqual([Number(n.quoted_cost), n.currency, n.job_file_id], [1500, 'USD', now]);
  assert.match(n.description, /Earlier rate reused/);
  // what differs is shown
  const c = compareShipments({ mode: 'sea_lcl', direction: 'import', pol: 'A', pod: 'B', pol_code: null, pod_code: null, origin_country: null, destination_country: null, containers: null, weight: 1000, volume: 5, dg: false, incoterm: 'FOB', needs_clearance: false, needs_transport: false, cargo: null },
    { mode: 'sea_lcl', direction: 'import', pol: 'A', pod: 'B', pol_code: null, pod_code: null, origin_country: null, destination_country: null, containers: null, weight: 3000, volume: 5, dg: true, incoterm: 'FOB', needs_clearance: false, needs_transport: false, cargo: null })!;
  assert.deepEqual(c.diffs, ['Weight 3000 kg (this one 1000 kg)', 'That cargo was DG']);
  // only people who see costs
  const lt = await mkUser(admin, 'Walt Warehouse', 'warehouse_operator');
  await assert.rejects(similarRates(lt, now), (e: any) => ['FORBIDDEN', 'NOT_FOUND'].includes(e.code));
});
