/** 5 Dec: from the customer's negotiation to the revised quotation, end to end — the negotiated option and price only, the
 *  original kept, and the SAME options in the print copy, the downloaded PDF and the PDF attached to the email. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetDb, mkUser } from './helpers';
import { one, q } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile } from '../src/server/jobfiles';
import * as rt from '../src/server/routing';
import * as qt from '../src/server/quotations';
import * as ol from '../src/server/outlook';
import { negotiationPlan } from '../src/server/negotiate';
import { answerQuote } from '../src/server/quoteanswers';
import { quotationPdf } from '../src/server/quotepdf';
import { emailDraft, emailSend } from '../src/server/emails';

let hasPdfText = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { hasPdfText = false; }
const text = (bytes: Uint8Array) => { const f = join(mkdtempSync(join(tmpdir(), 'rq-')), 'q.pdf'); writeFileSync(f, bytes); return execFileSync('pdftotext', ['-layout', f, '-']).toString(); };
const D = (n: number) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

let admin: Actor, cora: Actor, sam: Actor, cust: string, sent: any[] = [];
before(async () => {
  await resetDb();
  Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Habibi Furniture Trading LLC — Jebel Ali Free Zone, Dubai, United Arab Emirates', email: 'buy@habibi.ae' })).id;
  await ol.setPilot(admin, cora.id, true);
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, refresh_token_enc, access_token_enc, access_expires_at, scope)
    values ($1, 'ms', 'coracoord@x.ae', $2, $3, now() + interval '1 hour', $4)`, [cora.id, ol.seal('r'), ol.seal('a'), ol.SCOPES]);
  ol.setNetwork((async (u: any, init: any) => {
    const url = String(u);
    if (init?.method === 'POST' && /\/me\/messages$/.test(url)) {
      sent.push({ message: JSON.parse(init.body) });
      return Response.json({ id: 'm' + sent.length, internetMessageId: `<m${sent.length}@x>`, conversationId: 'c1' });
    }
    if (init?.method === 'POST') return new Response(null, { status: 202 });
    return Response.json({ value: [] });
  }) as typeof fetch);
});

/** Send the quotation from Outlook as a person would, and return the words of the PDF that went with it. */
async function sendIt(id: string, options?: string[]) {
  sent = [];
  const d: any = await emailDraft(cora, { kind: 'quotation', id, ...(options ? { options: options.join(',') } : {}) });
  await emailSend(cora, { kind: 'quotation', id, update: d.update, options: options ?? d.picked, to: ['buy@habibi.ae'], subject: d.subject, body: d.body });
  const att = sent[0].message.attachments[0];
  return { draft: d, pdf: text(Buffer.from(att.contentBytes, 'base64')), html: sent[0].message.body.content as string };
}

