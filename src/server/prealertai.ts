/**
 * Point 17 (1 Dec): the pre-alert — the agent's documents after sailing (MBL, HBL, their invoice…) — read by the AI.
 *  1. Each file is read: what it is, and what it says (BL details or invoice lines).
 *  2. Saved on the shipment (point 18: no duplicates, versions kept).
 *  3. The BL details are recorded as the pre-alert and compared with the booking here (not by the AI): shipper, consignee,
 *     notify, containers, seals, cargo, packages, weight, volume, ports, vessel, voyage, dates. Everything matches → verified by
 *     itself. Anything differs or is missing → listed for Operations, with "Ask for a correction".
 *  4. The vendor's invoice is compared with the rate we agreed: agreed, invoiced and the difference, extra / changed / duplicate
 *     charges and a wrong currency. Never accepted by itself: a person accepts, rejects or queries it. The agreed rate never changes.
 */
import { Actor } from './auth';
import { ApiError, bad, forbidden, notFound, one, pool, q, tx } from './db';
import { aiConfig, askWithTool } from './ai';
import { fxRate } from '../lib/currency';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const r2 = (n: number) => Math.round(n * 100) / 100;
const norm = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const words = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !['llc', 'ltd', 'the', 'and', 'fze', 'fzco', 'limited', 'inc', 'gmbh', 'pvt'].includes(w));
const iso = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);

// ---------------------------------------------------------------- 1. compare (pure, tested)
export type PaDoc = { bl_no?: string; hbl_no?: string; vessel?: string; voyage?: string; atd?: string; etd?: string; eta?: string; pol?: string; pod?: string;
  shipper?: string; consignee?: string; notify?: string; containers?: { no: string; seal?: string }[]; packages?: number; weight_kg?: number; volume_cbm?: number; cargo?: string };

/** What differs from the shipment, and what the documents do not show. */
export function prealertCompare(f: any, ours: { no: string; seal?: string | null }[], d: PaDoc) {
  const diffs: { field: string; ours: string; theirs: string }[] = [], missing: string[] = [];
  const add = (field: string, a: unknown, b: unknown) => diffs.push({ field, ours: String(a ?? '—'), theirs: String(b ?? '—') });
  const text = (field: string, a: unknown, b: unknown, how: 'exact' | 'name' = 'exact') => {
    if (!b) { if (a) missing.push(field); return; }
    if (!a) return;
    if (how === 'exact' ? norm(a) !== norm(b) && !norm(b).includes(norm(a)) && !norm(a).includes(norm(b))
      : !words(String(a).split(',')[0]).slice(0, 2).every((w) => words(b).includes(w))) add(field, a, b);   // the company name (before the address)
  };
  text('Vessel / flight', f.vessel_flight, d.vessel); text('Voyage', f.voyage, d.voyage);
  text('BL no.', f.final_bl_no ?? f.mbl_mawb, d.bl_no);
  const day = (field: string, a: unknown, b: unknown) => { if (!b) { missing.push(field); return; } if (a && iso(a) !== iso(b)) add(field, iso(a), iso(b)); };
  day('Sailed / ETD', f.atd ?? f.etd, d.atd ?? d.etd); day('ETA', f.eta, d.eta);
  text('Port of loading', f.port_of_loading, d.pol, 'name'); text('Port of discharge', f.port_of_discharge, d.pod, 'name');
  text('Shipper', f.shipper, d.shipper, 'name'); text('Consignee', f.consignee, d.consignee, 'name');
  if (f.notify_party && !/same/i.test(f.notify_party)) text('Notify party', f.notify_party, d.notify, 'name');
  const theirs = (d.containers ?? []).map((c) => ({ no: norm(c.no), seal: norm(c.seal) }));
  if (f.mode !== 'air') {
    if (!theirs.length) missing.push('Containers');
    for (const c of ours) {
      const t = theirs.find((x) => x.no === norm(c.no));
      if (!t) add('Container', c.no, 'not on the documents');
      else if (c.seal && t.seal && norm(c.seal) !== t.seal) add(`Seal ${c.no}`, c.seal, t.seal);
    }
    for (const t of theirs) if (ours.length && !ours.some((c) => norm(c.no) === t.no)) add('Container', 'not on our shipment', t.no);
  }
  const num = (field: string, a: unknown, b: unknown, tol: number) => { const x = Number(a), y = Number(b); if (!(y > 0)) { if (x > 0) missing.push(field); return; }
    if (x > 0 && Math.abs(x - y) > Math.max(tol * x, 0.01)) add(field, x, y); };
  num('Packages', f.packages, d.packages, 0); num('Gross weight (kg)', f.gross_weight_kg, d.weight_kg, 0.001); num('Volume (CBM)', f.volume_cbm, d.volume_cbm, 0.01);   // a typo like 13,545 for 13,455 is caught
  return { diffs, missing };
}

