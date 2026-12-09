/** 7 Dec brief, batch 3: (3) cargo sizes checked against containers / shared containers / aircraft — flagged, never changed,
 *  the customer's first sizes kept; (14) filters on Customers and Vendors; (17) local charges changed or added on one quotation
 *  stay on it, and go to a rate card only when chosen. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster, listMaster } from '../src/server/masters';
import { createJobFile, getJobFile, updateJobFile } from '../src/server/jobfiles';
import { checkCargo } from '../src/lib/dimRules';
import { cargoLimits, saveCargoLimit } from '../src/server/cargolimits';
import { setAiNetwork } from '../src/server/ai';
import * as ol from '../src/server/outlook';
import { draftEnquiry } from '../src/server/newenquiry';
import * as qt from '../src/server/quotations';
import { addLineToCard, getCard } from '../src/server/localcharges';
import { nativeLine, customerView } from '../src/lib/quoteView';

let admin: Actor, cora: Actor, sam: Actor;
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
const line = (L: number, W: number, H: number, kg: number, pieces = 1, unit = 'cm') => ({ package_type: 'Crates', pieces, length: L, width: W, height: H, dim_unit: unit, weight_kg: kg });

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
});

// ---------------------------------------------------------------- point 3
test('the size limits: containers, shared container and aircraft are there, each with its source; nothing is marked verified by itself', async () => {
  const l = await cargoLimits();
  assert.deepEqual(['20GP', '40GP', '40HC', 'LCL', 'LOWER_DECK', 'MAIN_DECK'].filter((c) => l.some((x) => x.code === c)), ['20GP', '40GP', '40HC', 'LCL', 'LOWER_DECK', 'MAIN_DECK']);
  assert.ok(l.every((x: any) => x.source && x.verified_on === null), 'starting figures say where they come from and are not verified');
});

test('FCL: a 250 cm tall piece needs a high cube; a 300 cm one is out of gauge; normal pallets pass', async () => {
  const L = await cargoLimits();
  assert.deepEqual(checkCargo([line(120, 100, 150, 500)], 'sea_fcl', L), []);
  assert.match(checkCargo([line(300, 200, 250, 2000)], 'sea_fcl', L)[0].text, /taller than a standard container door — it needs a high cube \(40HC/);
  assert.match(checkCargo([line(300, 200, 300, 3000)], 'sea_fcl', L)[0].text, /does not pass the door of any standard container.*open top or flat rack/);
});

test('LCL, AIR and any mode: over the shared-container limits, too big for a passenger aircraft, wrong units, weight that does not fit', async () => {
  const L = await cargoLimits();
  assert.match(checkCargo([line(620, 120, 150, 800)], 'sea_lcl', L)[0].text, /over the shared-container limits.*CFS must confirm/);
  assert.match(checkCargo([line(120, 100, 180, 400)], 'air', L)[0].text, /too big for the lower deck of a passenger aircraft.*freighter only/);
  assert.match(checkCargo([line(700, 300, 200, 900)], 'air', L)[0].text, /over a freighter's main deck/);
  assert.match(checkCargo([line(1.2, 1, 1.5, 300)], 'sea_lcl', L)[0].text, /were metres typed as cm/);
  assert.match(checkCargo([line(30, 30, 30, 900)], 'air', L)[0].text, /very heavy for its size/);
  assert.match(checkCargo([line(120, 100, 150, 2, 1)], 'sea_lcl', L)[0].text, /very light for its size/);
  assert.equal(checkCargo([line(1.2, 1, 1.5, 300, 1, 'm')], 'sea_lcl', L).length, 0, 'metres typed as metres are fine');
});

test('an airline\'s own limits are used when your team added them; only Settings people can add them', async () => {
  await assert.rejects(saveCargoLimit(cora, { kind: 'air', code: 'X', name: 'x', inner_length_cm: 1, inner_width_cm: 1, inner_height_cm: 1 }), /permission|not allowed|cannot/i);
  await saveCargoLimit(admin, { kind: 'air', code: 'LOWER_DECK', name: 'Test Air lower deck', airline: 'Test Air', inner_length_cm: 300, inner_width_cm: 240, inner_height_cm: 120,
    max_piece_kg: 500, source: 'Test Air cargo manual', verified_on: D(0) });
  await assert.rejects(saveCargoLimit(admin, { kind: 'air', code: 'LOWER_DECK', name: 'again', airline: 'Test Air', inner_length_cm: 1, inner_width_cm: 1, inner_height_cm: 1 }), /already in the list/);
  const L = await cargoLimits();
  assert.match(checkCargo([line(120, 100, 130, 300)], 'air', L, 'Test Air')[0].text, /over Test Air's limits you saved/);
  assert.deepEqual(checkCargo([line(120, 100, 130, 300)], 'air', L, 'Other Airline'), [], 'other airlines: the general limits (130 cm fits the lower deck)');
});

test('the enquiry shows the warning; correcting the sizes keeps the customer\'s first ones; the CRM never changes them itself', async () => {
  const cust = (await createMaster(admin, 'customers', { name: 'Big Machines LLC', email: 'buy@bigm.ae' })).id;
  const f = await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_lcl', status: 'enquiry', incoterm: 'CFR',
    port_of_discharge: 'Jebel Ali', destination: 'Dubai', cargo_description: 'Machine', cargo_lines: [line(620, 120, 150, 800)] });
  let g: any = await getJobFile(cora, f.id);
  assert.equal(Number(g.cargo_lines[0].length), 620, 'kept as the customer gave it');
  assert.match(g.dim_warnings[0].text, /shared-container limits/);
  assert.equal(g.cargo_original_text, null, 'not corrected yet');
  await updateJobFile(cora, f.id, { cargo_lines: [line(520, 120, 150, 800)] });
  g = await getJobFile(cora, f.id);
  assert.deepEqual([Number(g.cargo_lines[0].length), g.dim_warnings.length], [520, 0]);
  assert.equal(g.cargo_original_text, '1 Crates 620×120×150 cm, 800 kg', 'the customer\'s first sizes, apart from the corrected ones');
  await updateJobFile(cora, f.id, { cargo_lines: [line(510, 120, 150, 800)] });
  assert.equal((await getJobFile(cora, f.id) as any).cargo_original_text, '1 Crates 620×120×150 cm, 800 kg', 'a second correction keeps the first sizes');
});

test('the AI reading an enquiry email flags a size that does not fit, and keeps the customer\'s figures', async () => {
  await createMaster(admin, 'customers', { name: 'Air Parts FZE', email: 'ops@airparts.ae' });
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's' });
  await ol.setPilot(admin, cora.id, true);
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms', $2, $3, $4, now() + interval '1 hour', $5)`, [cora.id, cora.email, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  ol.setNetwork((async (url: any) => String(url).includes('/me/messages/')
    ? new Response(JSON.stringify({ body: { content: 'Please quote 1 crate 250x200x190 cm, 1,200 kg, Frankfurt to Dubai.' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    : new Response('{}', { status: 404 })) as typeof fetch);
  const rowId = (await one(`insert into outlook_inbox (user_id, ms_message_id, internet_message_id, from_addr, from_name, subject, received_at, body_excerpt, has_attachments, status, ai_kind, ai_checked_at)
    values ($1, 'M9', '<m9@x>', 'ops@airparts.ae', 'Omar', 'Air rate', now(), 'Please quote', false, 'unmatched', 'new_enquiry', now()) returning id`, [cora.id]))!.id;
  setAiNetwork((async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'enquiry_from_email', input: {
    company_name: 'Air Parts FZE', mode: 'air', incoterm: 'FCA', origin_country: 'Germany', origin_port: 'Frankfurt', destination_country: 'UAE', destination_port: 'Dubai International (DXB)',
    cargo_description: 'Engine stand', hazardous: 'no', cargo_lines: [{ package_type: 'Crates', pieces: 1, length: 250, width: 200, height: 190, dim_unit: 'cm', total_weight_kg: 1200 }] } }] }), { status: 200 })) as typeof fetch);
  const d: any = (await draftEnquiry(cora, rowId)).draft;
  assert.equal(d.cargo_lines[0].height, 190, 'not changed');
  assert.ok(d.ai_notes.flags.some((t: string) => /Cargo line 1: .*too big for the lower deck of a passenger aircraft.*The customer's sizes were kept as written/.test(t)));
});

// ---------------------------------------------------------------- point 14
test('Customers: country, city, type, salesman, active — together, with the search and the pages', async () => {
  const mk = (name: string, extra: any) => createMaster(admin, 'customers', { name, email: `${name.replace(/\W/g, '').toLowerCase()}@x.ae`, ...extra });
  await mk('Dubai Traders', { country_code: 'AE', city: 'Dubai', customer_type: 'direct' });
  await mk('Sharjah Freight', { country_code: 'AE', city: 'Sharjah', customer_type: 'forwarder' });
  await mk('Mumbai Imports', { country_code: 'IN', city: 'Mumbai', customer_type: 'direct', is_active: false });
  const names = async (p: any) => (await listMaster(admin, 'customers', p)).rows.map((r: any) => r.name).sort();
  assert.deepEqual(await names({ country: 'AE' }), ['Dubai Traders', 'Sharjah Freight']);
  assert.deepEqual(await names({ country: 'AE', type: 'forwarder' }), ['Sharjah Freight']);
  assert.deepEqual(await names({ city: 'mumb' }), ['Mumbai Imports']);
  assert.deepEqual(await names({ active: '0' }), ['Mumbai Imports']);
  assert.deepEqual(await names({ country: 'AE', q: 'dubai' }), ['Dubai Traders']);
  const p1 = await listMaster(admin, 'customers', { country: 'AE', page_size: '1', page: '2' });
  assert.deepEqual([p1.total, p1.rows.length], [2, 1], 'pages work with the filter');
  assert.deepEqual(await names({ city: "x%' or 1=1 --" }), [], 'what is typed is only text');
});

test('Agents: by country (based there or covering it), mode, preferred, type', async () => {
  const v1 = (await createMaster(admin, 'vendors', { name: 'Shanghai Agent', vendor_type: 'overseas_agent', email: 'a@sh.cn', country_code: 'CN', city: 'Shanghai' })).id;
  const v2 = (await createMaster(admin, 'vendors', { name: 'HK Agent', vendor_type: 'overseas_agent', email: 'a@hk.com', country_code: 'HK', city: 'Hong Kong' })).id;
  await createMaster(admin, 'vendors', { name: 'Gulf Line', vendor_type: 'shipping_line', email: 'a@gl.ae', country_code: 'AE' });
  await q(`insert into agent_coverage (vendor_id, scope, country_code, modes, priority) values ($1, 'country', 'CN', '{air}', 1)`, [v2]);
  await q(`insert into agent_coverage (vendor_id, scope, country_code, modes, priority) values ($1, 'country', 'CN', '{sea_fcl}', 2)`, [v1]);
  const names = async (p: any) => (await listMaster(admin, 'vendors', p)).rows.map((r: any) => r.name).sort();
  assert.deepEqual(await names({ country: 'CN' }), ['HK Agent', 'Shanghai Agent'], 'based in China or covering China');
  assert.deepEqual(await names({ country: 'CN', mode: 'air' }), ['HK Agent']);
  assert.deepEqual(await names({ country: 'CN', preferred: '1' }), ['HK Agent']);
  assert.deepEqual(await names({ type: 'shipping_line' }), ['Gulf Line']);
  assert.ok((await listMaster(admin, 'vendors', {})).regions, 'the region list comes with it, for the filter');
});

// ---------------------------------------------------------------- point 17
test('a local charge changed and one added on a quotation: totals right, AED not converted again, the rate card untouched; "Save to a card" adds it on purpose', async () => {
  const cust = (await createMaster(admin, 'customers', { name: 'Charges Test LLC', email: 'c@ct.ae' })).id;
  const card = await one(`select id from local_charge_cards order by created_at limit 1`);
  const before = card ? await getCard(admin, card.id) as any : null;
  const RATE = '0.272294';
  const loc = (d: string, a: string) => nativeLine({ description: d, charge_unit: 'container', quantity: '1', margin_type: '', margin_value: '', section: 'local' }, 'AED', a, a, 'USD', RATE);
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', currency: 'USD', valid_until: D(10), lines: [
    { description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2000', margin_type: 'percent', margin_value: '10', section: 'freight' },
    loc('THC', '1100'), loc('Extra port storage (this quotation only)', '450')] })).id;
  // the THC changed on this quotation: AED 1,100 → AED 1,250
  const x: any = await qt.getQuotation(cora, id);
  await qt.updateQuotation(cora, id, { lines: x.lines.map((l: any) => l.description === 'THC' ? loc('THC', '1250') : l) });
  const v = customerView(await q('select * from quotation_lines where quotation_id = $1', [id]), 'USD').totals(undefined);
  assert.deepEqual(v.by_currency, [{ currency: 'USD', amount: '2222.00' }, { currency: 'AED', amount: '1700.00' }], 'USD 2,222.22 rounded to 2,222; AED 1,250 + 450 = AED 1,700, never re-converted');
  const rows = await q(`select description, sell_currency, sell_original from quotation_lines where quotation_id = $1 and section = 'local' order by sort_order`, [id]);
  assert.deepEqual(rows.map((r: any) => [r.description, r.sell_currency, r.sell_original]), [['THC', 'AED', '1250.00'], ['Extra port storage (this quotation only)', 'AED', '450.00']]);
  if (card) {
    const after: any = await getCard(admin, card.id);
    assert.deepEqual(after.lines, before.lines, 'the rate card did not change');
    await addLineToCard(admin, card.id, { description: 'Extra port storage', unit: 'container', amount: '450' });
    const saved: any = await getCard(admin, card.id);
    assert.ok(saved.lines.some((l: any) => l.description === 'Extra port storage'), 'saved on the card when chosen');
    await assert.rejects(addLineToCard(admin, card.id, { description: 'extra port storage', unit: 'container', amount: '450' }), /already on the card/);
    await assert.rejects(addLineToCard(sam, card.id, { description: 'Other', amount: '1' }), /cannot change|permission/i);
  }
});