test('negotiated option → revised quotation with only that option at the negotiated price; same in print, download and email', { skip: !hasPdfText && 'pdftotext not installed' }, async () => {
  const f = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB', origin: 'Shanghai', port_of_loading: 'CNSHA',
    destination: 'Jebel Ali', port_of_discharge: 'AEJEA', cargo_description: 'Wooden furniture, flat-packed, 1,240 cartons on 48 pallets — fragile, keep dry, no stacking above 2 m' })).id;
  await rt.routeAction(cora, f, { step: 'add', origin_city: 'Ningbo', pol: 'CNNGB', origin_country: 'China' });
  const g = await rt.routeAction(cora, f, { step: 'add', origin_city: 'Shenzhen', pol: 'CNSZX', origin_country: 'China' });
  const R: Record<string, string> = Object.fromEntries(g.routes.map((r: any) => [r.pol, r.id]));
  const fr = (rid: string, sell: string) => ({ description: 'Ocean freight 40HC', charge_unit: 'container', quantity: '1', cost_rate: '1200', sell_rate: sell, route_id: rid });
  const loc = (rid: string) => ({ description: 'Delivery order', charge_unit: 'shipment', quantity: '1', cost_rate: '100', sell_rate: '0', section: 'local', sell_currency: 'AED', sell_original: '500', sell_fx: '0.2723', route_id: rid });
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: f, currency: 'USD', valid_until: D(10),
    lines: [fr(R.CNSHA, '1500'), loc(R.CNSHA), fr(R.CNNGB, '1700'), loc(R.CNNGB), fr(R.CNSZX, '1900'), loc(R.CNSZX)] })).id;
  assert.equal((await one('select status from quotations where id = $1', [id])).status, 'approved');

  // 1. the original goes out with all three options, no REVISED label; the print copy, the download and the email match
  let s = await sendIt(id);
  for (const t of [s.pdf, text((await quotationPdf(cora, id)).bytes)]) {
    assert.match(t, /Option 1:[\s\S]*Option 2:[\s\S]*Option 3:/);
    assert.doesNotMatch(t, /REVISED/);
  }
  assert.deepEqual(((await qt.customerCopy(cora, id)) as any).options.map((o: any) => o.option_no), [1, 2, 3]);

  // 2. the customer negotiates option 2 from the email: target USD 1,750 all in
  const tok = (await one(`select token from quote_answers where quotation_id = $1 and route_id = $2 and version_no = 1`, [id, R.CNNGB])).token;
  await answerQuote(tok, { answer: 'negotiate', target_rate: '1750' }, '1.2.3.4');
  const plan: any = await negotiationPlan(cora, id, { route_id: R.CNNGB, target: '1750' });
  assert.equal(plan.now.sell, 1836.15, 'what the customer saw for option 2: USD 1,700 + AED 500 (= USD 136.15)');
  await qt.quotationAction(cora, id, { action: 'match_target', route_id: R.CNNGB, target: '1750' });
  const v2: any = await qt.getQuotation(cora, id);
  assert.deepEqual([v2.version_no, v2.status, v2.revised_options], [2, 'approved', [R.CNNGB]], 'revision 1, approved at once (inside the cap), only option 2 changed');
  const byRoute = (rid: string) => v2.lines.filter((l: any) => l.route_id === rid).map((l: any) => [l.description, l.sell_currency ? `${l.sell_currency} ${l.sell_original}` : l.sell_rate]);
  assert.deepEqual(byRoute(R.CNNGB), [['Ocean freight 40HC', '1613.85'], ['Delivery order', 'AED 500.00']], 'the cut is on the freight; local charges untouched');
  assert.deepEqual(byRoute(R.CNSHA), [['Ocean freight 40HC', '1500.00'], ['Delivery order', 'AED 500.00']], 'other options untouched');

  // 3. the revised quotation: only option 2, at the new price, REVISED QUOTATION on top — print copy, download and email the same
  const copy: any = await qt.customerCopy(cora, id);
  assert.deepEqual([copy.options.map((o: any) => o.option_no), copy.revision.no], [[2], 1]);
  assert.deepEqual(copy.options[0].totals.by_currency, [{ currency: 'USD', amount: '1614.00' }, { currency: 'AED', amount: '500.00' }]);
  assert.ok(Math.abs(Number(copy.options[0].totals.consolidated.amount) - 1750) <= 5, 'all in ≈ the target (the freight is rounded to the nearest whole number)');
  s = await sendIt(id);
  const dl = text((await quotationPdf(cora, id)).bytes);
  for (const t of [s.pdf, dl]) {
    assert.match(t, /REVISED QUOTATION/); assert.match(t, /Revision 1/);
    assert.match(t, /Option 2:/); assert.match(t, /1,614\.00/);
    assert.doesNotMatch(t, /Option [13]:|CNSHA|CNSZX|1,700\.00|1,500\.00|1,900\.00/);
  }
  assert.equal(s.pdf.replace(/\s+/g, ' '), dl.replace(/\s+/g, ' '), 'the emailed PDF is the downloaded PDF');
  assert.doesNotMatch(s.html, /CNSHA|CNSZX/, 'the email body has only option 2 too');

  // 4. options 2 and 3 picked on purpose: exactly those, option 3 at its own (unchanged) price
  await qt.quotationAction(cora, id, { action: 'pick_options', options: [R.CNNGB, R.CNSZX] });
  s = await sendIt(id);
  const dl2 = text((await quotationPdf(cora, id)).bytes);
  for (const t of [s.pdf, dl2]) { assert.match(t, /Option 2:[\s\S]*Option 3:/); assert.match(t, /1,900\.00/); assert.doesNotMatch(t, /Option 1:|CNSHA/); }
  assert.deepEqual(((await qt.customerCopy(cora, id)) as any).options.map((o: any) => o.option_no), [2, 3]);

  // 5. the original is kept as it was sent; the history says what changed
  const v1 = await one(`select snapshot, at from quotation_versions where quotation_id = $1 and version_no = 1 and reason = 'revised' order by id desc limit 1`, [id]);
  assert.deepEqual(v1.snapshot.lines.filter((l: any) => l.description.startsWith('Ocean')).map((l: any) => Number(l.sell_rate)), [1500, 1700, 1900]);
  assert.ok(await one(`select 1 from quotation_events where quotation_id = $1 and title like 'Customer''s target matched — revision 1%' and details like '%1700.00 → 1613.85%'`, [id]));
  assert.ok(await one(`select 1 from quotation_events where quotation_id = $1 and title = 'Customer answered from the email' and details like '%target USD 1750%'`, [id]));
});