export type InvLine = { description: string; amount: number; currency: string };
/** The vendor's invoice against the rate we agreed (each line in its own currency, the total in the agreed currency). */
export function invoiceCompare(agreed: { total: number; currency: string; lines: InvLine[] }, inv: { currency: string; total?: number | null; lines: InvLine[] }, fx: Record<string, number | null> = {}) {
  const issues: string[] = [];
  const toAgreed = (l: InvLine) => { const k = fxRate(l.currency || inv.currency, agreed.currency, fx); return k === null ? null : l.amount * k; };
  if (inv.currency && inv.currency !== agreed.currency) issues.push(`Invoiced in ${inv.currency}, agreed in ${agreed.currency}`);
  const key = (s: string) => words(s).join(' ');
  const used = new Set<number>();
  const lines = inv.lines.map((l) => {
    const i = agreed.lines.findIndex((a, j) => !used.has(j) && (key(a.description) === key(l.description) || words(a.description).some((w) => words(l.description).includes(w))));
    if (i >= 0) used.add(i);
    const a = i >= 0 ? agreed.lines[i] : null;
    const status = !a ? 'extra' : a.currency !== l.currency ? 'currency' : Math.abs(a.amount - l.amount) > 0.009 ? 'changed' : 'ok';
    return { description: l.description, invoiced: l.amount, currency: l.currency, agreed: a?.amount ?? null, agreed_currency: a?.currency ?? null, status };
  });
  const seen = new Set<string>();
  for (const l of inv.lines) { const k = `${key(l.description)}|${l.amount}`; if (seen.has(k)) issues.push(`Charged twice: ${l.description} ${l.currency} ${l.amount}`); seen.add(k); }
  for (const l of lines) if (l.status === 'extra') issues.push(`Not in the agreed rate: ${l.description} ${l.currency} ${l.invoiced}`);
    else if (l.status === 'changed') issues.push(`${l.description}: agreed ${l.agreed_currency} ${l.agreed}, invoiced ${l.currency} ${l.invoiced}`);
  const conv = inv.lines.map(toAgreed);
  const invoiced = conv.every((x) => x !== null) ? r2((conv as number[]).reduce((t, x) => t + x, 0)) : inv.total ?? null;
  if (invoiced === null) issues.push('No exchange rate in Settings for a currency on the invoice — check the total by hand');
  return { agreed_total: r2(agreed.total), invoiced_total: invoiced, difference: invoiced === null ? null : r2(invoiced - agreed.total), currency: agreed.currency, lines, issues };
}

// ---------------------------------------------------------------- 2. the agent's email
const TOOL = { name: 'prealert_document', description: 'What this pre-alert document is and says', input_schema: { type: 'object', properties: {
  kind: { type: 'string', enum: ['mbl', 'hbl', 'invoice', 'arrival_notice', 'other'], description: 'mbl = master BL / sea waybill / MAWB; hbl = house BL / HAWB; invoice = the agent\'s / line\'s freight invoice or debit note to us' },
  bl_no: { type: 'string' }, vessel: { type: 'string' }, voyage: { type: 'string' },
  atd: { type: 'string', description: 'Shipped on board / sailed date, YYYY-MM-DD' }, etd: { type: 'string' }, eta: { type: 'string' },
  pol: { type: 'string' }, pod: { type: 'string' }, shipper: { type: 'string' }, consignee: { type: 'string' }, notify: { type: 'string' },
  containers: { type: 'array', items: { type: 'object', properties: { no: { type: 'string' }, seal: { type: 'string' } } } },
  packages: { type: 'number' }, weight_kg: { type: 'number' }, volume_cbm: { type: 'number' }, cargo: { type: 'string' },
  invoice_no: { type: 'string' }, invoice_currency: { type: 'string' }, invoice_total: { type: 'number' },
  invoice_lines: { type: 'array', items: { type: 'object', properties: { description: { type: 'string' }, amount: { type: 'number' }, currency: { type: 'string' } } } },
}, required: ['kind'] } };

/** Agent / line emails with files on a shipment that has sailed (7 days), not read yet. */
export async function prealertMails(n: number) {
  return q(`select e.id, coalesce(e.created_by, f.coordinator_id) uid from email_messages e join job_files f on f.id = e.job_file_id
     where e.direction = 'in' and coalesce(e.attachment_count, 0) > 0 and e.message_id is not null and coalesce(f.mode, '') <> 'road'
       and f.stage in ('prealert_awaited', 'prealert_received') and (f.mode = 'air' or f.final_bl_no is not null or f.bl_status is null)
       and (e.vendor_request_id is not null or exists (select 1 from vendors v where lower(v.email) = lower(e.from_addr)))
       and e.created_at > now() - interval '7 days'
       and not exists (select 1 from shipment_reminders r where r.job_file_id = f.id and r.kind in ('pa_' || e.id, 'bl_mail_' || e.id))
     order by e.created_at desc limit $1`, [n]);
}

