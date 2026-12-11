/**
 * Emails (Part D, templates and history from Part G1).
 *
 * Drafts: the system writes the email from a template — recipients, subject and text with the record's details —
 * and the user's own email program (Outlook, Gmail…) opens it to check and send. Nothing is sent from the server.
 * Kinds: vendor_request (to the agent / carrier — never the customer's name or prices), quotation (to the customer,
 * selling prices only), job_file (to the customer), case (old customer service cases).
 *
 * One subject per shipment: "[ENQ-IMP-26-00012] Shipment Enquiry – Shanghai to Jebel Ali". The Enquiry Ref tag is never
 * removed; the Shipping Ref, then the Job No., is added beside it. The words after the tags are fixed when the enquiry opens.
 *
 * History: every prepared email and every saved .eml / .msg file is listed on the shipment's Emails tab.
 */
import { partyFor, threadFor, threadOfEmail, Thread } from './threads';
import { randomUUID } from 'crypto';
import { Actor } from './auth';
import { ApiError, bad, Db, forbidden, getSetting, one, q, tx, notFound } from './db';
import { getVendorRequest, VR_SERVICES } from './vendorreqs';
import { getQuotation } from './quotations';
import { getJobFile, loadFile, event, canEdit } from './jobfiles';
import { getCase } from './cases';
import { fileStore } from './storage';
import { label, MODES, DIRECTIONS, detailText, detailRows } from '../lib/jobfileRules';
import { EMAIL_TEMPLATES, fillTemplate } from '../lib/templateRules';
import { partiesMissing } from '../lib/commercialRules';
import { pickEmailTemplate } from './templates';

export type Recipient = { name: string; email: string; role?: string | null; picked: boolean; place?: 'to' | 'cc'; side?: 'customer' | 'ours'; removable?: boolean };
export type Draft = { reminder_due?: boolean; file_notes?: string[]; upload_file_id?: string | null; kind: string; id: string; file_id?: string | null; recipients: Recipient[]; subject: string; body: string; note?: string; options?: [string, string][]; update?: string;
  template?: { key: string; name: string; source: string }; missing?: string[];
  /** 23 Nov: a file attached by itself when sent from Outlook (the quotation PDF; 27 Nov: the BL draft, href = its download) */ attach?: { name: string; href?: string };
  /** 23 Nov: parts of the text sent as an HTML table instead (the quotation's charges) */ blocks?: { text: string; html: string }[];
  /** point 8 (1 Dec): the customer's documents offered with a rate request — the person unticks what should not go */ files?: { id: string; name: string; doc_type: string }[];
  /** 4 Dec (point 10): a quotation's route options — which were revised, which go out */ route_options?: any[]; picked?: string[]; version_no?: number;
  /** 5 Dec: the missing details this email asks the customer for */ asked?: { key: string; label: string }[];
  /** 9 Dec: the conversation this email continues (its subject is kept), or null for a new one */ thread?: { with: string; subject: string; count: number } | null };

/**
 * Point 8: the shipment documents that came from the customer (attached to their emails, or saved as invoice / packing list /
 * MSDS / DG declaration / permit / photo). Never our own papers (quotation, rates, BL…). The originals stay on the shipment.
 */
const CUSTOMER_DOC_TYPES = ['commercial_invoice', 'packing_list', 'msds', 'sds', 'dg_declaration', 'permit', 'photo', 'certificate_of_origin'];
export async function customerDocs(fileId: string) {
  // 7 Dec (point 8): saved from the customer's emails now, not only by the background job half an hour later
  await (await import('./docsauto')).fetchCustomerFiles(fileId).catch(() => {});
  // 9 Dec (strict): only files the customer sent or we saved by hand — never an agent's file, our own sent files or a price paper
  // (a customer often sends our quotation back with their reply: it must never be offered to an agent)
  return (await q<{ id: string; name: string; doc_type: string; size: number }>(`select d.id, d.file_name name, d.doc_type, d.size_bytes::int size from jf_documents d left join email_messages e on e.id = d.email_id
     where d.job_file_id = $1 and d.deleted_at is null and d.replaced_at is null and coalesce(d.status, '') <> 'rejected'
       and coalesce(d.side, 'customer') <> 'vendor'
       and (e.id is null or (e.direction = 'in' and e.vendor_request_id is null and coalesce(e.party, 'customer') <> 'agent'))
       and (d.doc_type = any($2) or d.doc_type = 'email_attachment' or e.id is not null)
     order by d.created_at limit 30`, [fileId, CUSTOMER_DOC_TYPES])).filter((d) => !priceFile(d.name));
}

/** 9 Dec: a file whose name says it holds prices — a quotation (Q-1005), offer, proforma, rate sheet, tariff, cost sheet or price list. */
export function priceFile(name: string) {
  return /\b(quot(e|es|ation|ations)|offers?|pro ?forma|rates?|tariffs?|costs?|costing|prices?|pricing)\b|\bq ?\d{3,}\b/.test(String(name).toLowerCase().replace(/[_\-.]+/g, ' '));
}
/** Papers of the shipment itself (no prices of ours or the agents'): these may go to the customer even when an agent sent them. */
const SHIPMENT_DOCS = ['bill_of_lading', 'hbl', 'air_waybill', 'arrival_notice', 'delivery_order', 'prealert', 'certificate_of_origin', 'msds', 'sds',
  'dg_declaration', 'packing_list', 'commercial_invoice', 'permit', 'photo'];
const AGENT_KINDS = ['vendor_request', 'vendor_missing', 'clarify_vendor'];
const CUSTOMER_KINDS = ['quotation', 'clarify_customer', 'enquiry_missing', 'job_file'];
type Side = 'customer' | 'agent';

/**
 * 9 Dec (strict): our selling price never goes to an agent, and the agents' cost never to the customer.
 * Who an email goes to — by what it is and by every address on it (To and CC) — and one email never goes to both.
 */
async function sidesOf(b: any): Promise<{ sides: Set<Side>; fileId: string | null }> {
  const fileId = await draftFileId(b.kind, b.id);
  const sides = new Set<Side>(AGENT_KINDS.includes(b.kind) ? ['agent'] : CUSTOMER_KINDS.includes(b.kind) ? ['customer'] : []);
  if (b.kind === 'reply') {
    const e = await one('select party, vendor_request_id from email_messages where id = $1', [b.id]);
    if (e?.vendor_request_id || e?.party === 'agent') sides.add('agent'); else if (e?.party === 'customer') sides.add('customer');
  }
  const addrs = [...(Array.isArray(b.to) ? b.to : []), ...(Array.isArray(b.cc) ? b.cc : [])].map((x: unknown) => String(x).trim().toLowerCase()).filter((x) => EMAIL.test(x));
  if (!fileId || !addrs.length) return { sides, fileId };
  const agents = new Map<string, string>();   // 11 Dec: one agent per email — agents never see each other's addresses
  const ours = new Set((await q(`select lower(email) e from users where email is not null union select lower(ms_email) from outlook_connections where ms_email is not null`)).map((r: any) => r.e));
  for (const a of addrs.filter((x) => !ours.has(x))) {
    const { party: p, vendor_id } = await partyFor(fileId, [a]);
    if (p !== 'customer' && p !== 'agent') continue;
    if (p === 'agent' && vendor_id) {
      const other = [...agents].find(([v]) => v !== vendor_id);
      if (other) throw bad(`${other[1]} and ${a} are two different agents. Send each agent a separate email — agents never see each other's addresses or rates.`);
      agents.set(vendor_id, a);
    }
    const other: Side = p === 'agent' ? 'customer' : 'agent';
    if (sides.has(other))
      throw bad(`${a} is ${p === 'agent' ? 'an agent' : 'the customer'} on this enquiry. ${other === 'customer' ? 'This email is for the customer' : 'This email is for the agent'} — remove that address and send them a separate email (our selling price never goes to an agent, and the agent's cost never to the customer).`);
    sides.add(p);
  }
  return { sides, fileId };
}

/**
 * 11 Dec: before an email goes, its subject and text are checked against this shipment — an agent must not see our selling prices,
 * the customer's name (while asking rates) or another agent; the customer must not see an agent's name, cost or our margin.
 * Nothing is removed: the person sees what was found and sends anyway (checked) or corrects it.
 */
const RATE_STAGE = ['agent_rate_request', 'agent_reminder', 'liner_rate_request', 'target_rate_request', 'availability_followup'];
export function amountIn(text: string, amount: number) {
  if (!(amount >= 20)) return false;
  const two = amount.toFixed(2);
  const forms = new Set([two, two.replace(/\.00$/, ''), Number(two).toLocaleString('en-US', { minimumFractionDigits: 2 }), Number(two).toLocaleString('en-US', { maximumFractionDigits: 2 })]);
  return [...forms].some((f) => new RegExp(`(?<![\\d.,])${f.replace(/[.,]/g, (c) => '\\' + c)}(?![\\d]|[.,]\\d)`).test(text));
}
async function checkContent(b: any, sides: Set<Side>, fileId: string | null) {
  if (b.checked === true || !fileId || !sides.size) return;
  const text = `${b.subject ?? ''}\n${b.body ?? ''}`, low = text.toLowerCase();
  const has = (name: unknown) => { const n = String(name ?? '').trim().toLowerCase(); return n.length >= 4 && low.includes(n); };
  const warn: string[] = [];
  const f = await one('select f.id, c.name customer_name from job_files f join customers c on c.id = f.customer_id where f.id = $1', [fileId]);
  const agents = await q(`select distinct v.id, v.name, v.email from vendor_requests r join vendors v on v.id = r.vendor_id where r.job_file_id = $1`, [fileId]);
  if (sides.has('agent')) {
    const sells = await q(`select x.quote_no, x.currency, sum(l.quantity * l.sell_rate) total from quotations x join quotation_lines l on l.quotation_id = x.id
      where x.job_file_id = $1 and x.deleted_at is null and not l.optional group by x.id`, [fileId]);
    for (const x of sells)
      if (amountIn(text, Number(x.total)) || amountIn(text, Math.round(Number(x.total))))
        warn.push(`Our selling price to the customer (${x.currency} ${Number(x.total).toLocaleString('en-US', { maximumFractionDigits: 2 })}, quotation ${x.quote_no}) is in the email.`);
    for (const x of sells) if (x.quote_no && low.includes(String(x.quote_no).toLowerCase())) warn.push(`Our quotation number ${x.quote_no} is in the email.`);
    if (/\b(selling (price|rate)|our margin|margin|profit|mark-?up)\b/i.test(text)) warn.push('It mentions our selling price, margin or profit.');
    if ((RATE_STAGE.includes(b.update) || b.kind === 'clarify_vendor' || b.kind === 'vendor_missing') && has(f?.customer_name))
      warn.push(`The customer's name "${f.customer_name}" is in an email to an agent.`);
    const to = new Set([...(b.to ?? []), ...(b.cc ?? [])].map((x: unknown) => String(x).toLowerCase()));
    const mine = b.kind === 'vendor_request' || b.kind === 'vendor_missing'
      ? (await one('select vendor_id from vendor_requests where id = $1', [b.id]))?.vendor_id : null;
    for (const a of agents) if (a.id !== mine && !to.has(String(a.email ?? '').toLowerCase()) && has(a.name)) warn.push(`Another agent's name "${a.name}" is in the email.`);
  }
  if (sides.has('customer')) {
    const costs = await q(`select r.request_no, r.quoted_cost, r.currency, v.name from vendor_requests r join vendors v on v.id = r.vendor_id
      where r.job_file_id = $1 and r.quoted_cost is not null and r.status <> 'cancelled'`, [fileId]);
    for (const x of costs) if (amountIn(text, Number(x.quoted_cost))) warn.push(`An agent's cost (${x.currency} ${Number(x.quoted_cost).toLocaleString('en-US', { maximumFractionDigits: 2 })} from ${x.name}) is in the email.`);
    if (b.update !== 'shipment_update:booking_confirmed_agent')
      for (const a of agents) if (has(a.name) || (a.email && low.includes(String(a.email).toLowerCase()))) warn.push(`The agent "${a.name}" is named in an email to the customer.`);
    if (/\b(buying (price|rate)|cost price|our cost|margin|profit|mark-?up)\b/i.test(text)) warn.push('It mentions our cost, margin or profit.');
    if (/\bVR-\d{3,}/i.test(text)) warn.push('Our internal agent request number (VR-…) is in the email.');
  }
  if (warn.length) throw new ApiError(409, 'CHECK_EMAIL', 'Please check this email before it goes', { warnings: [...new Set(warn)] });
}

/** A stored file that may not go to these people: the reason, or null. */
function blockedFile(doc: { file_name: string; doc_type?: string | null; side?: string | null; from_agent?: boolean | null }, sides: Set<Side>) {
  if (sides.has('agent') && priceFile(doc.file_name))
    return `"${doc.file_name}" looks like a quotation or price paper — it can't be sent to an agent (it may show our selling price). Untick it.`;
  const agentFile = doc.side === 'vendor' || !!doc.from_agent;
  if (sides.has('customer') && agentFile && (!SHIPMENT_DOCS.includes(String(doc.doc_type)) || priceFile(doc.file_name)))
    return `"${doc.file_name}" came from an agent and may show their cost — it can't be sent to the customer. Untick it.`;
  return null;
}
const DOC_COLS = `d.storage_path, d.file_name, d.mime_type, d.doc_type, d.side,
  (select e.vendor_request_id is not null or e.party = 'agent' from email_messages e where e.id = d.email_id) from_agent`;
