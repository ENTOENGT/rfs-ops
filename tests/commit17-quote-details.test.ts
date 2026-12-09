/** 9 Dec: the quotation details as a table ("Carrier", routing on its own row), "via" read from a chain of stops,
 *  and the customer's Accept / Reject / Negotiate buttons on the PDF of a quotation that is out (never on a draft). */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString } from 'pdf-lib';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import * as qt from '../src/server/quotations';
import { quotationPdf } from '../src/server/quotepdf';
import { emailDraft } from '../src/server/emails';
import { viaOf, detailRows, detailText } from '../src/lib/jobfileRules';

test('via: "via X", or the stops between the first and the last of a chain', () => {
  for (const [r, want] of [['MAD – AUH (EY102, air) – DXB (EY9990T, road feeder)', 'AUH'], ['Via Colombo', 'Colombo'], ['Direct', null], ['Jebel Ali - Nhava Sheva', null],
    ['MAD-AUH-DXB', 'AUH'], ['Madrid to Abu Dhabi to Dubai', 'Abu Dhabi'], ['Shanghai → Singapore → Colombo → Jebel Ali', 'Singapore and Colombo'], ['Ras Al-Khaimah', null], ['Based on Etihad to DXB', null]] as const)
    assert.equal(viaOf(r), want, r);
});

test('details: "Carrier" (not "Line"), 1 day / 2 days, empty ones left out', () => {
  assert.deepEqual(detailRows({ pol: 'Madrid', line: 'Etihad Airways', transit_days: 1, free_days: 0, etd: '2026-12-18', eta: '' }),
    [['POL', 'Madrid'], ['Carrier', 'Etihad Airways'], ['Transit', '1 day'], ['Free days', '0'], ['ETD', '18 Dec 2026']]);
  assert.equal(detailText({ line: 'MSC', transit_days: 22 }), 'Carrier: MSC · Transit: 22 days');
});

let cora: Actor, id: string;
before(async () => {
  await resetDb();
  const admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  const cust = (await createMaster(admin, 'customers', { name: 'Iberia Tiles Trading LLC', email: 'buy@iberia.ae' })).id;
  id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'air', currency: 'AED', valid_until: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), origin: 'Figueroles, Spain', destination: 'Dubai',
    lines: [{ description: 'Freight and charges, clearance and delivery (all-in)', charge_unit: 'shipment', quantity: '1', cost_rate: '12000', sell_rate: '14400' }] })).id;
  await q(`update quotations set details = $2 where id = $1`, [id, JSON.stringify({ main: { pol: 'Madrid', pod: 'Dubai', line: 'Etihad Airways', routing: 'MAD – AUH (EY102, air) – DXB (EY9990T, road feeder)', transit_days: 1 } })]);
});

const links = async (bytes: Uint8Array) => {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().flatMap((p) => { const a = p.node.lookupMaybe(PDFName.of('Annots'), PDFArray); return a ? a.asArray().map((r) => pdf.context.lookup(r, PDFDict)) : []; })
    .map((d) => (d.lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI')) as PDFString).decodeText());
};

test('the PDF: Accept / Reject / Negotiate link to the same answer page as the email — only once approved; a draft preview has none', async () => {
  assert.deepEqual(await links((await quotationPdf(cora, id, undefined, true)).bytes), [], 'draft preview: no buttons');
  await q(`update quotations set status = 'approved', approved_at = now() where id = $1`, [id]);
  const l = await links((await quotationPdf(cora, id)).bytes);
  assert.equal(l.length, 3);
  assert.deepEqual(l.map((u) => u.split('?a=')[1]), ['accepted', 'rejected', 'negotiate']);
  const d: any = await emailDraft(cora, { kind: 'quotation', id });
  assert.ok(d.blocks[0].html.includes(l[0].replace(/&/g, '&amp;')), 'the same link as the email button');
  assert.match(d.blocks[0].html, />Carrier<\/td>[\s\S]*>Etihad Airways<\/td>[\s\S]*Routing/);
  assert.equal((await qt.customerCopy(cora, id, 'pdf')).via, 'AUH');
});

test('the quotation list: the enquiry no. on every row; search and filter by enquiry no.; filter by salesman', async () => {
  const admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  const sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  const { createJobFile } = await import('../src/server/jobfiles');
  const cust = (await one('select customer_id from quotations where id = $1', [id])).customer_id;
  const f = await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'exports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    pickup_address: 'Jebel Ali FZ', port_of_loading: 'Jebel Ali', port_of_discharge: 'Mumbai', origin: 'Dubai', destination: 'Mumbai' });
  const ref = (await one('select enquiry_ref from job_files where id = $1', [f.id])).enquiry_ref;
  await q('update quotations set job_file_id = $2, salesman_id = $3 where id = $1', [id, f.id, sam.id]);
  const list = (p: Record<string, string>) => qt.listQuotations(admin, { status: '', ...p });
  assert.equal((await list({})).rows.find((r: any) => r.id === id).enquiry_ref, ref);
  for (const p of [{ q: ref.toLowerCase() }, { enquiry: ref.slice(-5) }, { salesman_id: sam.id }] as Record<string, string>[]) assert.deepEqual((await list(p)).rows.map((r: any) => r.id), [id], JSON.stringify(p));
  assert.equal((await list({ enquiry: 'ENQ-NOPE' })).total, 0);
  assert.equal((await list({ salesman_id: cora.id })).total, 0);
});

test('9 Dec: a screenshot pasted into the email is read like an attached picture; logos / signature icons are not', async () => {
  const ol = await import('../src/server/outlook');
  const { readAttachments } = await import('../src/server/attachments');
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's' });
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, ms_name, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms-1', 'cora@rfs.ae', 'Cora', $2, $3, now() + interval '1 hour', $4) on conflict do nothing`, [cora.id, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  const png = Buffer.from('fake-png').toString('base64');
  const list = [
    { id: 'logo', name: 'image001.png', contentType: 'image/png', size: 4000, isInline: true },          // signature logo: skipped
    { id: 'shot', name: 'image002.png', contentType: 'image/png', size: 180000, isInline: true },       // pasted screenshot: read
    { id: 'pdf', name: 'Offer.pdf', contentType: 'application/pdf', size: 50000, isInline: false },     // a real attachment: read first
  ];
  ol.setNetwork((async (u: any) => {
    const url = String(u);
    if (/\/attachments\?/.test(url)) return Response.json({ value: list });
    const id = /\/attachments\/([^/?]+)/.exec(url)?.[1];
    if (id) return Response.json({ id, contentBytes: png });
    return Response.json({});
  }) as typeof fetch);
  const att = await readAttachments(cora.id, 'msg-1');
  assert.deepEqual(att.names, ['Offer.pdf', 'image002.png']);
  assert.deepEqual(att.blocks.map((b: any) => b.type), ['document', 'image']);
});