export async function readPrealertMail(actor: Actor, emailId: string) {
  if (!aiConfig().ready || !isUuid(emailId)) return { read: false };
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e?.job_file_id) return { read: false };
  await q(`insert into shipment_reminders (job_file_id, kind) values ($1, $2) on conflict do nothing`, [e.job_file_id, `pa_${e.id}`]);   // once
  const f = await one('select * from job_files where id = $1', [e.job_file_id]);
  const { mailFiles, saveDoc } = await import('./docsauto');
  const files = (await mailFiles(e)).filter((a) => /pdf|image/.test(a.mime)).slice(0, 4);
  const db = pool();
  const read: { kind: string; doc: string; x: any }[] = [];
  for (const a of files) {
    const block = a.mime.includes('pdf') ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.buf.toString('base64') } }
      : { type: 'image', source: { type: 'base64', media_type: a.mime.replace('jpg', 'jpeg'), data: a.buf.toString('base64') } };
    const { input: x } = await askWithTool(`You read a shipping document from a freight agent for Reliance Freight Systems (Dubai). Say what it is and copy what it says, exactly as written. Never guess; leave out what is not on it. Dates as YYYY-MM-DD.`,
      [block, { type: 'text', text: `File: ${a.name}` }], TOOL as any, 1500, 30000);
    const kind = ['mbl', 'hbl', 'invoice', 'arrival_notice'].includes(x?.kind) ? x.kind : 'other';
    const docType = kind === 'mbl' ? (f.mode === 'air' ? 'air_waybill' : 'bill_of_lading') : kind === 'hbl' ? 'hbl' : kind === 'invoice' ? 'vendor_invoice' : kind === 'arrival_notice' ? 'arrival_notice' : undefined;
    const d = await saveDoc(db, { fileId: f.id, name: a.name, mime: a.mime, buf: a.buf, emailId: e.id, by: actor.id, side: 'vendor', docType, description: `Pre-alert from ${e.from_name || e.from_addr} (read by AI)` });
    read.push({ kind, doc: d.id, x });
  }
  const out: any = { read: true, documents: read.map((r) => r.kind) };
  const tell = (evt: string, t: string) => import('./notify').then((n) => n.notifyGroup(db, null, f.id, evt, t.slice(0, 160))).catch(() => {});

  // BL details → the pre-alert
  const mbl = read.find((r) => r.kind === 'mbl'), hbl = read.find((r) => r.kind === 'hbl');
  if (mbl || hbl) {
    const x = { ...(hbl?.x ?? {}), ...(mbl?.x ?? {}) };
    const doc: PaDoc = { ...x, bl_no: mbl?.x?.bl_no ?? null, hbl_no: hbl?.x?.bl_no ?? null, shipper: hbl?.x?.shipper ?? x.shipper, consignee: hbl?.x?.consignee ?? x.consignee, notify: hbl?.x?.notify ?? x.notify };
    const ours = await q(`select container_no no, seal_no seal from job_file_containers where job_file_id = $1 and deleted_at is null`, [f.id]);
    const cmp = prealertCompare(f, ours, doc);
    const { prealertAction } = await import('./commercial');
    await prealertAction(actor, f.id, { action: 'receive', source: 'agent', document_id: (mbl ?? hbl)!.doc, vessel_flight: doc.vessel, voyage: doc.voyage,
      containers: (doc.containers ?? []).map((c) => [c.no, c.seal && `seal ${c.seal}`].filter(Boolean).join(' ')).join(', ') || undefined,
      mbl_mawb: doc.bl_no, hbl_hawb: doc.hbl_no, etd: doc.atd ?? doc.etd, eta: doc.eta });
    await q('update prealerts set ai_check = $2, ai_checked_at = now() where job_file_id = $1', [f.id, JSON.stringify({ ...cmp, from: e.from_name || e.from_addr })]);
    if (!cmp.diffs.length && !cmp.missing.length) {
      await prealertAction(actor, f.id, { action: 'verify', check_vessel: true, check_voyage: true, check_containers: true, check_bl: true, check_etd: true, check_eta: true });
      await tell('prealert_verified', 'Pre-alert read by the AI: everything matches the booking — verified. Hand over to Operations.');
    } else await tell('prealert_check', `Pre-alert read by the AI: ${[cmp.diffs.length && `${cmp.diffs.length} difference(s): ${cmp.diffs.map((d) => d.field).join(', ')}`, cmp.missing.length && `not shown: ${cmp.missing.join(', ')}`].filter(Boolean).join(' · ')} — check it`);
    out.diffs = cmp.diffs.length; out.missing = cmp.missing.length;
  }

  // the vendor's invoice → against the agreed rate
  const inv = read.find((r) => r.kind === 'invoice');
  if (inv) {
    const vr = await one(`select coalesce(rr.id, b.id) id, coalesce(rr.quoted_cost, b.quoted_cost)::float total, coalesce(rr.currency, b.currency) currency, coalesce(rr.rate_version, b.rate_version) v
       from vendor_requests b left join vendor_requests rr on rr.id = b.rate_request_id where b.id = $1`, [f.booking_vendor_request_id]);
    if (vr?.total) {
      const agreedLines = await q(`select description, (quantity * amount)::float amount, currency from vendor_rate_charges where request_id = $1 and rate_version = $2 order by sort_order`, [vr.id, vr.v]);
      const fx = Object.fromEntries((await q(`select key, value from settings where key like 'fx\\_%'`)).map((r: any) => [String(r.key).slice(3), r.value === null ? null : Number(r.value)]));
      const cur = String(inv.x?.invoice_currency ?? '').toUpperCase().slice(0, 3) || vr.currency;
      const lines = (Array.isArray(inv.x?.invoice_lines) ? inv.x.invoice_lines : []).filter((l: any) => Number(l?.amount) > 0)
        .map((l: any) => ({ description: String(l.description ?? 'Charge').slice(0, 200), amount: r2(Number(l.amount)), currency: String(l.currency ?? cur).toUpperCase().slice(0, 3) || cur }));
      const c = invoiceCompare({ total: vr.total, currency: vr.currency, lines: agreedLines.length ? agreedLines : [{ description: 'Agreed rate (all in)', amount: vr.total, currency: vr.currency }] },
        { currency: cur, total: Number(inv.x?.invoice_total) || null, lines: lines.length ? lines : [{ description: 'Invoice total', amount: Number(inv.x?.invoice_total) || 0, currency: cur }] }, fx);
      await q(`insert into vendor_invoice_checks (job_file_id, vendor_request_id, document_id, invoice_no, currency, agreed_total, invoiced_total, difference, lines, issues)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [f.id, vr.id, inv.doc, String(inv.x?.invoice_no ?? '').slice(0, 60) || null, c.currency, c.agreed_total, c.invoiced_total, c.difference, JSON.stringify(c.lines), JSON.stringify(c.issues)]);
      if (c.difference !== 0 || c.issues.length) await tell('invoice_difference', `Vendor invoice ${c.currency} ${c.invoiced_total ?? '?'} vs agreed ${c.agreed_total}${c.difference ? ` — difference ${c.difference > 0 ? '+' : ''}${c.difference}` : ''}${c.issues.length ? ` · ${c.issues.length} issue(s)` : ''} — review it`);
      out.invoice = c;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 3. accept / reject / query the invoice (a person, never by itself)
export async function invoiceChecks(fileId: string) {
  return q(`select c.*, d.file_name, u.full_name decided_by_name from vendor_invoice_checks c left join jf_documents d on d.id = c.document_id
     left join users u on u.id = c.decided_by where c.job_file_id = $1 order by c.created_at desc`, [fileId]);
}
export async function invoiceDecision(actor: Actor, fileId: string, b: any) {
  if (!actor.fin.buyingView) throw forbidden('You need to see cost for this');
  const { loadFile } = await import('./jobfiles');
  await loadFile(actor, fileId);
  if (!isUuid(b.check_id)) throw notFound('Invoice check');
  const what = String(b.decision ?? '');
  if (!['accepted', 'rejected', 'queried'].includes(what)) throw bad('Accept, reject or query');
  const note = String(b.note ?? '').trim().slice(0, 500) || null;
  if (what !== 'accepted' && !note) throw bad('Say why');
  await tx(async (c) => {
    const x = await one('select * from vendor_invoice_checks where id = $1 and job_file_id = $2 for update', [b.check_id, fileId], c);
    if (!x) throw notFound('Invoice check');
    if (x.status !== 'pending' && x.status !== 'queried') throw new ApiError(409, 'DECIDED', 'Already decided');
    await c.query('update vendor_invoice_checks set status = $2, note = $3, decided_by = $4, decided_at = now() where id = $1', [x.id, what, note, actor.id]);
    const { jfEvent } = await import('./commercial');
    await jfEvent(c, actor, fileId, { kind: 'edit', title: `Vendor invoice ${what}`, field: 'Vendor invoice', old_value: `agreed ${x.currency} ${x.agreed_total}`,
      new_value: `invoiced ${x.currency} ${x.invoiced_total}${x.difference ? ` (${Number(x.difference) > 0 ? '+' : ''}${x.difference})` : ''}`, remarks: note });
  });
  return invoiceChecks(fileId);
}