/** 7 Dec (point 8): the customer's emails whose files could not all be saved — said before sending, never left out silently. */
export async function fileWarnings(fileId: string) {
  const rows = await q(`select e.subject, e.sent_at, e.attachment_notes, (select count(*)::int from jf_documents d where d.email_id = e.id and d.deleted_at is null) saved
      from email_messages e where e.job_file_id = $1 and e.direction = 'in' and e.vendor_request_id is null and coalesce(e.attachment_count, 0) > 0
        and exists (select 1 from shipment_reminders r where r.job_file_id = e.job_file_id and r.kind = 'docs_' || e.id) order by e.created_at`, [fileId]);
  const out: string[] = [];
  for (const r of rows) {
    const what = `the customer's email "${String(r.subject ?? '').slice(0, 60)}" (${D(r.sent_at) ?? ''})`;
    const sk: any[] = Array.isArray(r.attachment_notes) ? r.attachment_notes : [];
    if (sk.length) out.push(`Not attached from ${what}: ${sk.map((x) => `${x.name} — ${x.why}`).join('; ')}. Add it with "Add files" if it is needed.`);
    else if (!r.saved) out.push(`The files of ${what} could not be saved. Open the email and add them with "Add files" if they are needed.`);
  }
  return out;
}
/** The job file an email draft belongs to (for files added by hand in the composer). */
async function draftFileId(kind: string, id: string): Promise<string | null> {
  if (['job_file', 'enquiry_missing'].includes(kind)) return id;
  if (kind === 'quotation') return (await one('select job_file_id from quotations where id = $1', [id]))?.job_file_id ?? null;
  if (['clarify_customer', 'clarify_vendor'].includes(kind)) return (await one('select job_file_id from scope_issues where id = $1', [id]))?.job_file_id ?? null;
  if (['vendor_request', 'vendor_missing'].includes(kind)) return (await one('select job_file_id from vendor_requests where id = $1', [id]))?.job_file_id ?? null;
  if (kind === 'reply') return (await one('select job_file_id from email_messages where id = $1', [id]))?.job_file_id ?? null;
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 7 Dec (points 4 and 6): the people who own an enquiry — its Salesman and Coordinator — copied on the emails that go out about it
 * (the customer's acknowledgement, the agents' rate requests), so they see every message. The person sending is not copied to
 * themselves. Each address once.
 */
export async function ownersCc(fileId: string, actorId: string | null): Promise<Recipient[]> {
  const rows = await q(`select u.id, u.full_name, lower(u.email) email, case when u.id = f.salesman_id then 'Salesman' else 'Coordinator' end role
      from job_files f join users u on u.id in (f.salesman_id, f.coordinator_id)
     where f.id = $1 and u.is_active and u.deleted_at is null and u.email is not null order by (u.id = f.salesman_id) desc`, [fileId]);
  const out: Recipient[] = [];
  for (const r of rows) if (r.id !== actorId && EMAIL.test(r.email) && !out.some((x) => x.email === r.email))
    out.push({ name: r.full_name, email: r.email, role: `${r.role} — owner of this enquiry`, picked: true, place: 'cc', side: 'ours' });
  return out;
}
/** Add CC people not already in the list (by address, any place). */
export const withCc = (list: Recipient[], more: Recipient[]) => [...list, ...more.filter((m) => !list.some((x) => x.email.toLowerCase() === m.email.toLowerCase()))];
const UUID = /^[0-9a-f-]{36}$/i;
const D = (v: any) => {
  if (!v) return null;
  const s = v instanceof Date ? v.toISOString() : String(v);
  const d = new Date(s.length === 10 ? s + 'T00:00:00Z' : s);
  return isNaN(+d) ? null : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai' });
};
/** The shipment's number for outside people: the Job No. once given, otherwise the Shipping Ref, otherwise the Enquiry Ref. */
const refOf = (x: any): { label: string; no: string } | null => x?.job_no ? { label: 'Job', no: x.job_no } : x?.shipping_ref ? { label: 'Ref.', no: x.shipping_ref }
  : x?.enquiry_ref ? { label: 'Ref.', no: x.enquiry_ref } : null;
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** 23 Nov: the email text as simple HTML (paragraphs, line breaks); a block still there unchanged becomes its table. */
export function toHtml(body: string, blocks: { text: string; html: string }[] = []) {
  // 7 Dec: spaces at line ends, Windows line breaks and extra blank lines (Outlook / the browser add them) do not stop the table
  const norm = (t: string) => t.replace(/\r/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  let rest = norm(body), out = '';
  const b = blocks.map((x) => ({ ...x, text: norm(x.text) })).find((x) => x.text && rest.includes(x.text));
  // 11 Dec: a block of two or more "Label: value" lines (shipment details, shipper / consignee…) goes as a neat two-column table
  const KV = /^(?:[-•]\s*)?([A-Za-z][^:\n]{0,40}):\s+(\S.*)$/;
  const kv = (p: string) => { const ls = p.split('\n').map((l) => l.trim()).filter(Boolean); return ls.length >= 2 && ls.every((l) => KV.test(l) && !/https?:\/\//.test(l)) ? ls : null; };
  const kvTable = (ls: string[]) => `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 12px;font-family:Arial,sans-serif;font-size:13px;width:100%;max-width:480px">`
    + ls.map((l, i) => { const [, k, v] = l.match(KV)!; return `<tr style="background:${i % 2 ? '#f6f8fb' : '#ffffff'}"><td style="padding:5px 12px 5px 8px;color:#4b5563;white-space:nowrap;vertical-align:top;border-bottom:1px solid #edf2f7">${esc(k)}</td><td style="padding:5px 8px;color:#111827;font-weight:600;vertical-align:top;border-bottom:1px solid #edf2f7">${esc(v)}</td></tr>`; }).join('') + `</table>`;
  const para = (t: string) => t.split(/\n{2,}/).map((p) => { const t2 = p.trim(); if (!t2) return ''; const k = kv(t2);
    return k ? kvTable(k) : `<p style="margin:0 0 12px">${esc(t2).replace(/\n/g, '<br>')}</p>`; }).join('');
  if (b) {
    const i = rest.indexOf(b.text);
    // the table has its own heading row and total: a "Charges:" line just above and a "Total …" line just below go
    const before = rest.slice(0, i).replace(/\n?[ \t]*Charges:?[ \t]*\n?$/i, '\n');
    const after = rest.slice(i + b.text.length).replace(/^[ \t]*\n?[ \t]*Total\b[^\n]*(\n|$)/i, '\n');
    out = para(before) + b.html + para(after);
  }
  else out = para(rest);
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.45;color:#1a202c">${out}</div>`;
}
const money = (v: any, cur: string) => `${cur} ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "Label: value" lines, skipping empty values. */
const facts = (rows: [string, unknown][]) => rows.filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
const routeOf = (f: any) => {
  // 11 Dec: a place said twice ("Ningbo, China" then the port "Ningbo") is said once
  const same = (a: string, b: string) => { const x = a.toLowerCase().trim(), y = b.toLowerCase().trim(); return x === y || x.startsWith(y + ',') || y.startsWith(x + ','); };
  return [f.origin, f.port_of_loading, f.port_of_discharge, f.destination].filter(Boolean).map(String)
    .filter((v, i, a) => !a.slice(0, i).some((w) => same(w, v))).join(' → ');
};

/**
 * The shipment's one email subject. Tags: the Enquiry Ref always, then the Job No. (or, before handover, the Shipping Ref).
 * The words: Enquiry → Booking (customer confirmed) → Update (handed over), then the route fixed when the enquiry opened.
 */
export function threadSubject(f: any): string {
  const second = f.job_no && f.job_no !== f.enquiry_ref ? f.job_no : f.shipping_ref;
  const tags = [f.enquiry_ref, second].filter(Boolean).map((t) => `[${t}]`).join(' ');
  const title = f.job_no && f.status !== 'enquiry' ? 'Shipment Update' : f.shipping_ref ? 'Shipment Booking' : 'Shipment Enquiry';
  const topic = f.email_topic || [f.origin || f.port_of_loading, f.destination || f.port_of_discharge].filter(Boolean).join(' to ') || null;
  return `${tags} ${title}${topic ? ` – ${topic}` : ''}`.trim();
}

async function signature(actor: Actor) {
  const me = await one('select full_name, email, mobile from users where id = $1', [actor.id]);
  const co: Record<string, string> = {};
  for (const k of ['company_name', 'company_phone', 'company_email']) co[k] = String(await getSetting(k, ''));
  // point 4: with a signature picture (it goes under the email), only "Thanks and Regards," — no second name card
  if (await one('select 1 from user_signatures where user_id = $1', [actor.id])) return 'Thanks and Regards,';
  return ['Thanks and Regards,', me?.full_name ?? actor.full_name, co.company_name, [co.company_phone && `Tel: ${co.company_phone}`, me?.mobile && `Mobile: ${me.mobile}`].filter(Boolean).join(' · '),
    me?.email && !String(me.email).endsWith('.local') ? me.email : co.company_email].filter(Boolean).join('\n');
}

/** The customer's To / CC (migration 033): see emailpeople.ts — contacts, the shipment's people, our team in CC. */
async function customerRecipients(actor: Actor, customerId: string, fileId?: string | null, extra?: string | null): Promise<Recipient[]> {
  const { customerPeople } = await import('./emailpeople');
  return customerPeople(actor, customerId, fileId, extra);
}
const dear = (r: Recipient[], fallback: string) => {
  const p = r.filter((x) => x.picked && x.place !== 'cc' && x.side !== 'ours' && x.name && !x.name.includes('@') && x.role !== 'Main email' && x.name !== 'Contact on this case');
  return `Dear ${p.length === 1 ? p[0].name.split(' ')[0] : fallback},`;
};

/** A shipment with the names the templates need. */
async function shipment(id: string, db?: Db) {
  return one(`select f.*, c.name customer_name, sm.full_name salesman_name, co.full_name coordinator_name from job_files f
    left join customers c on c.id = f.customer_id left join users sm on sm.id = f.salesman_id left join users co on co.id = f.coordinator_id where f.id = $1`, [id], db);
}
/**
 * Point 3: our agent's contact for the customer (and their supplier) to coordinate the collection — name, person, email, phone.
 * Only for an agent (not a shipping line or airline), and never a price.
 */
async function agentContact(f: any) {
  const a = await one(`select v.name, v.vendor_type, coalesce(t.contact_person, v.contact_person) person, coalesce(t.email, v.email) email, coalesce(t.phone, v.contact_number) phone
     from vendor_requests r join vendors v on v.id = r.vendor_id left join vendor_teams t on t.id = r.team_id where r.id = $1`, [f.booking_vendor_request_id ?? null]);
  if (!a || !['overseas_agent', 'freight_agent'].includes(String(a.vendor_type))) return '';
  const who = [a.person, a.email, a.phone].filter(Boolean).join(', ');
  return `\n\nFor the cargo collection, our ${f.direction === 'export' ? 'destination' : 'origin'} agent is ${a.name}${who ? ` (${who})` : ''}. Please share these details with your ${f.direction === 'export' ? 'consignee' : 'supplier'} for coordination.`;
}

/** Placeholder values every email about a shipment can use. `forVendor` leaves out what agents must not see. */
/**
 * Point 9 (1 Dec): a long cargo description goes to vendors shortened by the AI — commodity, packing, sizes, weight, quantity and DG
 * kept, the rest dropped. Made once per description (kept on the shipment); the customer emails keep the full text.
 */
const SHORT_TOOL = { name: 'short_cargo', description: 'The short cargo description for an agent.', input_schema: { type: 'object', properties: {
  text: { type: 'string', description: 'At most 200 characters.' } }, required: ['text'] } };
export async function cargoForVendor(f: { id: string; cargo_description?: string | null }) {
  const full = String(f.cargo_description ?? '').trim();
  if (full.length <= 200) return full || null;
  const kept = await one('select cargo_short, cargo_short_of from job_files where id = $1', [f.id]);
  if (kept?.cargo_short && kept.cargo_short_of === full) return kept.cargo_short;
  const { aiConfig, askWithTool } = await import('./ai');
  if (!aiConfig().ready) return full;
  try {
    const { input } = await askWithTool(`Shorten a cargo description for a freight agent's rate request. Keep every detail they need to quote: commodity, packing, number of packages, sizes, weight, volume, DG class / UN number, temperature, stackable, value only if insurance. Drop greetings, repeats, sentences about the customer and anything not about the cargo. Never add anything. At most 200 characters, plain text.`,
      full, SHORT_TOOL as any, 300, 20000);
    const t = String(input?.text ?? '').trim().slice(0, 240);
    if (!t) return full;
    await q('update job_files set cargo_short = $2, cargo_short_of = $3 where id = $1', [f.id, t, full]);
    return t;
  } catch { return full; }                                     // never block the email: the full text goes
}

/**
 * 7 Dec (point 7): everything an agent needs to quote, from wherever it is kept on the enquiry — mode, Incoterm, ports, addresses,
 * commodity, DG, every package line with its sizes and weight, totals (weight, CBM, chargeable weight), containers, special
 * handling (the checklist answers and remarks) and the services we need. Empty items are left out. Never a price or the customer.
 */
export async function vendorShipmentText(f: any) {
  const air = f.mode === 'air', sea = String(f.mode ?? '').startsWith('sea');
  const lines = await q(`select package_type, package_other, pieces, length, width, height, dim_unit, weight_kg, cbm from job_file_cargo_lines
    where job_file_id = $1 and removed_at is null order by line_no`, [f.id]);
  const conts = await q(`select size_type, count(*)::int n from job_file_containers where job_file_id = $1 and deleted_at is null group by size_type order by size_type`, [f.id]);
  const checks = await q('select id, label from enquiry_checks').catch(() => [] as any[]);
  const ans = (re: RegExp) => { const c = checks.find((x: any) => re.test(x.label)); return c ? f.enquiry_details?.[c.id] ?? null : null; };
  const dg = ans(/hazard|\bdg\b/i);
  const n = (v: unknown, d = 2) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
  const pkgs = lines.length ? lines.reduce((t: number, l: any) => t + Number(l.pieces), 0) : f.packages;
  const types = [...new Set(lines.map((l: any) => (l.package_type === 'Other' ? l.package_other : l.package_type)).filter(Boolean))].join(', ');
  const weight = lines.length ? lines.reduce((t: number, l: any) => t + Number(l.weight_kg), 0) : f.gross_weight_kg;
  const cbm = lines.length ? lines.reduce((t: number, l: any) => t + Number(l.cbm), 0) : f.volume_cbm;
  const dims = lines.map((l: any, i: number) => `  ${i + 1}. ${l.pieces} × ${l.package_type === 'Other' ? l.package_other : l.package_type}, ${n(l.length)} × ${n(l.width)} × ${n(l.height)} ${l.dim_unit} each, ${n(l.weight_kg)} kg in total, ${n(l.cbm, 3)} CBM`);
  const services = [f.job_type !== 'clearance_delivery' && (air ? 'Air freight' : sea ? 'Ocean freight' : 'Freight'), f.pickup_address && 'Pickup at origin',
    f.needs_clearance && (f.direction === 'export' ? 'Export customs clearance' : 'Import customs clearance'), f.needs_transport && 'Delivery to the door'].filter(Boolean).join(', ');
  // the checklist answers other than DG, cargo ready and HS codes (those are shown on their own)
  const other = checks.filter((c: any) => !/hazard|\bdg\b|ready|hs\s*code/i.test(c.label) && f.enquiry_details?.[c.id]).map((c: any) => `${c.label}: ${f.enquiry_details[c.id]}`);
  return facts([
    ['Our ref.', [f.enquiry_ref, f.job_no ?? f.shipping_ref].filter(Boolean).join(' / ')],
    ['Shipment', `${label(DIRECTIONS, f.direction)} · ${label(MODES, f.mode)}`], ['Incoterm', f.incoterm],
    [air ? 'Airport of departure' : 'Port of loading', [f.port_of_loading, f.pol_code && `(${f.pol_code})`].filter(Boolean).join(' ') || f.origin],
    [air ? 'Airport of arrival' : 'Port of discharge', [f.port_of_discharge, f.pod_code && `(${f.pod_code})`].filter(Boolean).join(' ') || f.destination],
    ['Pickup address', f.pickup_address], ['Handover place', f.named_place], ['Delivery address', f.delivery_address],
    ['Commodity', await cargoForVendor(f)], ['HS code', ans(/hs\s*code/i)],   // a long text shortened by the AI (point 9); the sizes are below in full
    ['Cargo type', dg === 'no' ? 'General cargo (non-DG)' : dg === 'yes' ? 'Dangerous goods (DG) — MSDS / UN number to follow' : null],
    ['Containers', conts.map((k: any) => `${k.n} x ${k.size_type}`).join(', ')],
    ['Packages', pkgs ? `${pkgs}${types ? ` ${types}` : ''}` : null],
    ['Gross weight', Number(weight) > 0 ? `${n(weight)} kg` : null], ['Total volume', Number(cbm) > 0 ? `${n(cbm, 3)} CBM` : null],
    ['Chargeable weight', air && Number(f.chargeable_weight_kg) > 0 ? `${n(f.chargeable_weight_kg)} kg` : null],
    ['Cargo ready', ans(/ready/i) ? D(ans(/ready/i)) : f.cargo_ready_confirmed ? 'Ready now' : null],
    ['Services needed', services], ['Special handling', other.join('; ') || null], ['Remarks', f.remarks],
  ]) + (dims.length ? `\nPackage dimensions:\n${dims.join('\n')}` : '');
}

async function shipmentVals(f: any, forVendor: boolean) {
  const conts = await q(`select size_type, count(*) n from job_file_containers where job_file_id = $1 and deleted_at is null group by size_type order by size_type`, [f.id]);
  const air = f.mode === 'air';
  const cargo = [forVendor ? await cargoForVendor(f) : f.cargo_description, f.packages && `${f.packages} pkgs`, f.gross_weight_kg && `${Number(f.gross_weight_kg).toLocaleString()} kg`, f.volume_cbm && `${f.volume_cbm} CBM`].filter(Boolean).join(' · ');
  const details = facts([
    ['Our ref.', [f.enquiry_ref, f.job_no ?? f.shipping_ref].filter(Boolean).join(' / ')], ...(forVendor ? [] : [['Your reference', f.customer_reference] as [string, unknown]]),
    ['Shipment', `${label(DIRECTIONS, f.direction)} · ${label(MODES, f.mode)}`], ['Route', routeOf(f)], ['Incoterm', f.incoterm],
    ['Containers', conts.map((k) => `${k.n} x ${k.size_type}`).join(', ')], ['Cargo', cargo],
    [air ? 'Airline / flight' : 'Carrier / vessel', [f.carrier, f.vessel_flight, f.voyage && `voy. ${f.voyage}`].filter(Boolean).join(' · ')],
    ['Booking no.', f.booking_reference], [air ? 'MAWB / HAWB' : 'BL no.', [f.mbl_mawb, f.hbl_hawb].filter(Boolean).join(' / ')],
    [f.atd ? 'Departed' : 'ETD', D(f.atd ?? f.etd)], [f.ata ? 'Arrived' : 'ETA', D(f.ata ?? f.eta)],
  ]);
  return {
    ThreadSubject: threadSubject(f), EnquiryReference: f.enquiry_ref, ShippingReference: f.shipping_ref,
    OperationalJobNumber: f.job_no && f.status !== 'enquiry' ? f.job_no : null,
    ...(forVendor ? {} : { CustomerName: f.customer_name, CustomerReference: f.customer_reference, SalesmanName: f.salesman_name }),
    CoordinatorName: f.coordinator_name, Origin: f.origin ?? f.port_of_loading, Destination: f.destination ?? f.port_of_discharge,
    ShipmentMode: label(MODES, f.mode), CargoDetails: cargo, BookingReference: f.booking_reference, VesselName: f.vessel_flight, VoyageNumber: f.voyage,
    ETD: D(f.etd), ETA: D(f.eta), BLNumber: f.mbl_mawb ?? f.hbl_hawb,
    // 7 Dec (point 7): an agent gets every cargo detail and dimension, not the short cargo line
    ShipmentDetails: forVendor && !f.booking_reference ? await vendorShipmentText(f) : details,
    BLRelease: f.bl_release_method ? `${(await import('./blrelease')).releaseName(f.bl_release_method)}${f.bl_release_note ? ` (${f.bl_release_note})` : ''}` : null,
  } as Record<string, string | null>;
}
/** Fill a template; returns the draft fields. */
async function fromTemplate(key: string, f: any | null, vals: Record<string, string | null | undefined>) {
  const t = await pickEmailTemplate(key, { division: f?.division ?? null, mode: f?.mode ?? null, customer_id: f?.customer_id ?? null });
  const s = fillTemplate(t.subject, vals), b = fillTemplate(t.body, vals);
  return { subject: s.text.replace(/\s+/g, ' ').trim(), body: b.text, missing: [...new Set([...s.missing, ...b.missing])],
    template: { key, name: t.name, source: t.source } };
}
const optionsFor = (ctx: string) => EMAIL_TEMPLATES.filter((t) => t[2] === ctx).map(([k, n]) => [k, n] as [string, string]);

// ------------------------------------------------------------ vendor request
async function vendorDraft(actor: Actor, id: string, key?: string): Promise<Draft> {
  const r = await getVendorRequest(actor, id);
  if (!r.can.update) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send agent requests');
  const f = r.job_file_id ? await shipment(r.job_file_id) : null;
  // migration 038: the vendor's team for this request (Sea FCL team…) gets the email, its other addresses in CC
  const vendorTo: Recipient[] = r.team_email && EMAIL.test(r.team_email)
    ? [{ name: r.team_contact || `${r.vendor_name} – ${r.team_name}`, email: r.team_email, role: `${r.vendor_name} – ${r.team_name}`, picked: true, place: 'to' },
      ...String(r.team_cc ?? '').split(/[,;\s]+/).filter((e: string) => EMAIL.test(e)).map((e: string) => ({ name: e, email: e, role: `${r.vendor_name} – ${r.team_name}`, picked: true, place: 'cc' as const }))]
    : r.vendor_email && EMAIL.test(r.vendor_email) ? [{ name: r.vendor_contact || r.vendor_name, email: r.vendor_email, role: r.vendor_name, picked: true }] : [];
  // 7 Dec (point 6): the enquiry's Salesman and Coordinator copied, so they follow every agent email (they can untick it)
  const recipients = r.job_file_id ? withCc(vendorTo, await ownersCc(r.job_file_id, actor.id)) : vendorTo;
  if (r.team_email) r.vendor_contact = r.team_contact || null;           // "Dear <team contact>" or "Dear <vendor> team"
  const note = vendorTo.length ? undefined : `${r.vendor_name} has no email saved. Add it under Agents, or type the address in your email program.`;
  const templated = ['rate', 'booking'].includes(r.service) && f;
  let reminder: { no: number; due: boolean } | null = null;
  if (templated) {
    const options = optionsFor('vendor');
    if (!options.some(([k]) => k === key))
      key = r.service === 'booking' ? 'booking_instruction' : ['shipping_line', 'airline'].includes(r.vendor_type) ? 'liner_rate_request' : 'agent_rate_request';
    // Part G2: the exact route option this request is for, in the subject (decision D2) and the details
    const opt = r.route_id ? await one('select * from enquiry_routes where id = $1', [r.route_id]) : null;
    const many = opt ? (await one('select count(*)::int n from enquiry_routes where job_file_id = $1 and removed_at is null', [f.id])).n > 1 : false;
    const { routeLabel } = await import('../lib/routingRules');
    const optText = opt ? facts([['Route option', `Option ${opt.option_no}`], ['Origin', [opt.origin_city, opt.origin_country].filter(Boolean).join(', ')], ['Port of loading', opt.pol],
      ['Port of discharge', opt.pod], ['Destination', [opt.destination_city, opt.destination_country].filter(Boolean).join(', ')], ['Final delivery', opt.final_delivery],
      ['Cargo', [opt.cargo_description, opt.packages && `${opt.packages} pkgs`, opt.gross_weight_kg && `${Number(opt.gross_weight_kg).toLocaleString()} kg`, opt.volume_cbm && `${opt.volume_cbm} CBM`].filter(Boolean).join(' · ')]]) : '';
    const bl = await one('select bl_no, correction_notes from bl_drafts where job_file_id = $1 order by version desc limit 1', [f.id]);
    // 8 Dec (point 2): a person may send a reminder at any time; only the due one moves the automatic 2h / 3h sequence on
    reminder = key === 'agent_reminder' ? await (await import('./chase')).reminderFor(r.id) : null;
    const vals = { ...(await shipmentVals(f, true)), VendorName: r.vendor_name, RequestNumber: r.request_no, ReminderNumber: reminder ? String(reminder.no) : null,
      // 9 Dec: each agent's conversation has its own subject from the start — the shipment's, plus our ref. of THIS rate request
      ThreadSubject: threadSubject(f) + (many && opt ? ` – ${routeLabel(opt)}` : '') + ` – Our ref. ${r.request_no}`,
      RequestDetails: [many && optText ? `Please quote for this option only:\n${optText}` : null, `Request: ${String(r.description ?? '').replace(/\s*\n\s*/g, ' · ')}\nRequest no.: ${r.request_no}`].filter(Boolean).join('\n\n'),
      RouteOption: opt ? routeLabel(opt) : null, CorrectionNotes: bl?.correction_notes ?? null, BLNumber: bl?.bl_no ?? f.mbl_mawb ?? f.hbl_hawb,
      NeededBy: r.needed_by ? `We need your ${r.service === 'rate' ? 'rate' : 'reply'} by ${D(r.needed_by)}.` : '',
      // 27 Nov (booking): what the customer confirmed, at which rate, and the parties (empty ones are flagged before sending)
      ...(r.service === 'booking' ? await (async () => {
        const rate = r.rate_request_id ? await one(`select r.request_no, r.quoted_cost, r.currency, r.carrier, r.routing, r.vendor_reference, o.option_no, o.pol, o.pod, o.origin_city, o.destination_city, o.label
          from vendor_requests r left join enquiry_routes o on o.id = r.route_id where r.id = $1`, [r.rate_request_id]) : null;
        const p = await one(`select f.shipper, f.consignee, f.notify_party, c.name customer_name, c.address customer_address from job_files f join customers c on c.id = f.customer_id where f.id = $1`, [f.id]);
        const bk = await one(`select answers from ai_suggestions where job_file_id = $1 and kind = 'booking' and status in ('open', 'applied') order by created_at desc limit 1`, [f.id]);
        const { bookingChecks, bookingContext } = await import('./bookingreader');
        const qs = bk ? bookingChecks(await bookingContext(await one('select * from job_files where id = $1', [f.id])), bk.answers) : [];
        return {
          BookingQuestions: qs.length ? qs.map((x) => `- ${x}`).join('\n') : null,
          BookedOption: rate ? [rate.option_no ? routeLabel(rate) : null, [rate.carrier, rate.routing].filter(Boolean).join(', ') || null,
            `your rate ${rate.vendor_reference ? `${rate.vendor_reference} / ` : ''}our ref. ${rate.request_no}${actor.fin.buyingView && rate.quoted_cost ? ` — ${money(rate.quoted_cost, rate.currency || 'USD')}` : ''}`].filter(Boolean).join(' · ') : null,
          Shipper: p?.shipper || null, Consignee: p?.consignee || [p?.customer_name, p?.customer_address].filter(Boolean).join(', ') || null, NotifyParty: p?.notify_party || null,
        };
      })() : {}),
      // point 11 (1 Dec): the rate worked out from the vendor's own rate (Negotiate on the quotation) — never the customer's selling target
      TargetRate: r.target_cost && actor.fin.buyingView ? `a rate of ${money(r.target_cost, r.target_currency || r.currency || 'USD')}` : '[the rate you need]',
      // 26 Nov: the rate we are booking on, as the vendor quoted it (their own figure; only people who see cost get the amount)
      AgreedRate: `Your quotation: ${[r.vendor_reference && `ref. ${r.vendor_reference}`, `our request ${r.request_no}`, r.carrier, r.routing,
        actor.fin.buyingView && r.quoted_cost ? `${money(r.quoted_cost, r.currency || 'USD')}` : null, r.rate_valid_until && `valid until ${D(r.rate_valid_until)}`].filter(Boolean).join(' · ')}`,
      Greeting: `Dear ${r.vendor_contact ? r.vendor_contact.split(' ')[0] : `${r.vendor_name} team`},`, Signature: await signature(actor) };
    const t = await fromTemplate(key!, f, vals);
    const warn = key === 'target_rate_request' && !r.target_cost ? 'Work out the rate to ask for first: "Negotiate" on the quotation. The customer\'s target has our margin in it — never send it to the agent.' : undefined;
    const files = r.service === 'rate' && f ? await customerDocs(f.id) : [];
    const fileNotes = r.service === 'rate' && f ? await fileWarnings(f.id) : [];
    return { kind: 'vendor_request', id, recipients, ...t, note: note ?? warn, options, update: key, ...(files.length ? { files } : {}), ...(fileNotes.length ? { file_notes: fileNotes } : {}),
      ...(reminder ? { reminder_due: reminder.due } : {}) };
  }
  // other services (trucking, customs, storage…) keep the plain request
  const rate = r.service === 'rate';
  const rr = refOf(r);
  const subject = `${VR_SERVICES[r.service]} request – ${rr ? `${rr.label} ${rr.no} – ` : ''}Our ref. ${r.request_no}`;
  const body = [
    `Dear ${r.vendor_contact ? r.vendor_contact.split(' ')[0] : `${r.vendor_name} team`},`, '',
    rate ? 'Please share your best rates for the below shipment:' : `Please arrange the below ${VR_SERVICES[r.service].toLowerCase()}:`, '',
    r.description, '', facts([['Job No.', r.job_no]]), '',
    // point 21: the transporter gets the transport cost we agreed (cost side of the quotation) — never our selling or margin
    ...(r.service === 'trucking' && r.job_file_id && actor.fin.buyingView ? await (async () => {
      const t = await (await import('./handover')).agreedTransportCost(r.job_file_id);
      return t ? [`Agreed rate: ${money(String(t.amount), t.currency)} (${t.lines.join(', ')}), as agreed.`, ''] : []; })() : []),
    'Kindly confirm with your reference number.', r.needed_by ? `Needed by ${D(r.needed_by)}.` : '',
    `Please quote our reference ${r.request_no} in your reply.`, '', await signature(actor),
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  return { kind: 'vendor_request', id, recipients, subject, body, note };
}

// ------------------------------------------------------------ quotation (selling only)
async function quotationDraft(actor: Actor, id: string, key?: string, pick?: string): Promise<Draft> {
  if (!actor.fin.sellingView) throw new ApiError(403, 'FORBIDDEN', 'You need to see selling prices to send a quotation');
  const d: any = await getQuotation(actor, id);
  const { customerView, totalsText, ratesText, sectionsOf } = await import('../lib/quoteView');
  // point 13: each total rounded to the nearest whole number, no rounding line; 4 Dec (point 9): each line in its own currency, a total per currency
  const view = customerView(d.lines, d.currency);
  const T = (route?: string | null) => { const t = view.totals(route); return d.show_consolidated === false ? { ...t, consolidated: null } : t; };
  d.lines = view.lines;
  // 4 Dec (point 10): a revised quotation goes with the option(s) worked on, unless the person ticks others
  const { sendableOptions } = await import('./quotations');
  const sendable = (d.options ?? []).length > 1 ? await sendableOptions(actor, id, pick) : null;
  const allOpts: any[] = d.options ?? [];
  d.options = allOpts.filter((o: any) => !sendable || sendable.picked.includes(o.id)).map((o: any) => ({ ...o, revised: !!sendable?.options.find((x) => x.id === o.id)?.revised }));
  if (!d.can.email) throw new ApiError(409, 'QUOTE_NOT_READY', d.status === 'expired' ? 'The validity of this quotation has ended. Revise it to give a new validity date, then send it.'
    : 'Only an approved quotation that has not expired can go to the customer.');
  const recipients = await customerRecipients(actor, d.customer_id, d.job_file_id ?? null);
  const cur = d.currency;
  const options = optionsFor('quotation');
  if (!options.some(([k]) => k === key)) key = d.version_no > 1 ? 'quotation_revision' : 'quotation_submission';
  const f = d.job_file_id ? await shipment(d.job_file_id) : null;
  const base = f ? await shipmentVals(f, false) : {
    ThreadSubject: `Quotation ${d.quote_no}${[d.origin, d.destination].filter(Boolean).length ? ` – ${[d.origin, d.destination].filter(Boolean).join(' to ')}` : ''}`,
    CustomerName: d.customer_name, CustomerReference: d.enquiry_reference, Origin: d.origin, Destination: d.destination,
    CargoDetails: d.cargo_description, ShipmentDetails: facts([['Route', [d.origin, d.destination].filter(Boolean).join(' to ')], ['Cargo', d.cargo_description]]) };
  // 23 Nov: one clean line per charge in the text; sent from Outlook, the charges become a table (see blocks)
  const line = (l: any) => `• ${l.description}${l.note ? ` (${l.note})` : ''} – ${money(l.rate, l.currency)} ${l.unit_name}${Number(l.quantity) !== 1 ? ` × ${Number(l.quantity)} = ${money(l.amount, l.currency)}` : ''}`;
  const totText = (t: ReturnType<typeof T>) => `${totalsText(t)}${t.consolidated ? ` (all in ${money(t.consolidated.amount, t.consolidated.currency)} at ${ratesText(t)})` : ''}`;
  const vat = String(await getSetting('quote_vat_note', '')) || 'VAT applicable as per UAE VAT law, where applicable.';
  // migration 044: our local charges under their own heading; "if applicable" lines listed after, not in the total
  // 4 Dec: origin charges, freight and local charges in their own blocks, each with its subtotal (when there is more than one)
  const listOf = (ls: any[]) => { const secs = sectionsOf(ls);
    return secs.flatMap((x) => secs.length > 1 ? [`${x.title}:`, ...x.lines.map(line), `${x.title.replace(/ \(.*\)$/, '')} total: ${x.subtotal.map((b) => money(b.amount, b.currency)).join(' + ')}`, ''] : x.lines.map(line))
      .join('\n').trim(); };
  const extraOf = (ls: any[]) => { const ex = ls.filter((l) => l.optional); return ex.length ? `If applicable (not included in the total):\n${ex.map(line).join('\n')}` : ''; };
  // Part G2: several route options → the charges are listed per option, each with its own total
  const opts: any[] = d.options ?? [];
  const { routeLabel } = await import('../lib/routingRules');
  const multi = allOpts.length > 1;                      // several options on the quotation, even when only one goes out
  const optName = (o: any) => `${routeLabel(o)}${o.revised ? ` (revised in revision ${d.version_no - 1})` : ''}`;
  // 26 Nov: each option's POL, POD, line, transit, free days, ETD, ETA and validity under its heading
  const detOf = (o?: any) => (multi ? d.details.find((x: any) => x.key === o.id) : d.details[0]);
  const det = (o?: any) => detailText(detOf(o));
  // 26 Nov: Accept / Reject / Negotiate for each option — a link the customer opens without signing in
  const { answerLinks } = await import('./quoteanswers');
  const links = await answerLinks(d.id, d.version_no ?? 1, multi ? opts.map((o) => o.id) : [null]);   // only the options that go out
  const linkOf = (o?: any) => links[multi ? o.id : 'main'];
  const answerText = (o?: any) => `To accept, reject or negotiate${multi ? ` option ${o.option_no}` : ''}: ${linkOf(o)}`;
  const answerHtml = (o?: any) => `<p style="margin:2px 0 14px">${([['accepted', 'Accept', '#22543d'], ['rejected', 'Reject', '#9b2c2c'], ['negotiate', 'Negotiate', '#1e3a5f']] as const)
    .map(([k, t, bg]) => `<a href="${esc(`${linkOf(o)}?a=${k}`)}" style="display:inline-block;padding:7px 16px;margin-right:8px;background:${bg};color:#ffffff;text-decoration:none;border-radius:4px;font-family:Arial,sans-serif;font-size:13px;font-weight:600">${t}${multi ? ` option ${o.option_no}` : ''}</a>`).join('')}</p>`;
  // 11 Dec: one neat block — per option: heading, details, the charges, its total, "if applicable", the answer link;
  // then once: validity (when not in the details), what is not included, the VAT note
  const validText = d.details.some((x: any) => detailRows(x).some(([k]) => k === 'Valid until')) ? '' : d.valid_until ? `Valid until ${D(d.valid_until)}.` : '';
  const footText = [validText, d.exclusions ? `Not included: ${d.exclusions}` : '', vat].filter(Boolean).join('\n');
  const optText = (o: any, ls: any[], total: string) => [[o ? optName(o) : '', det(o)].filter(Boolean).join('\n'), `${listOf(ls)}\n${total}`, extraOf(ls), answerText(o)].filter(Boolean).join('\n\n');
  const vals = { ...base,
    QuoteNumber: d.quote_no, QuoteVersion: String(d.version_no ?? 1),
    Charges: (multi ? opts.map((o) => optText(o, d.lines.filter((l: any) => l.route_id === o.id), `Option ${o.option_no} total: ${totText(T(o.id))} (excluding VAT)`)).join('\n\n')
      : optText(undefined, d.lines, `Total: ${totText(T(undefined))} (excluding VAT)`)) + `\n\n${footText}`,
    Total: multi ? opts.map((o) => `Option ${o.option_no} ${totText(T(o.id))}`).join(' / ') : totText(T(undefined)),
    RouteOptions: multi ? opts.map((o) => `${optName(o)}: ${totText(T(o.id))}`).join('\n') : '', ValidUntil: D(d.valid_until), Exclusions: d.exclusions ? `Not included: ${d.exclusions}` : '',
    Greeting: dear(recipients, `${d.customer_name} team`), Signature: await signature(actor) };
  const t = await fromTemplate(key!, f, vals);
  // the charges block (with its "Charges:" heading and the "Total:" line) → one neat table per option in the sent email
  const row = (l: any, i: number) => `<tr style="background:${i % 2 ? '#f6f8fb' : '#ffffff'}">${[esc(l.description) + (l.note ? ` <span style="color:#6b7280">(${esc(l.note)})</span>` : ''), esc(l.unit_name), String(Number(l.quantity)), money(l.rate, l.currency).trim(), money(l.amount, l.currency).trim()]
      .map((v, j) => `<td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;text-align:${j > 1 ? 'right' : 'left'}">${v}</td>`).join('')}</tr>`;
  const sub = (t: string) => `<tr><td colspan="5" style="padding:7px 10px;background:#eef2f7;font-weight:600;color:#1e3a5f">${esc(t)}</td></tr>`;
  const table = (ls: any[], totalLabel: string, t: ReturnType<typeof T>) => `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:6px 0 12px;font-family:Arial,sans-serif;font-size:13px;width:100%;max-width:640px">`
    + `<tr style="background:#1e3a5f;color:#fff">${['Description', 'Charged', 'Qty', 'Rate', 'Amount'].map((h, i) => `<th style="padding:7px 10px;text-align:${i > 1 ? 'right' : 'left'};font-weight:600">${h}</th>`).join('')}</tr>`
    + (() => { const secs = sectionsOf(ls);
      return secs.map((x) => secs.length > 1 ? sub(x.title) + x.lines.map(row).join('') + x.subtotal.map((b) => `<tr><td colspan="4" style="padding:5px 10px;text-align:right;color:#4b5563;font-size:12px;font-weight:600">${esc(x.title.replace(/ \(.*\)$/, ''))} total</td><td style="padding:5px 10px;text-align:right;font-size:12px;font-weight:600;white-space:nowrap">${money(b.amount, b.currency)}</td></tr>`).join('')
        : x.lines.map(row).join('')).join(''); })()
    + t.by_currency.map((b) => `<tr><td colspan="4" style="padding:8px 10px;text-align:right;font-weight:700;color:#1e3a5f">${totalLabel}${t.by_currency.length > 1 ? ` in ${b.currency}` : ''}</td><td style="padding:8px 10px;text-align:right;font-weight:700;color:#1e3a5f;white-space:nowrap">${money(b.amount, b.currency)}</td></tr>`).join('')
    + (t.consolidated ? `<tr><td colspan="4" style="padding:2px 10px 8px;text-align:right;color:#6b7280;font-size:12px">All in ${t.consolidated.currency} at ${esc(ratesText(t))}</td><td style="padding:2px 10px 8px;text-align:right;color:#6b7280;font-size:12px;white-space:nowrap">${money(t.consolidated.amount, t.consolidated.currency)}</td></tr>` : '')
    + (ls.some((l: any) => l.optional) ? sub('If applicable (not included in the total)') + ls.filter((l: any) => l.optional).map(row).join('') : '') + `</table>`;
  // 9 Dec: the details as a small table — labels over values, the routing on its own row
  const detHtml = (o?: any) => {
    const all = detailRows(detOf(o)), routing = all.find(([k]) => k === 'Routing')?.[1], cells = all.filter(([k]) => k !== 'Routing');
    if (!all.length) return '';
    const td = 'padding:5px 8px;font-family:Arial,sans-serif;vertical-align:top';
    return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:4px 0 8px;width:100%;max-width:640px;border:1px solid #e2e8f0">`
      + (cells.length ? `<tr style="background:#eef2f7">${cells.map(([k]) => `<td style="${td};font-size:11px;color:#6b7280">${esc(k)}</td>`).join('')}</tr>`
        + `<tr>${cells.map(([, v]) => `<td style="${td};font-size:12.5px;font-weight:600;color:#111827">${esc(v)}</td>`).join('')}</tr>` : '')
      + (routing ? `<tr><td colspan="${Math.max(cells.length, 1)}" style="${td};font-size:12.5px;border-top:1px solid #e2e8f0"><span style="color:#6b7280;font-size:11px">Routing&nbsp;&nbsp;</span>${esc(routing)}</td></tr>` : '')
      + `</table>`;
  };
  const vatHtml = `<p style="margin:2px 0 12px;color:#4b5563;font-size:12px">${[validText, d.exclusions ? `Not included: ${d.exclusions}` : ''].filter(Boolean).map(esc).join('<br>')}${validText || d.exclusions ? '<br>' : ''}<b style="color:#1e3a5f">${esc(vat)}</b></p>`;
  const html = (multi ? opts.map((o) => `<p style="margin:10px 0 2px;font-weight:600">${esc(optName(o))}</p>${detHtml(o)}${table(d.lines.filter((l: any) => l.route_id === o.id), `Option ${o.option_no} total (excluding VAT)`, T(o.id))}${answerHtml(o)}`).join('')
    : detHtml() + table(d.lines, 'Total (excluding VAT)', T(undefined)) + answerHtml()) + vatHtml;
  const gaps = d.details.filter((x: any) => x.missing.length).map((x: any) => `${x.option_no && multi ? `Option ${x.option_no}: ` : ''}${x.missing.join(', ')}`);
  t.missing = [...(t.missing ?? []), ...gaps];
  const blocks = [{ text: `Charges:\n${vals.Charges}\nTotal: ${vals.Total} (excluding VAT)`, html }, { text: String(vals.Charges), html }];
  return { kind: 'quotation', id, recipients, ...t, options, update: key, blocks, attach: { name: `Quotation ${d.quote_no}.pdf` },
    ...(sendable ? { route_options: sendable.options.map((o) => ({ ...o, name: routeLabel(o) })), picked: sendable.picked, version_no: d.version_no } : {}),
    note: recipients.length ? undefined : 'This customer has no email saved — add one under Customers → contacts.' };
}

// ------------------------------------------------------------ shipment emails to the customer
const UPDATES: [string, string][] = [['schedule_change', 'Change to your shipment'], ['parties_needed', 'Shipper / consignee details needed'], ['space_unavailable', 'Quoted sailing not available'], ['booking_confirmed', 'Booking confirmed'], ['booking_confirmed_agent', 'Booking confirmed + our agent\'s contact (for the cargo collection)'], ['departed', 'Departed'], ['arrived', 'Arrived'],
  ['customs_cleared', 'Customs cleared'], ['delivered', 'Delivered'], ['documents_needed', 'Documents needed from customer'], ['general', 'General update']];
async function jobFileDraft(actor: Actor, id: string, choice: string): Promise<Draft> {
  const g = await getJobFile(actor, id);
  if (!g.can.edit) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send emails on this shipment');
  const f = await shipment(id);
  const options: [string, string][] = optionsFor('shipment').flatMap(([k, n]) => k === 'shipment_update' ? UPDATES.map(([u, un]) => [`shipment_update:${u}`, `Shipment update: ${un}`] as [string, string]) : [[k, n] as [string, string]]);
  if (!options.some(([k]) => k === choice)) {
    // old links passed only the update code
    const u = UPDATES.some(([c]) => c === choice) ? choice : null;
    choice = u ? `shipment_update:${u}` : f.status === 'enquiry' && f.stage !== 'handed_over' ? 'enquiry_ack'
      : `shipment_update:${f.ata ? 'arrived' : f.atd ? 'departed' : f.booking_reference ? 'booking_confirmed' : 'general'}`;
  }
  const [key, upd] = choice.split(':');
  const recipients = await customerRecipients(actor, f.customer_id, id);
  const missing = (g.checklist ?? []).filter((c: any) => c.status === 'missing' || c.status === 'rejected').map((c: any) => `- ${c.name}`);
  const opening: Record<string, string> = {
    // 11 Dec: short; the agent's name and contact go to the customer only when chosen ("+ our agent's contact")
    booking_confirmed: `Your booking is confirmed${f.etd ? `, ETD ${D(f.etd)}` : ''}.`,
    booking_confirmed_agent: `Your booking is confirmed${f.etd ? `, ETD ${D(f.etd)}` : ''}.${await agentContact(f)}`,
    departed: `Your shipment has departed${f.atd ? ` on ${D(f.atd)}` : ''}.${f.eta ? ` ETA: ${D(f.eta)}.` : ''}`,
    arrived: `Your shipment has arrived${f.ata ? ` on ${D(f.ata)}` : ''}.${f.needs_clearance ? ' Customs clearance is in progress.' : ''}`,
    customs_cleared: `Customs clearance is complete.${f.needs_transport ? ' We will arrange the delivery and confirm the time with you.' : ''}`,
    delivered: 'Your shipment has been delivered. Thank you for your business.',
    documents_needed: missing.length ? `Please share the below documents to avoid delays:\n${missing.join('\n')}` : 'Please share the documents for your shipment.',
    general: 'Please find below the latest update on your shipment.',
    // 27 Nov: before booking — the shipper (collection) and notify party, asked once
    // point 16: what changed (old → new) and the reason the agent / line gave
    schedule_change: (() => { const ch = f.customer_change; if (!ch?.changes?.length) return 'Please note the below change to your shipment.';
      return `Please note the below change to your shipment:\n${ch.changes.map((x: any) => `- ${x.label}: ${/^\d{4}-\d{2}-\d{2}$/.test(String(x.old)) ? D(x.old) : x.old} → ${/^\d{4}-\d{2}-\d{2}$/.test(String(x.new)) ? D(x.new) : x.new}`).join('\n')}${ch.reason ? `\n\nReason given by the carrier / agent: ${ch.reason}` : ''}\n\nWe are following it closely and will update you on any further change.`; })(),
    // point 3 (1 Dec): only what is still missing — never what we already have
    parties_needed: (() => { const m = partiesMissing(f); return m.length
      ? `Thank you for your confirmation. To proceed with the booking, please share:\n${m.map((x) => `- ${x.ask}`).join('\n')}`
      : `Thank you for your confirmation. We are proceeding with the booking.`; })(),
    // 26 Nov (Point 13): polite note when the approved sailing is gone; the approved option is not changed
    space_unavailable: 'Thank you for your confirmation. Unfortunately, the quoted sailing is no longer available. We are checking the next available option and will revert shortly.',
  };
  const bl = await one('select bl_no from bl_drafts where job_file_id = $1 order by version desc limit 1', [id]);
  const vals = { ...(await shipmentVals(f, false)), UpdateText: upd ? opening[upd] : null, Greeting: dear(recipients, `${f.customer_name} team`), Signature: await signature(actor),
    BLNumber: f.final_bl_no ?? bl?.bl_no ?? f.mbl_mawb ?? f.hbl_hawb };
  const t = await fromTemplate(key, f, vals);
  // 27 Nov: the BL draft goes with its email (the latest version)
  const blDoc = ['bl_draft_to_customer', 'bl_revised_to_customer'].includes(key)
    ? await one(`select d.id, d.file_name from bl_drafts b join jf_documents d on d.id = b.document_id where b.job_file_id = $1 and d.deleted_at is null order by b.version desc limit 1`, [id]) : null;
  return { kind: 'job_file', id, recipients, ...t, options, update: choice, ...(blDoc ? { attach: { name: blDoc.file_name, href: `/api/jf-files/${blDoc.id}` } } : {}),
    note: recipients.length ? undefined : 'This customer has no email saved — add one under Customers → contacts.' };
}

// ------------------------------------------------------------ ask the customer for what the enquiry is missing (migration 028)
async function missingDraft(actor: Actor, id: string): Promise<Draft> {
  const g: any = await getJobFile(actor, id);
  if (!g.can.edit) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send emails on this shipment');
  const f = await shipment(id);
  const recipients = await customerRecipients(actor, f.customer_id, id);
  const gaps: { ask: string }[] = g.enquiry_gaps ?? [];
  const body = [
    dear(recipients, `${f.customer_name} team`), '',
    'Thank you for your enquiry. To quote accurately, please share:', '',
    ...(gaps.length ? gaps.map((x) => `- ${x.ask.charAt(0).toUpperCase()}${x.ask.slice(1)}`) : ['- [Nothing is missing — write your question here]']), '',
    'We will send our quotation once received.', '',
    await signature(actor),
  ].join('\n');
  return { kind: 'enquiry_missing', id, recipients, subject: threadSubject({ ...f, ...g }), body, asked: gaps.map((x: any) => ({ key: x.key, label: x.label })),
    note: recipients.length ? (gaps.length ? undefined : 'Nothing is missing on this enquiry.') : 'This customer has no email saved — add one under Customers → contacts.' };
}

/** The vendor's people for a request: its team (migration 038) — To + the team's CC — or the vendor's own email. */
function vendorPeople(r: any): Recipient[] {
  if (r.team_email && EMAIL.test(r.team_email)) return [
    { name: r.team_contact || `${r.vendor_name} – ${r.team_name}`, email: r.team_email, role: `${r.vendor_name} – ${r.team_name}`, picked: true, place: 'to' },
    ...String(r.team_cc ?? '').split(/[,;\s]+/).filter((e: string) => EMAIL.test(e)).map((e: string) => ({ name: e, email: e, role: `${r.vendor_name} – ${r.team_name}`, picked: true, place: 'cc' as const }))];
  return r.vendor_email && EMAIL.test(r.vendor_email) ? [{ name: r.vendor_contact || r.vendor_name, email: r.vendor_email, role: r.vendor_name, picked: true }] : [];
}

// ------------------------------------------------------------ batch 3: ask the customer / the vendor about a mismatch (migration 039)
async function clarifyDraft(actor: Actor, issueId: string, side: 'customer' | 'vendor'): Promise<Draft> {
  if (!actor.fin.buyingView) throw new ApiError(403, 'FORBIDDEN', 'Only people who see cost handle these mismatches');
  const i = await one('select * from scope_issues where id = $1', [issueId]);
  if (!i) throw new ApiError(404, 'NOT_FOUND', 'Mismatch not found');
  const ask = String(i.question || i.issue);
  if (side === 'customer') {
    const g: any = await getJobFile(actor, i.job_file_id);
    if (!g.can.edit) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send emails on this shipment');
    const f = await shipment(i.job_file_id);
    const recipients = await customerRecipients(actor, f.customer_id, i.job_file_id);
    const body = [dear(recipients, `${f.customer_name} team`), '', 'Thank you for your enquiry. Before we finalise our quotation, please confirm:', '',
      ask, '', await signature(actor)].join('\n');
    return { kind: 'clarify_customer', id: issueId, recipients, subject: threadSubject({ ...f, ...g }), body,
      note: recipients.length ? undefined : 'This customer has no email saved — add one under Customers → contacts.' };
  }
  if (!i.vendor_request_id) throw new ApiError(400, 'NO_VENDOR', 'This mismatch is not about one agent');
  const r: any = await getVendorRequest(actor, i.vendor_request_id);
  if (!r.can.update) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send agent requests');
  const recipients = r.job_file_id ? withCc(vendorPeople(r), await ownersCc(r.job_file_id, actor.id)) : vendorPeople(r);   // 7 Dec (point 6)
  if (r.team_email) r.vendor_contact = r.team_contact || null;
  const body = [`Dear ${r.vendor_contact ? String(r.vendor_contact).split(' ')[0] : `${r.vendor_name} team`},`, '', `Thank you for your rate (${r.request_no}). Please clarify:`, '',
    ask, '', await signature(actor)].join('\n');
  return { kind: 'clarify_vendor', id: issueId, recipients, subject: `[${r.request_no}] Clarification on your rate${r.job_no || r.enquiry_ref ? ` – ${r.job_no ?? r.enquiry_ref}` : ''}`, body,
    note: recipients.length ? undefined : `${r.vendor_name} has no email saved.` };
}

// ------------------------------------------------------------ ask the agent for what their rate lacks (migration 028)
// Never the customer's name or our prices — only what the agent needs to complete the quote.
async function vendorMissingDraft(actor: Actor, id: string): Promise<Draft> {
  const r: any = await getVendorRequest(actor, id);
  if (!r.can.update) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send agent requests');
  const f = r.job_file_id ? await shipment(r.job_file_id) : null;
  const recipients = r.job_file_id ? withCc(vendorPeople(r), await ownersCc(r.job_file_id, actor.id)) : vendorPeople(r);   // the team (migration 038) + owners in CC (7 Dec)
  const gaps: { ask: string }[] = r.quote_gaps ?? [];
  let ship = '';
  if (f) {
    const lines = await q(`select pieces, package_type, package_other, length, width, height, dim_unit, weight_kg from job_file_cargo_lines
      where job_file_id = $1 and removed_at is null order by line_no`, [f.id]);
    const { allEnquiryChecks } = await import('./checklists');
    const extra = (await allEnquiryChecks()).filter((c) => (f.enquiry_details ?? {})[c.id])
      .map((c) => [c.label, c.field_type === 'yes_no' ? (f.enquiry_details[c.id] === 'yes' ? 'Yes' : 'No') : f.enquiry_details[c.id]] as [string, unknown]);
    ship = facts([['Shipment', `${label(DIRECTIONS, f.direction)} · ${label(MODES, f.mode)}`], ['Route', routeOf(f)], ['Incoterm', f.incoterm], ['Commodity', f.cargo_description],
      ['Cargo', lines.map((l: any) => `${l.pieces} ${(l.package_type === 'Other' ? l.package_other : l.package_type)} ${Number(l.length)}×${Number(l.width)}×${Number(l.height)} ${l.dim_unit}, ${Number(l.weight_kg)} kg`).join('; ')
        || [f.packages && `${f.packages} pkgs`, f.gross_weight_kg && `${Number(f.gross_weight_kg).toLocaleString()} kg`, f.volume_cbm && `${f.volume_cbm} CBM`].filter(Boolean).join(' · ')],
      ...extra]);
  }
  const body = [
    `Dear ${r.vendor_contact ? r.vendor_contact.split(' ')[0] : `${r.vendor_name} team`},`, '',
    `Thank you for your rate (our ref. ${r.request_no}). Please also share:`, '',
    ...(gaps.length ? gaps.map((x) => `- ${x.ask.charAt(0).toUpperCase()}${x.ask.slice(1)}`) : ['- [Nothing is missing — write your question here]']), '',
    ...(ship ? ['Shipment details:', ship, ''] : []),
    await signature(actor),
  ].join('\n');
  return { kind: 'vendor_missing', id, recipients, subject: f ? `${threadSubject(f)} – Our ref. ${r.request_no}` : `Rate request – Our ref. ${r.request_no}`, body,
    note: recipients.length ? (gaps.length ? undefined : 'Nothing is missing on this rate.') : `${r.vendor_name} has no email saved. Add it under Agents, or type the address in your email program.` };
}

// ------------------------------------------------------------ old customer service case
async function caseDraft(actor: Actor, id: string): Promise<Draft> {
  const k = await getCase(actor, id);
  if (!k.can.manage) throw new ApiError(403, 'FORBIDDEN', 'You can\'t reply on cases');
  const recipients = await customerRecipients(actor, k.customer_id, null, k.contact_detail);
  const subject = `Re: ${k.subject} – Case ${k.case_no}${k.job_no ? ` – Job ${k.job_no}` : ''}`;
  const done = ['resolved', 'closed'].includes(k.status);
  const body = [
    k.contact_name ? `Dear ${String(k.contact_name).split(' ')[0]},` : dear(recipients, `${k.customer_name} team`), '',
    `Thank you for contacting us about "${k.subject}"${k.job_no ? ` (Job ${k.job_no})` : ''}. Case no.: ${k.case_no}.`, '',
    done ? (k.resolution ? `This has now been resolved: ${k.resolution}` : 'This has now been resolved.') : '[Write your reply here]', '',
    await signature(actor),
  ].join('\n');
  return { kind: 'case', id, recipients, subject, body, note: 'Replace the text in [brackets] before sending.' };
}

/** 4 Dec (point 10): the quotation options picked in the email window ("id,id"). */
const optParam = (b: any) => (Array.isArray(b.options) ? b.options.map(String).join(',') : typeof b.options === 'string' ? b.options : '');

export async function emailDraft(actor: Actor, p: Record<string, string>): Promise<Draft> {
  const d = await draftOf(actor, p);
  // the shipment whose To / CC people this email uses (for × on a person)
  const fileId = ['job_file', 'enquiry_missing'].includes(p.kind) ? p.id
    : p.kind === 'clarify_customer' ? (await one('select job_file_id from scope_issues where id = $1', [p.id]))?.job_file_id ?? null
    : p.kind === 'quotation' ? (await one('select job_file_id from quotations where id = $1', [p.id]))?.job_file_id ?? null : null;
  // 9 Dec: the conversation it continues — with whom, and its subject kept ("RE: " + the original), shown before sending
  const t = await threadForSend(p.kind, p.id, d.recipients.filter((r) => r.picked && r.place !== 'cc').map((r) => r.email)).catch(() => null);
  const thread = t ? { with: t.party === 'customer' ? 'the customer' : t.party === 'agent' ? (await one('select name from vendors where id = $1', [t.vendor_id]))?.name ?? 'the agent' : 'these people',
    subject: `RE: ${t.subject}`, count: t.references.length } : null;
  // 7 Dec (point 8): files added by hand in the email box are saved on this enquiry
  return { ...d, ...(thread ? { subject: thread.subject } : {}), thread, file_id: fileId, upload_file_id: await draftFileId(p.kind, p.id) };
}
/**
 * 7 Dec (point 9): reply to an email on an enquiry from inside the CRM — usually the agent asking for something we did not send.
 * In the same Outlook thread (it answers that email), to the sender, with the others who were on it in CC and the enquiry's owners;
 * the customer's documents are offered (ticked off by default for a customer reply), and more files can be added.
 */
async function replyDraft(actor: Actor, emailId: string): Promise<Draft> {
  if (!UUID.test(emailId)) throw notFound('Email');
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e?.job_file_id) throw notFound('Email');
  const g: any = await getJobFile(actor, e.job_file_id);
  if (!g.can.edit) throw new ApiError(403, 'FORBIDDEN', 'You can\'t send emails on this shipment');
  const ours = new Set((await q(`select lower(email) e from users where email is not null union select lower(ms_email) from outlook_connections where ms_email is not null`)).map((r: any) => r.e));
  const addrs = (v: unknown) => String(v ?? '').split(/[,;]\s*/).map((x) => (x.match(/<([^>]+)>/)?.[1] ?? x).trim().toLowerCase()).filter((x) => EMAIL.test(x));
  const to = e.direction === 'in' ? addrs(e.from_addr) : addrs(e.to_addrs);
  const cc = [...addrs(e.to_addrs), ...addrs(e.cc_addrs)].filter((x) => !ours.has(x) && !to.includes(x));
  const vendorSide = !!e.vendor_request_id;
  const people: Recipient[] = [...to.map((x) => ({ name: x === String(e.from_addr ?? '').toLowerCase() && e.from_name ? e.from_name : x, email: x, role: vendorSide ? 'Agent' : 'Customer', picked: true, place: 'to' as const })),
    ...cc.filter((x, i, a) => a.indexOf(x) === i).map((x) => ({ name: x, email: x, role: 'Was on the email', picked: true, place: 'cc' as const }))];
  const recipients = withCc(people, await ownersCc(e.job_file_id, actor.id));
  const first = String(e.direction === 'in' ? e.from_name ?? '' : '').trim().split(/\s+/)[0];
  const subject = /^re:/i.test(String(e.subject ?? '')) ? String(e.subject) : `RE: ${e.subject ?? ''}`.trim();
  const files = vendorSide ? await customerDocs(e.job_file_id) : [];
  return { kind: 'reply', id: emailId, recipients, subject, body: `Dear ${first || (vendorSide ? 'team' : 'Sir / Madam')},\n\n\n\n${await signature(actor)}`,
    ...(files.length ? { files } : {}), ...(vendorSide ? { file_notes: await fileWarnings(e.job_file_id) } : {}) } as Draft;
}

async function draftOf(actor: Actor, p: Record<string, string>): Promise<Draft> {
  switch (p.kind) {
    case 'vendor_request': return vendorDraft(actor, p.id, p.update);
    case 'quotation': return quotationDraft(actor, p.id, p.update, p.options);
    case 'job_file': return jobFileDraft(actor, p.id, p.update ?? '');
    case 'enquiry_missing': return missingDraft(actor, p.id);
    case 'vendor_missing': return vendorMissingDraft(actor, p.id);
    case 'case': return caseDraft(actor, p.id);
    case 'clarify_customer': return clarifyDraft(actor, p.id, 'customer');
    case 'clarify_vendor': return clarifyDraft(actor, p.id, 'vendor');
    case 'reply': return replyDraft(actor, p.id);
    default: throw bad('Unknown email type');
  }
}

/** Record that the email was prepared (opened in the user's email program): in that record's history and on the shipment's Emails tab. */
export async function emailPrepared(actor: Actor, b: any) {
  const draft = await emailDraft(actor, { kind: b.kind, id: b.id, update: b.update, options: optParam(b) }); // also re-checks permission
  const clean = (l: unknown) => (Array.isArray(l) ? l : []).map((x: unknown) => String(x).trim()).filter((x: string) => EMAIL.test(x)).slice(0, 20);
  const to = clean(b.to), cc = clean(b.cc).filter((x) => !to.includes(x));
  await recordEmail(actor, b, draft, to, cc, String(b.subject ?? draft.subject).slice(0, 300), null);
  return { ok: true };
}

/** Outlook Step 2: send the checked email from the person's own Outlook, then note it as sent in the same histories. */
/**
 * 27 Nov: the email this one answers, so the customer sees one thread per enquiry and each vendor one thread per shipment:
 * the latest email from the customer (or from that vendor) filed on the shipment. null = start a new email.
 */
/**
 * 8 Dec (point 6): the conversation an email continues — newest first, both what we sent and what we received, so a reminder
 * before the agent answers, a second quotation option, a revision or a follow-up all stay in one thread. Kept apart:
 * the customer's conversation, and one per vendor (never mixed). The sender's mailbox is searched for these, newest first.
 */
/**
 * 9 Dec: the conversation this email continues — the one with the party it is sent TO on this enquiry: the customer, one agent
 * (never another agent's, never the customer's), or the same other people. A reply continues the email clicked.
 */
export async function threadForSend(kind: string, id: string, to: string[]): Promise<Thread | null> {
  if (kind === 'reply') return threadOfEmail(id);
  let fileId: string | null = null, vr: string | null = null;
  if (kind === 'vendor_request' || kind === 'vendor_missing') vr = id;
  else if (kind === 'clarify_vendor') vr = (await one('select vendor_request_id from scope_issues where id = $1', [id]))?.vendor_request_id ?? null;
  if (vr) fileId = (await one('select job_file_id from vendor_requests where id = $1', [vr]))?.job_file_id ?? null;
  else if (kind === 'job_file' || kind === 'enquiry_missing') fileId = id;
  else if (kind === 'quotation') fileId = (await one('select job_file_id from quotations where id = $1', [id]))?.job_file_id ?? null;
  else if (kind === 'clarify_customer') fileId = (await one('select job_file_id from scope_issues where id = $1', [id]))?.job_file_id ?? null;
  if (!fileId) return null;
  return threadFor(fileId, await partyFor(fileId, to, vr), to);
}

/** The files that go with an email: the quotation PDF (unless unticked), a stored file, and the customer documents left ticked. */
async function attachmentsFor(actor: Actor, b: any, draft: Draft) {
  const { sides, fileId: checkFile } = await sidesOf(b);
  await checkContent(b, sides, checkFile);
  const check = (doc: any) => { const why = blockedFile(doc, sides); if (why) throw bad(why); return doc; };
  // 23 Nov: the quotation PDF goes with it (unless unticked), and the charges as a table
  const attachments: { name: string; contentType: string; contentBytes: string }[] = draft.attach && b.attach_pdf !== false && b.kind === 'quotation'
    ? await (async () => { const { quotationPdf } = await import('./quotepdf'); const p = await quotationPdf(actor, b.id, draft.picked);
      return [{ name: p.filename, contentType: 'application/pdf', contentBytes: Buffer.from(p.bytes).toString('base64') }]; })()
    // 27 Nov: a stored file (the BL draft) goes as it is
    : draft.attach?.href && b.attach_pdf !== false ? await (async () => {
      const doc = await one(`select ${DOC_COLS} from jf_documents d where d.id = $1 and d.deleted_at is null`, [draft.attach!.href!.split('/').pop()]);
      if (!doc) return [];
      check(doc);
      const { fileStore } = await import('./storage');
      return [{ name: doc.file_name, contentType: doc.mime_type, contentBytes: (await fileStore().read(doc.storage_path)).toString('base64') }]; })() : [];
  // point 8: the customer documents the person left ticked (only ones offered with this draft)
  if (draft.files?.length && Array.isArray(b.attach_ids)) {
    const { fileStore } = await import('./storage');
    for (const fid of draft.files.filter((x) => b.attach_ids.includes(x.id)).map((x) => x.id)) {
      const doc = await one(`select ${DOC_COLS} from jf_documents d where d.id = $1 and d.deleted_at is null`, [fid]);
      if (doc) check(doc);
      if (doc) attachments.push({ name: doc.file_name, contentType: doc.mime_type, contentBytes: (await fileStore().read(doc.storage_path)).toString('base64') });
    }
  }
  // 7 Dec (point 8): files added by hand in the email box (any email on the enquiry) — only this enquiry's own documents, each once
  const extra = (Array.isArray(b.extra_ids) ? b.extra_ids : []).filter((x: unknown) => typeof x === 'string' && UUID.test(x)).slice(0, 20);
  if (extra.length) {
    const fileId = await draftFileId(b.kind, b.id);
    const { fileStore } = await import('./storage');
    const seen = new Set(attachments.map((a) => a.name));
    for (const doc of fileId ? await q(`select ${DOC_COLS} from jf_documents d where d.id = any($1) and d.job_file_id = $2 and d.deleted_at is null`, [extra, fileId]) : []) {
      if (seen.has(doc.file_name)) continue;
      check(doc);
      seen.add(doc.file_name);
      attachments.push({ name: doc.file_name, contentType: doc.mime_type, contentBytes: (await fileStore().read(doc.storage_path)).toString('base64') });
    }
  }
  return attachments;
}

/**
 * 7 Dec: "Open in my email" — a mailto link can only carry plain text, so the charges lost their table and the Accept / Reject /
 * Negotiate buttons. Instead the email comes down as an .eml file (a draft, X-Unsent) that Outlook opens ready to send: the same
 * HTML as "Send from my Outlook", with the PDF attached.
 */
export async function emailEml(actor: Actor, b: any) {
  const draft = await emailDraft(actor, { kind: b.kind, id: b.id, update: b.update, options: optParam(b) }); // also re-checks permission
  const text = String(b.body ?? draft.body);
  const html = toHtml(text, draft.blocks ?? []);
  const files = await attachmentsFor(actor, b, draft);
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map(String).filter((x) => EMAIL.test(x));
  const enc = (t: string) => (/^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t).toString('base64')}?=`);
  const b64 = (buf: Buffer | string) => Buffer.from(buf).toString('base64').replace(/.{76}/g, '$&\r\n');
  const mix = `mix_${Date.now().toString(36)}`, alt = `alt_${Date.now().toString(36)}`;
  // 9 Dec: opened in the email program, it still answers the thread (its subject, In-Reply-To and References)
  const t = b.new_thread ? null : await threadForSend(b.kind, b.id, list(b.to)).catch(() => null);
  const head = [`To: ${list(b.to).join(', ')}`, ...(list(b.cc).length ? [`Cc: ${list(b.cc).join(', ')}`] : []),
    `Subject: ${enc((t ? `RE: ${t.subject}` : String(b.subject ?? draft.subject)).replace(/[\r\n]+/g, ' '))}`,
    ...(t ? [`In-Reply-To: ${t.earlier[0]}`, `References: ${[...new Set([...t.references, t.earlier[0]])].slice(-10).join(' ')}`] : []),
    'X-Unsent: 1', 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${mix}"`];
  const parts = [`--${mix}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(text),
    `--${alt}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(`<html><body>${html}</body></html>`), `--${alt}--`,
    ...files.flatMap((f) => [`--${mix}`, `Content-Type: ${f.contentType}; name="${f.name.replace(/"/g, '')}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${f.name.replace(/"/g, '')}"`, '', f.contentBytes.replace(/.{76}/g, '$&\r\n')]), `--${mix}--`, ''];
  const name = `${String(b.subject ?? draft.subject).replace(/[^\w .-]+/g, ' ').trim().slice(0, 80) || 'Email'}.eml`;
  return new Response([...head, '', ...parts].join('\r\n'), { headers: { 'content-type': 'message/rfc822', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
}

export async function emailSend(actor: Actor, b: any) {
  const draft = await emailDraft(actor, { kind: b.kind, id: b.id, update: b.update, options: optParam(b) }); // also re-checks permission
  const { sendMail } = await import('./outlook');
  const text = String(b.body ?? draft.body);
  const attachments = await attachmentsFor(actor, b, draft);
  let sent: Awaited<ReturnType<typeof sendMail>>;
  try {
    sent = await sendMail(actor.id, { to: Array.isArray(b.to) ? b.to : [], cc: Array.isArray(b.cc) ? b.cc : [],
      subject: String(b.subject ?? draft.subject), body: text, html: draft.blocks ? toHtml(text, draft.blocks) : undefined, attachments,
      thread: b.new_thread ? null : await threadForSend(b.kind, b.id, Array.isArray(b.to) ? b.to.map(String) : []) });
  } catch (e: any) {
    // 26 Nov: a failed send is kept too, so the rates table shows "Failed" (not "Sent", not "Not sent")
    const to = (Array.isArray(b.to) ? b.to : []).map(String), cc = (Array.isArray(b.cc) ? b.cc : []).map(String);
    await recordEmail(actor, { ...b, body: `Not sent: ${String(e?.message ?? e).slice(0, 300)}` }, draft, to, cc, String(b.subject ?? draft.subject).slice(0, 300), null, 'failed').catch(() => {});
    throw e;
  }
  await recordEmail(actor, { ...b, body: text, attached: attachments.map((a) => a.name), ids: { message_id: sent.message_id, conversation_id: sent.conversation_id, in_reply_to: sent.in_reply_to } },
    draft, sent.to, sent.cc, sent.subject, sent.from);
  // 23 Nov: an approved quotation emailed from Outlook is sent — marked so (no extra click); the AI then watches for the answer
  if (b.kind === 'quotation' && (await one('select status from quotations where id = $1', [b.id]))?.status === 'approved') {
    const { quotationAction } = await import('./quotations');
    await quotationAction(actor, b.id, { action: 'send', note: `Emailed from Outlook to ${sent.to.join(', ')}` }).catch(() => {});
  }
  return { ok: true, sent: true, to: sent.to };
}

/** One email in the record's own history and on the shipment's Emails tab. `sentFrom` = sent from Outlook; null = only prepared. */
async function recordEmail(actor: Actor, b: any, draft: Draft, to: string[], cc: string[], subject: string, sentFrom: string | null, failed?: 'failed') {
  const sent = sentFrom !== null;
  const detail = `To ${to.join(', ') || '(typed in email program)'}${cc.length ? ` · CC ${cc.join(', ')}` : ''} — "${subject}"${sent ? ' — sent from Outlook' : ''}${b.attached?.length ? ` — attached: ${b.attached.join(', ')}` : ''}`;
  const t = (prepared: string, done: string) => failed ? `${done.replace('sent', 'NOT sent')} — sending failed` : sent ? done : prepared;
  let blMail = null as { fileId: string | null; to: string; corr: boolean } | null;   // set inside the transaction
  await tx(async (c) => {
    let fileId: string | null = null, vr: string | null = null, qid: string | null = null;
    if (b.kind === 'vendor_request' && b.update === 'availability_check' && !failed) await (await import('./availability')).markAvailabilityAsked(c, actor, b.id);
    // 4 Dec (point 10): which options and version went to the customer (the quotation page shows the latest)
    if (!failed && b.kind === 'quotation') await c.query('update quotations set sent_options = $2, sent_version = version_no where id = $1', [b.id, draft.picked ?? null]);
    if (!failed && b.kind === 'job_file' && b.update === 'shipment_update:schedule_change') await c.query('update job_files set customer_change = null, customer_change_sent_at = now() where id = $1', [b.id]);
    // point 15: the release method asked from the customer / the instruction sent to the agent
    if (!failed && b.kind === 'job_file' && b.update === 'bl_final_confirmation') await c.query('update job_files set bl_release_asked_at = coalesce(bl_release_asked_at, now()) where id = $1 and bl_release_method is null', [b.id]);
    if (!failed && b.kind === 'vendor_request' && b.update === 'bl_release_instruction')
      await c.query('update job_files set bl_release_sent_at = now() where booking_vendor_request_id = $1 and bl_release_method is not null', [b.id]);
    // 27 Nov: emailing the BL draft or the corrections moves the BL step on by itself (the person no longer types who it went to)
    if (sent && !failed && ((b.kind === 'job_file' && ['bl_draft_to_customer', 'bl_revised_to_customer'].includes(String(b.update)))
      || (b.kind === 'vendor_request' && b.update === 'bl_correction_request'))) blMail = { fileId: b.kind === 'job_file' ? b.id : (await one('select job_file_id from vendor_requests where id = $1', [b.id], c))?.job_file_id, to: to.join(', '), corr: b.kind === 'vendor_request' };
    // 9 Dec: the shipper / consignee details are asked by the person (no longer by itself) — the AI then reads the answer
    if (b.kind === 'job_file' && b.update === 'shipment_update:parties_needed' && !failed)
      await c.query('update job_files set parties_mail_at = coalesce(parties_mail_at, now()), parties_mail_error = null where id = $1', [b.id]);
    // 27 Nov: the customer was told about the booking (by itself or with the button)
    if (b.kind === 'job_file' && String(b.update).startsWith('shipment_update:booking_confirmed') && !failed)
      await c.query('update job_files set booking_mail_at = coalesce(booking_mail_at, now()), booking_mail_error = null where id = $1', [b.id]);
    if (b.kind === 'vendor_request' && sent && !failed && (draft.update === 'agent_reminder' || ['agent_rate_request', 'liner_rate_request'].includes(String(draft.update))))
      await (await import('./chase')).chaseSent(c, b.id, draft.update === 'agent_reminder' && !!draft.reminder_due);   // the automatic follow-up clock (a reminder by hand leaves it)
    if (b.kind === 'vendor_request' || b.kind === 'vendor_missing') {
      await c.query('insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1,$2,$3,$4,$5)',
        [b.id, b.kind === 'vendor_missing' ? 'Missing quote details asked from the agent' : t('Email prepared', 'Email sent'), detail, actor.id, actor.full_name]);
      fileId = (await one('select job_file_id from vendor_requests where id = $1', [b.id], c))?.job_file_id ?? null; vr = b.id;
    } else if (b.kind === 'quotation') {
      const fup = b.update === 'quotation_followup';                   // 8 Dec (point 3): a follow-up is named so, on the quotation and the enquiry
      if (fup && sent && !failed) await c.query('update quotations set next_followup_on = null, followup_told_on = null where id = $1 and next_followup_on <= current_date', [b.id]);
      await c.query('insert into quotation_events (quotation_id, title, details, user_id, user_name) values ($1,$2,$3,$4,$5)', [b.id, fup ? t('Follow-up prepared', 'Follow-up sent to the customer') : t('Email prepared for the customer', 'Email sent to the customer'),
        detail + (draft.route_options ? ` — version ${draft.version_no}, ${draft.route_options.filter((o) => draft.picked?.includes(o.id)).map((o) => `option ${o.option_no}${o.revised ? ' (revised)' : ''}`).join(', ')}` : ''), actor.id, actor.full_name]);
      fileId = (await one('select job_file_id from quotations where id = $1', [b.id], c))?.job_file_id ?? null; qid = b.id;
      if (fup && fileId) await event(c, actor, fileId, { kind: 'note', title: t('Quotation follow-up prepared', 'Quotation follow-up sent to the customer'), new_value: detail });
    } else if (b.kind === 'job_file' || b.kind === 'enquiry_missing') {
      await loadFile(actor, b.id, c);
      await event(c, actor, b.id, { kind: 'note', title: b.kind === 'enquiry_missing' ? 'Missing details asked from the customer' : t('Email prepared for the customer', 'Email sent to the customer'),
        new_value: b.kind === 'enquiry_missing' && draft.asked?.length ? `${detail} — asked: ${draft.asked.map((x) => x.label).join(', ')}` : detail }); fileId = b.id;
      // 5 Dec: what was asked and when is kept (so it is not asked twice), and a new enquiry waits in "Awaiting Cargo Details"
      if (b.kind === 'enquiry_missing' && !failed && draft.asked?.length) {
        await c.query(`update job_files set cargo_asked = coalesce(cargo_asked, '[]'::jsonb) || $2::jsonb where id = $1`,
          [b.id, JSON.stringify(draft.asked.map((x) => ({ ...x, at: new Date().toISOString(), by: actor.full_name })))]);
        const { setStage } = await import('./commercial');
        await setStage(c, actor, b.id, 'cargo_awaited', { note: `Asked: ${draft.asked.map((x) => x.label).join(', ')}` });
      }
    } else if (b.kind === 'clarify_customer' || b.kind === 'clarify_vendor') {
      // migration 039: the mismatch is marked as asked; the email is on the shipment (and on the vendor's request)
      const i = await one('select job_file_id, vendor_request_id, issue from scope_issues where id = $1', [b.id], c);
      await c.query(`update scope_issues set status = $2, decided_by = $3, decided_at = now() where id = $1`, [b.id, b.kind === 'clarify_customer' ? 'asked_customer' : 'asked_vendor', actor.id]);
      fileId = i.job_file_id;
      if (b.kind === 'clarify_vendor') {
        vr = i.vendor_request_id;
        await c.query('insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1,$2,$3,$4,$5)', [vr, 'Clarification asked', detail, actor.id, actor.full_name]);
      }
      await event(c, actor, fileId!, { kind: 'note', title: b.kind === 'clarify_customer' ? 'Mismatch: asked the customer' : 'Mismatch: asked the agent', new_value: `${i.issue} — ${detail}`.slice(0, 500) });
    } else if (b.kind === 'reply') {
      // 7 Dec (point 9): the reply is kept on the enquiry, with the rate request it belongs to
      const src = await one('select job_file_id, vendor_request_id from email_messages where id = $1', [b.id], c);
      fileId = src?.job_file_id ?? null; vr = src?.vendor_request_id ?? null;
      if (vr) await c.query('insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1,$2,$3,$4,$5)', [vr, t('Reply prepared', 'Replied to the agent'), detail, actor.id, actor.full_name]);
      if (fileId) await event(c, actor, fileId, { kind: 'note', title: t('Reply prepared', vr ? 'Replied to the agent from RFS CRM' : 'Replied from RFS CRM'), new_value: detail });
    } else if (b.kind === 'case') {
      await c.query('insert into cs_case_events (case_id, title, details, user_id, user_name) values ($1,$2,$3,$4,$5)', [b.id, t('Email reply prepared', 'Email reply sent'), detail, actor.id, actor.full_name]);
      await c.query('update cs_cases set first_response_at = coalesce(first_response_at, now()) where id = $1', [b.id]);
    }
    if (fileId) {
      const me = await one('select email from users where id = $1', [actor.id], c);
      // 8 Dec (point 6): the email's own id and the one it answered, so the next email continues this conversation
      await c.query(`insert into email_messages (job_file_id, direction, status, template_key, vendor_request_id, quotation_id, from_addr, from_name, to_addrs, subject,
          sent_at, body_excerpt, source, created_by, created_by_name, cc_addrs, message_id, conversation_id, in_reply_to)
          values ($1,'out',$12,$2,$3,$4,$5,$6,$7,$8, now(), $9, 'button', $10, $11, $13, $14, $15, $16)
          on conflict (job_file_id, message_id) where message_id is not null do nothing`,
        [fileId, draft.template?.key ?? null, vr, qid, sentFrom || me?.email || null, actor.full_name, to.join(', ') || null, subject,
          String(b.body ?? draft.body).slice(0, 2000), actor.id, actor.full_name, failed ?? (sent ? 'sent' : 'prepared'), cc.join(', ') || null,
          b.ids?.message_id ?? null, b.ids?.conversation_id ?? null, b.ids?.in_reply_to ?? null]);
      // migration 033: addresses typed in by hand stay on this shipment's later customer emails
      if (['job_file', 'enquiry_missing', 'quotation'].includes(b.kind))
        await (await import('./emailpeople')).rememberTyped(c, actor, fileId, draft.recipients, to, cc);
    }
  });
  // after the email is on record: the BL step it stands for (only when the step fits where the BL stands)
  const bm = blMail as { fileId: string | null; to: string; corr: boolean } | null;
  if (bm?.fileId) {
    const { blAction } = await import('./routing');
    const st = (await one('select bl_status from job_files where id = $1', [bm.fileId]))?.bl_status;
    const step = bm.corr ? (st === 'correction_required' ? 'correction_sent' : null) : (['received', 'under_review', 'revised_received'].includes(st) ? 'send' : null);
    if (step) await blAction(actor, bm.fileId, { action: 'bl', step, sent_to: bm.to || 'by email' }).catch(() => {});
  }
}

// ------------------------------------------------------------ the shipment's Emails tab
const canSeeEmails = (a: Actor) => a.isSuperAdmin || a.has('emails.view');
export async function listEmails(actor: Actor, fileId: string) {
  await loadFile(actor, fileId);
  if (!canSeeEmails(actor)) throw forbidden();
  // 8 Dec (point 6F): each email belongs to one conversation — the customer's, or one per vendor (by its rate request, else by the address)
  // 9 Dec: by who the email is with, as stored (migration 063) — the customer, one agent, or other people
  const rows = await q(`select e.*, d.file_name document_name, vr.request_no, x.quote_no, x.version_no quote_version,
      e.party_vendor_id thread_vendor_id, pv.name thread_vendor
    from email_messages e left join jf_documents d on d.id = e.document_id
      left join vendor_requests vr on vr.id = e.vendor_request_id left join vendors pv on pv.id = e.party_vendor_id left join quotations x on x.id = e.quotation_id
    where e.job_file_id = $1 order by coalesce(e.sent_at, e.created_at) desc`, [fileId]);
  const att = rows.length ? await q(`select id, email_id, file_name, size_bytes from jf_documents where email_id = any($1) and deleted_at is null order by file_name`, [rows.map((r) => r.id)]) : [];
  const f = await shipment(fileId);
  return { thread_subject: threadSubject(f), rows: rows.map((r) => ({ ...r, attachments: att.filter((a) => a.email_id === r.id) })) };
}

type Parsed = { from_addr: string | null; from_name: string | null; to: string[]; cc: string[]; subject: string | null; sent_at: Date | null;
  message_id: string | null; in_reply_to: string | null; conversation_id: string | null; text: string; attachments: { name: string; mime: string; body: Buffer }[] };
const MIME_EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'message/rfc822': 'eml', 'application/vnd.ms-outlook': 'msg' };
const EXT_MIME = Object.fromEntries(Object.entries(MIME_EXT).map(([m, e]) => [e, m]));
const header = (raw: string | undefined, name: string) => raw?.match(new RegExp(`^${name}:\\s*(.+(?:\\r?\\n[ \\t].+)*)`, 'im'))?.[1].replace(/\r?\n[ \t]+/g, ' ').trim() ?? null;

async function parseEmail(buf: Buffer, kind: 'eml' | 'msg'): Promise<Parsed> {
  if (kind === 'eml') {
    const { simpleParser } = await import('mailparser');
    const m = await simpleParser(buf);
    const addrs = (v: any) => (Array.isArray(v) ? v : v ? [v] : []).flatMap((x: any) => x.value ?? []).map((a: any) => a.address).filter(Boolean);
    const refs = Array.isArray(m.references) ? m.references : m.references ? [m.references] : [];
    return { from_addr: m.from?.value?.[0]?.address ?? null, from_name: m.from?.value?.[0]?.name || null, to: addrs(m.to), cc: addrs(m.cc), subject: m.subject ?? null,
      sent_at: m.date ?? null, message_id: m.messageId ?? null, in_reply_to: (m.inReplyTo as string) ?? null, conversation_id: refs[0] ?? (m.inReplyTo as string) ?? null,
      text: m.text ?? '', attachments: m.attachments.filter((a) => !a.related && a.contentDisposition !== 'inline').map((a) => ({ name: a.filename ?? 'attachment', mime: a.contentType, body: a.content })) };
  }
  const MsgReader = (await import('@kenjiuno/msgreader')).default;
  const r = new MsgReader(new Uint8Array(buf).buffer as ArrayBuffer);
  const d: any = r.getFileData();
  if (d.error) throw bad('This .msg file could not be read');
  const rec = (t: string) => (d.recipients ?? []).filter((x: any) => (x.recipType ?? 'to') === t).map((x: any) => x.smtpAddress || x.email).filter(Boolean);
  const when = d.messageDeliveryTime || d.clientSubmitTime || header(d.headers, 'Date');
  const atts: Parsed['attachments'] = [];
  for (const a of d.attachments ?? []) {
    if (a.attachmentHidden || a.pidContentId || a.innerMsgContent) continue;
    const x = r.getAttachment(a);
    const ext = String(x.fileName ?? '').split('.').pop()?.toLowerCase() ?? '';
    atts.push({ name: x.fileName || 'attachment', mime: a.attachMimeTag || EXT_MIME[ext] || 'application/octet-stream', body: Buffer.from(x.content) });
  }
  return { from_addr: d.senderSmtpAddress || d.senderEmail || d.creatorSMTPAddress || null, from_name: d.senderName ?? null, to: rec('to'), cc: rec('cc'),
    subject: d.subject ?? null, sent_at: when ? new Date(when) : null, message_id: header(d.headers, 'Message-ID'), in_reply_to: header(d.headers, 'In-Reply-To'),
    conversation_id: header(d.headers, 'Thread-Index') ?? header(d.headers, 'References')?.split(/\s+/)[0] ?? null, text: d.body ?? '', attachments: atts };
}

/**
 * Save a .eml / .msg file (already uploaded to the shipment's documents) as an email on the shipment: read who sent it,
 * to whom, when, the subject and the attachments; each attachment of a type we keep becomes a document of the shipment.
 * The same email can't be saved twice. If its subject carries another shipment's Enquiry Ref, the user must confirm.
 */
export async function saveEmailFile(actor: Actor, fileId: string, b: any) {
  const f0 = await loadFile(actor, fileId);
  if (!canEdit(actor, f0) || !canSeeEmails(actor)) throw forbidden('You cannot add emails to this shipment');
  if (!UUID.test(String(b.document_id ?? ''))) throw bad('Upload the email file first');
  const doc = await one(`select * from jf_documents where id = $1 and job_file_id = $2 and deleted_at is null`, [b.document_id, fileId]);
  if (!doc) throw bad('Upload the email file first');
  const kind = doc.mime_type === 'message/rfc822' ? 'eml' : doc.mime_type === 'application/vnd.ms-outlook' ? 'msg' : null;
  if (!kind) throw bad('Only saved emails (.eml or .msg) can be read');
  if (await one('select 1 from email_messages where document_id = $1', [doc.id])) throw new ApiError(409, 'EMAIL_EXISTS', 'This email file is already saved on this shipment');
  const store = fileStore();
  let m: Parsed;
  try { m = await parseEmail(await store.read(doc.storage_path), kind); } catch (e: any) { if (e instanceof ApiError) throw e; throw bad('This email file could not be read. Save it again from Outlook and retry.'); }
  const f = await shipment(fileId);
  const tag = m.subject?.match(/\[(ENQ-[A-Z]{0,4}-?\d{2}-\d{4,6})\]/)?.[1];
  if (tag && tag !== f.enquiry_ref && !b.force) {
    const other = await one('select id from job_files where enquiry_ref = $1', [tag]);
    throw new ApiError(409, 'EMAIL_OTHER_SHIPMENT', `The subject carries ${tag}, which is ${other ? 'another shipment' : 'not this shipment'}. Save it here anyway?`, { tag });
  }
  if (m.message_id && await one('select 1 from email_messages where job_file_id = $1 and message_id = $2', [fileId, m.message_id]))
    throw new ApiError(409, 'EMAIL_EXISTS', 'This email is already saved on this shipment');
  // ours or theirs: sent from one of our users or our company domain = outgoing
  const company = String(await getSetting('company_email', '')).toLowerCase();
  const domain = company.includes('@') ? company.split('@')[1] : null;
  const from = (m.from_addr ?? '').toLowerCase();
  const ours = !!from && (!!(await one('select 1 from users where lower(email) = $1 and deleted_at is null', [from])) || (!!domain && from.endsWith('@' + domain)));
  // keep the attachments we can store (the 10 MB limit and the usual types)
  const keep = m.attachments.filter((a) => MIME_EXT[a.mime.toLowerCase()] && a.body.length > 0 && a.body.length <= 10 * 1024 * 1024).slice(0, 20);
  const saved: { key: string; name: string; mime: string; size: number }[] = [];
  for (const a of keep) {
    const key = `jobfiles/${fileId}/${randomUUID()}.${MIME_EXT[a.mime.toLowerCase()]}`;
    await store.write(key, a.body, a.mime.toLowerCase());
    saved.push({ key, name: a.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150), mime: a.mime.toLowerCase(), size: a.body.length });
  }
  const id = await tx(async (c) => {
    const e = await one(`insert into email_messages (job_file_id, direction, status, from_addr, from_name, to_addrs, cc_addrs, subject, sent_at, message_id, in_reply_to,
        conversation_id, body_excerpt, document_id, attachment_count, source, created_by, created_by_name)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'upload',$16,$17) returning id`,
      [fileId, ours ? 'out' : 'in', ours ? 'sent' : 'received', m.from_addr, m.from_name, m.to.join(', ') || null, m.cc.join(', ') || null, m.subject?.slice(0, 300) ?? doc.file_name,
        m.sent_at && !isNaN(+m.sent_at) ? m.sent_at : null, m.message_id, m.in_reply_to, m.conversation_id, m.text.replace(/\s+\n/g, '\n').slice(0, 2000), doc.id,
        saved.length, actor.id, actor.full_name], c);
    for (const a of saved)
      await c.query(`insert into jf_documents (job_file_id, doc_type, file_name, storage_path, mime_type, size_bytes, version, description, uploaded_by, email_id)
        values ($1,'correspondence',$2,$3,$4,$5,1,$6,$7,$8)`, [fileId, a.name, a.key, a.mime, a.size, `Attachment of the email "${(m.subject ?? '').slice(0, 120)}"`, actor.id, e.id]);
    await event(c, actor, fileId, { kind: 'document', title: ours ? 'Sent email saved' : 'Received email saved',
      new_value: `${m.from_name || m.from_addr || 'Unknown sender'} — "${m.subject ?? ''}"${saved.length ? ` (${saved.length} attachment${saved.length > 1 ? 's' : ''})` : ''}` });
    await (await import('./notify')).notifyGroup(c, actor, fileId, 'email_saved', `${ours ? 'sent' : 'from'} ${m.from_name || m.from_addr || ''}: ${m.subject ?? ''}`);
    return e.id as string;
  }).catch(async (e) => { for (const a of saved) await store.remove(a.key).catch(() => {}); throw e; });
  return { id, skipped: m.attachments.length - saved.length, ...(await listEmails(actor, fileId)) };
}
