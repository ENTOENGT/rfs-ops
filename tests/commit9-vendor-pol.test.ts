/** 7 Dec: (1) the vendor gave two options, only one was ticked when the rate was saved — the other can be added later;
 *  (2) the port of loading / origin are not asked from the customer: the vendor's email gives them and they go on the enquiry
 *  and the quotation. */
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb, mkUser } from './helpers';
import { one, q, tx } from '../src/server/db';
import { loadActor, Actor } from '../src/server/auth';
import { createMaster } from '../src/server/masters';
import { createJobFile, getJobFile } from '../src/server/jobfiles';
import * as vr from '../src/server/vendorreqs';
import * as qt from '../src/server/quotations';
import { setAiNetwork } from '../src/server/ai';
import { fileOnShipment } from '../src/server/inbox';
import { addLeftOption, applyQuote, quoteBox, readQuote } from '../src/server/quotereader';

let admin: Actor, cora: Actor, sam: Actor, cust: string, agent: string;
let answer: any = {};
const D = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
const TWO = {
  has_rate: true, total: 2400, currency: 'USD', carrier: 'MSC', routing: 'Direct', transit_days: 14, valid_until: D(20), summary: 'Two options',
  port_of_loading: 'Nhava Sheva', origin: 'Mumbai, India',
  options: [
    { label: 'MSC direct', total: 2400, currency: 'USD', carrier: 'MSC', routing: 'Direct', transit_days: 14, port_of_loading: 'Nhava Sheva' },
    { label: 'CMA CGM via Colombo', total: 2000, currency: 'USD', carrier: 'CMA CGM', routing: 'Via Colombo', transit_days: 22, port_of_loading: 'Mundra' },
  ],
};

// an import enquiry with no port of loading and no origin — saved without being asked for them
async function setup() {
  const fileId = (await createJobFile(cora, { customer_id: cust, salesman_id: sam.id, division: 'imports', mode: 'sea_fcl', status: 'enquiry', incoterm: 'FOB',
    port_of_discharge: 'Jebel Ali', destination: 'Dubai', cargo_description: 'Garments 1x40HC', gross_weight_kg: '12000' })).id;
  const r = await vr.createVendorRequest(cora, { vendor_id: agent, service: 'rate', job_file_id: fileId, description: '1x40HC India → Jebel Ali' });
  const m = { internet_message_id: `<${Math.random()}@x>`, conversation_id: null, from_addr: 'rates@gulfagents.ae', from_name: 'Ravi', to_addrs: 'cora@x.ae', cc_addrs: null,
    subject: `RE: ${r.request_no}`, received_at: new Date(Date.now() + 60000).toISOString(), has_attachments: false, web_link: null, body_excerpt: 'Ex Nhava Sheva MSC direct USD 2400, ex Mundra CMA via CMB USD 2000' };
  await tx((c) => fileOnShipment(c, cora, fileId, m, 'tag'));
  const e = await one('select id from email_messages where message_id = $1', [m.internet_message_id]);
  return { fileId, r, emailId: e.id };
}

before(async () => {
  await resetDb();
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'fake-key-for-tests-only-0123456789' });
  admin = (await loadActor((await one("select id from users where email='admin@company.local'")).id))!;
  cora = await mkUser(admin, 'Cora Coord', 'coordinator');
  sam = await mkUser(admin, 'Sam Sales', 'sales', undefined, { coordinator_id: cora.id });
  cust = (await createMaster(admin, 'customers', { name: 'Desert Garments', email: 'buy@desert.ae' })).id;
  agent = (await createMaster(admin, 'vendors', { name: 'Gulf Agents', vendor_type: 'freight_agent', email: 'rates@gulfagents.ae' })).id;
  setAiNetwork((async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'record_rate', input: answer }] }), { status: 200 })) as typeof fetch);
});

test('no port of loading on the enquiry: not asked from the customer, then taken from the agent\'s email', async () => {
  const { fileId, emailId } = await setup();
  const g: any = await getJobFile(cora, fileId);
  assert.ok(!g.enquiry_gaps.some((x: any) => x.key === 'port_of_loading'), 'the customer is not asked for the port of loading');
  answer = { ...TWO, options: undefined };
  const s: any = (await readQuote(cora, emailId)).suggestion;
  assert.deepEqual([s.answers.pol, s.answers.origin], ['Nhava Sheva', 'Mumbai, India']);
  await applyQuote(cora, s.id, {});
  const f = await one('select port_of_loading, origin from job_files where id = $1', [fileId]);
  assert.deepEqual([f.port_of_loading, f.origin], ['Nhava Sheva', 'Mumbai, India']);
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title = 'Port of loading taken from the agent''s email'`, [fileId]));
  // the quotation says it: POL Nhava Sheva, POD Jebel Ali
  const rq = await one(`select id from vendor_requests where job_file_id = $1`, [fileId]);
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
    lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2400', margin_type: 'percent', margin_value: '10', vendor_request_id: rq.id }] })).id;
  const x: any = await qt.getQuotation(cora, id);
  assert.deepEqual([x.details[0].pol, x.details[0].pod, x.details[0].line], ['Nhava Sheva', 'Jebel Ali', 'MSC']);
});

test('a port already on the enquiry is never overwritten — a different one from the agent is only noted', async () => {
  const { fileId, emailId } = await setup();
  await q(`update job_files set port_of_loading = 'Chennai' where id = $1`, [fileId]);
  answer = { ...TWO, options: undefined };
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, {});
  assert.equal((await one('select port_of_loading from job_files where id = $1', [fileId])).port_of_loading, 'Chennai');
  assert.ok(await one(`select 1 from job_file_events where job_file_id = $1 and title like 'The agent quotes from Nhava Sheva; the enquiry says Chennai%'`, [fileId]));
});

test('two options, only one ticked: the other is listed and can be added later as its own option, once', async () => {
  const { fileId, emailId } = await setup();
  answer = TWO;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, { main: 0, extra: [] });                    // the mistake: only MSC ticked
  let box: any = await quoteBox(cora, fileId);
  assert.deepEqual(box.left.map((x: any) => x.options.map((o: any) => [o.i, o.label, o.pol])), [[[1, 'CMA CGM via Colombo', 'Mundra']]]);
  const res: any = await addLeftOption(cora, s.id, { option: 1 });
  assert.match(res.added, /option 2: CMA CGM via Colombo/);
  const routes = await q('select option_no, pol, pod, label from enquiry_routes where job_file_id = $1 order by option_no', [fileId]);
  assert.deepEqual(routes.map((r: any) => [r.option_no, r.pol, r.pod, r.label]), [[1, 'Nhava Sheva', 'Jebel Ali', null], [2, 'Mundra', 'Jebel Ali', 'CMA CGM via Colombo']]);
  const rates = await q(`select quoted_cost::text, carrier, status from vendor_requests where job_file_id = $1 order by created_at`, [fileId]);
  assert.deepEqual(rates.map((r: any) => [r.quoted_cost, r.carrier, r.status]), [['2400.00', 'MSC', 'quoted'], ['2000.00', 'CMA CGM', 'quoted']]);
  box = await quoteBox(cora, fileId);
  assert.deepEqual(box.left, [], 'nothing left to add');
  await assert.rejects(addLeftOption(cora, s.id, { option: 1 }), /already on this enquiry/);
  await assert.rejects(addLeftOption(cora, s.id, { option: 0 }), /already on this enquiry/);
});

test('a rate saved before this change (no record of the ticked option) still shows the right option as left', async () => {
  const { fileId, emailId } = await setup();
  answer = TWO;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, { main: 1, extra: [] });                    // CMA saved
  await q(`update ai_suggestions set applied_keys = '["quoted_cost","currency"]' where id = $1`, [s.id]);   // as saved before 7 Dec
  const box: any = await quoteBox(cora, fileId);
  assert.deepEqual(box.left[0].options.map((o: any) => o.label), ['MSC direct']);
  await addLeftOption(cora, s.id, { option: 0 });
  assert.deepEqual((await quoteBox(cora, fileId) as any).left, []);
});

test('no adding once the customer has confirmed', async () => {
  const { fileId, emailId } = await setup();
  answer = TWO;
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, { main: 0, extra: [] });
  await q(`update job_files set stage = 'customer_confirmed' where id = $1`, [fileId]);
  assert.deepEqual((await quoteBox(cora, fileId) as any).left, []);
  await assert.rejects(addLeftOption(cora, s.id, { option: 1 }), /confirmed|locked/i);
});

test('a rate via a transhipment port: the quotation page, customer copy and PDF say "via Colombo"; a direct one says Direct', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { quotationPdf } = await import('../src/server/quotepdf');
  const make = async (routing: string) => {
    const { fileId, emailId } = await setup();
    answer = { ...TWO, options: undefined, routing };
    const s: any = (await readQuote(cora, emailId)).suggestion;
    await applyQuote(cora, s.id, {});
    const rq = await one(`select id from vendor_requests where job_file_id = $1`, [fileId]);
    const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10), origin: 'Mumbai', destination: 'Dubai',
      lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2400', margin_type: 'percent', margin_value: '10', vendor_request_id: rq.id }] })).id;
    if ((await one('select status from quotations where id = $1', [id])).status !== 'approved') await qt.quotationAction(admin, id, { action: 'approve' });
    return id;
  };
  const via = await make('Via Colombo');
  assert.equal((await qt.getQuotation(cora, via) as any).details[0].routing, 'Via Colombo', 'the quotation page shows the routing');
  const c: any = await qt.customerCopy(cora, via);
  assert.deepEqual([c.via, c.details.routing], ['Colombo', 'Via Colombo']);
  let hasPdf = true; try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { hasPdf = false; }
  if (hasPdf) {
    const f = join(mkdtempSync(join(tmpdir(), 'via-')), 'q.pdf'); writeFileSync(f, (await quotationPdf(cora, via)).bytes);
    const txt = execFileSync('pdftotext', ['-layout', f, '-']).toString();
    assert.match(txt, /Mumbai to Dubai via Colombo/, 'route line');
    assert.match(txt, /Routing\s+Via Colombo/);   // 9 Dec: the routing has its own row in the details table
    assert.ok((txt.match(/via Colombo/g) ?? []).length >= 2, 'the route drawing names the via port too');
  }
  const direct: any = await qt.customerCopy(cora, await make('Direct'));
  assert.deepEqual([direct.via, direct.details.routing], [null, 'Direct']);
});

test('"Open in my email": the quotation comes down as an Outlook draft with the charges table, the answer buttons and the PDF', async () => {
  const { emailDraft, emailEml, toHtml } = await import('../src/server/emails');
  const { fileId, emailId } = await setup();
  answer = { ...TWO, options: undefined };
  const s: any = (await readQuote(cora, emailId)).suggestion;
  await applyQuote(cora, s.id, {});
  const rq = await one(`select id from vendor_requests where job_file_id = $1`, [fileId]);
  const id = (await qt.createQuotation(cora, { customer_id: cust, service_type: 'sea_fcl', job_file_id: fileId, currency: 'USD', valid_until: D(10),
    lines: [{ description: 'Ocean freight', charge_unit: 'shipment', quantity: '1', cost_rate: '2400', margin_type: 'percent', margin_value: '10', vendor_request_id: rq.id }] })).id;
  if ((await one('select status from quotations where id = $1', [id])).status !== 'approved') await qt.quotationAction(admin, id, { action: 'approve' });
  const d: any = await emailDraft(cora, { kind: 'quotation', id });
  // Outlook / the browser add Windows line breaks, spaces at line ends and blank lines — the table stays
  const messy = d.body.replace(/\n/g, '  \r\n').replace('Charges:', '\r\nCharges:');
  assert.match(toHtml(messy, d.blocks), /<table/);
  const res = await emailEml(cora, { kind: 'quotation', id, to: ['buy@desert.ae'], cc: [], subject: d.subject, body: d.body });
  assert.equal(res.headers.get('content-type'), 'message/rfc822');
  assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename=".+\.eml"/);
  const raw = await res.text();
  assert.match(raw, /^To: buy@desert\.ae\r\n/);
  assert.match(raw, /\r\nX-Unsent: 1\r\n/, 'opens as a draft, ready to send');
  const htmlPart = raw.split('Content-Type: text/html; charset=utf-8')[1].split('\r\n\r\n')[1].split('\r\n--')[0];
  const html = Buffer.from(htmlPart.replace(/\r\n/g, ''), 'base64').toString();
  assert.match(html, /<table/); assert.match(html, />Accept</); assert.match(html, />Negotiate</);
  assert.match(raw, /Content-Type: application\/pdf; name="[^"]+\.pdf"/, 'the PDF is attached');
  // the plain-text part is there too, for email programs that show text only
  assert.match(raw, /Content-Type: text\/plain; charset=utf-8/);
});
