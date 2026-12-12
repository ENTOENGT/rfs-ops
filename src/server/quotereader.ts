/**
 * AI agent part B — the agent's / carrier's reply to a rate request → a suggested rate (no new tables: ai_suggestions kind 'quote').
 *
 *  1. When a received email is filed on an enquiry, it is matched to the rate request it answers: our request no. (VR-1001) in the
 *     subject or text, else the sender is the vendor (the vendor's email, an address we sent the request to, or the same company
 *     domain). It is marked on the email (email_messages.vendor_request_id) and in the request's history. A vendor's reply is
 *     never taken as the customer's (no customer CC learnt from it, not read by part A).
 *  2. A person who sees cost opens the enquiry: the AI reads the reply and its attachments (Excel / PDF / pictures) and picks out
 *     the rate, currency, charge lines, transit, free days, ETD, routing, carrier, validity and the vendor's reference.
 *  3. It waits on the enquiry as a suggestion. The person checks / corrects it and presses Save rate → the normal "Quoted" step
 *     (or a revised rate if one was already in), in their name, with history. Or Dismiss. Nothing is saved by the AI itself.
 *  4. A reply with no price ("we will revert") is noted as such; the request keeps waiting.
 */
import type { PoolClient } from 'pg';
import { chargeableKg } from '../lib/cargoRules';
import { fxRate, fxFor } from '../lib/currency';
import { Actor } from './auth';
import { ApiError, Db, bad, forbidden, notFound, one, pool, q, tx } from './db';
import { notifyGroup } from './notify';
import { aiConfig, askWithTool } from './ai';
import { readAttachments } from './attachments';
import { emailText } from './agent';
import { event, loadFile } from './jobfiles';
import { isCurrency, currencyList } from '../lib/currency';
import { CHARGE_SECTIONS, PRE_CONFIRM } from '../lib/commercialRules';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const PUBLIC = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com', 'me.com', 'aol.com', 'msn.com',
  'yandex.com', 'proton.me', 'protonmail.com', 'rediffmail.com', 'ymail.com', 'yahoo.co.in', 'qq.com', '163.com', '126.com']);
const domainOf = (e: string) => e.split('@')[1] ?? '';
const list = (s: unknown) => String(s ?? '').split(/[,;]\s*/).map((x) => x.trim().toLowerCase()).filter((x) => x.includes('@'));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

// ------------------------------------------------------------------ 1. which rate request does a received email answer?
/** Mail-server bounces and automatic replies (23 Nov: "postmaster@… Undeliverable" was taken as the vendor's reply). */
export const isBounce = (m: { from_addr?: string | null; subject?: string | null }) =>
  /^(postmaster|mailer-daemon|mail-daemon|no-?reply|do-?not-?reply|bounces?)@/i.test(String(m.from_addr ?? '').trim())
  || /^\s*(undeliverable|undelivered|delivery (status notification|has failed|failure)|mail delivery (failed|subsystem|failure)|returned mail|failure notice|automatic reply|auto(matic)?[- ]?reply|out of (the )?office|ooo\b)/i.test(String(m.subject ?? ''));

/** The rate request on this enquiry that a received email answers, or null (then it is the customer's or someone else's). */
export async function matchVendorRequest(db: Db, fileId: string, m: { from_addr?: string | null; subject?: string | null; body_excerpt?: string | null }) {
  // 24 Nov (migration 042): the booking request too — the line's / agent's booking confirmation and later updates are its replies
  const reqs = await q(`select r.id, r.request_no, r.status, r.service, r.rate_request_id, r.created_at, lower(v.email) vendor_email, lower(vt.email) team_email, lower(vt.cc_emails) team_cc
    from vendor_requests r join vendors v on v.id = r.vendor_id left join vendor_teams vt on vt.id = r.team_id
    where r.job_file_id = $1 and r.service in ('rate', 'booking') and r.status <> 'cancelled' order by r.created_at desc`, [fileId], db);
  if (!reqs.length) return null;
  // once a rate is booked, the same vendor's later mail (even in the old rate thread) is about the booking
  const booked = (r: any) => (r?.service === 'rate' ? reqs.find((b) => b.service === 'booking' && b.rate_request_id === r.id) ?? r : r);
  const pick = (rs: any[]) => rs.find((r) => r.status === 'requested') ?? rs.find((r) => r.status === 'quoted') ?? rs[0] ?? null;
  const best = (rs: any[]) => booked(pick(rs.some((r) => r.service === 'booking') ? rs.filter((r) => r.service === 'booking') : rs));
  // 8 Dec (point 6): a reply in the conversation of an email we sent for a rate request belongs to that request
  const conv = (m as any).conversation_id ? await one(`select vendor_request_id from email_messages where job_file_id = $1 and direction = 'out'
    and conversation_id = $2 and vendor_request_id is not null order by created_at desc limit 1`, [fileId, (m as any).conversation_id], db) : null;
  if (conv && reqs.some((r) => r.id === conv.vendor_request_id)) return booked(reqs.find((r) => r.id === conv.vendor_request_id))?.id ?? null;
  // our reference in the subject or the text
  const nos = new Set(`${m.subject ?? ''} ${m.body_excerpt ?? ''}`.toUpperCase().match(/VR-\d+/g) ?? []);
  const byNo = reqs.filter((r) => nos.has(String(r.request_no).toUpperCase()));
  const from = String(m.from_addr ?? '').trim().toLowerCase();
  // the addresses each request went to (the vendor's email, and the To / CC of what we sent)
  const sent = await q(`select vendor_request_id id, to_addrs, cc_addrs from email_messages where job_file_id = $1 and direction = 'out' and vendor_request_id is not null`, [fileId], db);
  const addrs = (r: any) => new Set([r.vendor_email, r.team_email, ...list(r.team_cc), ...sent.filter((s) => s.id === r.id).flatMap((s) => [...list(s.to_addrs), ...list(s.cc_addrs)])].filter(Boolean));
  if (byNo.length) {
    const fromVendor = byNo.filter((r) => from && (addrs(r).has(from) || [...addrs(r)].some((a) => !PUBLIC.has(domainOf(a)) && domainOf(a) === domainOf(from))));
    return best(fromVendor.length ? fromVendor : byNo)?.id ?? null;
  }
  if (!from) return null;
  const exact = reqs.filter((r) => addrs(r).has(from));
  if (exact.length) return best(exact).id;
  const d = domainOf(from);
  if (!d || PUBLIC.has(d)) return null;
  // the same company domain — but never our own or the customer's
  const { isOurs } = await import('./emailpeople');
  if (await isOurs(from, undefined, db)) return null;
  const cust = await one(`select 1 from job_files f left join customers c on c.id = f.customer_id left join customer_contacts cc on cc.customer_id = f.customer_id
    where f.id = $1 and (lower(c.email) like $2 or lower(cc.email) like $2) limit 1`, [fileId, `%@${d}`], db);
  if (cust) return null;
  const sameDomain = reqs.filter((r) => [...addrs(r)].some((a) => domainOf(a) === d));
  return sameDomain.length ? best(sameDomain).id : null;
}

/** Called when a received email is filed: mark it as the vendor's reply (and in the request's history). Returns the request id. */
export async function linkReply(db: Db, actor: Actor | null, emailId: string, fileId: string, m: any) {
  if (isBounce(m)) return null;                                           // a bounce / out-of-office is not the vendor's reply
  const vr = await matchVendorRequest(db, fileId, m);
  if (!vr) return null;
  await db.query('update email_messages set vendor_request_id = $2 where id = $1', [emailId, vr]);
  await db.query(`insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1, 'Agent replied by email', $2, $3, $4)`,
    [vr, `${m.from_name || m.from_addr || ''}: "${String(m.subject ?? '').slice(0, 200)}"`, actor?.id ?? null, actor?.full_name ?? 'RFS CRM']);
  return vr;
}

/** Replies filed before this existed: matched now, once (and a vendor address learnt as the customer's CC is taken off). */
export async function linkOldReplies(fileId: string) {
  const rows = await q(`select e.id, e.from_addr, e.from_name, e.subject, e.body_excerpt from email_messages e
    where e.job_file_id = $1 and e.direction = 'in' and e.vendor_request_id is null
      and exists (select 1 from vendor_requests r where r.job_file_id = e.job_file_id and r.service in ('rate', 'booking') and r.created_at <= coalesce(e.sent_at, e.created_at))
      and not exists (select 1 from ai_suggestions s where s.email_id = e.id and s.kind = 'enquiry')`, [fileId]);
  for (const e of rows) {
    if (isBounce(e)) continue;
    await tx(async (c) => {
      if (!(await linkReply(c, null, e.id, fileId, e))) return;
      const from = String(e.from_addr ?? '').toLowerCase(), d = domainOf(from);
      await c.query(`delete from job_file_email_people where job_file_id = $1 and source = 'customer_email'
        and (lower(email) = $2 or ($3 <> '' and lower(email) like '%@' || $3))`, [fileId, from, PUBLIC.has(d) ? '' : d]);
    });
  }
}

// ------------------------------------------------------------------ 2. the AI reads the reply
const TOOL = {
  name: 'record_rate',
  description: 'Record the rate the agent / carrier gives in this reply to our rate request.',
  input_schema: {
    type: 'object',
    properties: {
      has_rate: { type: 'boolean', description: 'true only when the email or its attachments give a price for this request.' },
      no_rate_reason: { type: 'string', description: 'When there is no price: what they said instead, in a few words (e.g. "will revert tomorrow", "no space").' },
      total: { type: 'number', description: 'ONLY a total / all-in figure the agent WROTE in the email, copied exactly, digits only. Never work one out (never multiply a per-kg / per-container rate, never add lines): leave it out when they wrote none — the system adds up the charge lines.' },
      currency: { type: 'string', description: '3-letter currency code of the total, e.g. USD, AED, EUR.' },
      charges: { type: 'array', description: 'The breakup lines when the agent lists them. Only the parts — never the all-in / total line itself as one more line.', items: { type: 'object', properties: {
        section: { type: 'string', enum: CHARGE_SECTIONS.map(([k]) => k), description: 'origin = at the loading side: pickup / transportation / trucking to the port, export customs, origin THC, origin documents. freight = sea / air freight and its surcharges (BAF, CAF, PSS, fuel). destination = at the arrival side: DO, destination THC, import customs, delivery. other = only what fits none of these.' },
        description: { type: 'string' }, basis: { type: 'string', description: 'per container, per kg, per CBM, per BL, per shipment…' },
        quantity: { type: 'number', description: 'How many of the basis for this shipment (e.g. 2 containers). 1 when per shipment.' },
        amount: { type: 'number', description: 'The price for one basis unit.' }, currency: { type: 'string' },
        minimum: { type: 'number', description: 'The minimum charge when they write one ("0.10 EUR/KG min 50 EUR" → 50). Leave out otherwise.' },
      }, required: ['section', 'description', 'amount', 'currency'] } },
      transit_days: { type: 'integer', description: 'As stated, or the days from ETD to ETA when both are given.' }, free_days: { type: 'integer', description: 'Free days at destination (detention / demurrage), when given.' },
      etd: { type: 'string', description: 'Next sailing / departure date, YYYY-MM-DD.' },
      routing: { type: 'string', description: 'Direct, or via which port (transhipment).' },
      carrier: { type: 'string', description: 'The shipping line or airline, its full name (MSC, Maersk, Emirates; AF/KLM → Air France-KLM, LH → Lufthansa, QR → Qatar Airways, EY → Etihad). Never the agent / forwarder that wrote the email, and never a terminal / port operator (DP World, AD Ports). Leave out when no carrier is named or the choice is still open.' },
      valid_until: { type: 'string', description: 'Rate valid until, YYYY-MM-DD.' },
      vendor_reference: { type: 'string', description: 'The agent\'s OWN quote number. Never our numbers (ENQ-…, VR-…, our job no.). Leave out when they give none.' },
      inclusions: { type: 'string' }, exclusions: { type: 'string', description: 'What is not included (subject to, excluding…), short.' },
      quote: { type: 'string', description: 'The few words in the email that give the price (copied, max 160 characters).' },
      summary: { type: 'string', description: 'One short sentence: what the agent offers.' },
      port_of_loading: { type: 'string', description: 'The port / airport of loading the agent quotes from (the first option\'s), when they name it, e.g. "Nhava Sheva", "Shanghai". Never an address.' },
      origin: { type: 'string', description: 'The origin place (city, country) the agent quotes from, when they name it.' },
      options: { type: 'array', description: 'ONLY when they offer two or more different choices for this shipment (two lines, direct and via, two loading ports, two services): every choice, the first one included, in their order. Leave out when there is one offer.',
        items: { type: 'object', properties: {
          label: { type: 'string', description: 'What makes this choice different, in a few words, e.g. "MSC direct", "CMA CGM via Colombo", "from Mundra". The customer sees it: never the agent\'s own company name or prices' },
          total: { type: 'number', description: 'Only a total the agent wrote for this option — never worked out; leave it out otherwise' }, currency: { type: 'string' }, carrier: { type: 'string' }, routing: { type: 'string' },
          transit_days: { type: 'integer' }, free_days: { type: 'integer' }, etd: { type: 'string', description: 'YYYY-MM-DD' }, valid_until: { type: 'string', description: 'YYYY-MM-DD' },
          port_of_loading: { type: 'string', description: 'The port / airport of loading of this choice, when the agent names it' }, port_of_discharge: { type: 'string', description: 'Only when it discharges at another port than asked' },
          charges: { type: 'array', items: { type: 'object', properties: { section: { type: 'string', enum: CHARGE_SECTIONS.map(([k]) => k) }, description: { type: 'string' }, basis: { type: 'string' },
            quantity: { type: 'number' }, amount: { type: 'number' }, currency: { type: 'string' }, minimum: { type: 'number' } }, required: ['section', 'description', 'amount', 'currency'] } },
        }, required: ['label', 'currency'] } },
    },
    required: ['has_rate', 'summary'],
  },
};

/** A terminal or port operator is not the shipping line (22 Nov: "DP World" came back as the line). */
const TERMINAL = /\b(dp\s*world|ad\s*ports?|abu\s*dhabi\s*ports?|khalifa\s*port|jebel\s*ali|port\s*rashid|terminal|cfs|gulftainer|psa|apm\s*terminals?|hutchison|icd)\b/i;
export const lineOnly = (v: string | null, agent?: string | null) => (v && (TERMINAL.test(v) || sameCompany(v, agent)) ? null : v);
/** 9 Dec: "Operinter" vs "OPERINTER VALENCIA S.L." — the agent's own name is never the carrier. */
export function sameCompany(a: string | null | undefined, b: string | null | undefined) {
  const k = (x: string) => x.toLowerCase().replace(/\b(s\.?l\.?|s\.?a\.?|l\.?l\.?c|ltd|limited|gmbh|inc|co|fze|fzco|llc)\b\.?/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  if (!a || !b) return false;
  const [x, y] = [k(a), k(b)];
  if (!x || !y) return false;
  if (x === y) return true;
  // the agent's name plus a place or company words ("operinter valencia", "connoisseur international distribution"),
  // but not words of a carrier's own business ("emirates shipping agency", "msc agency", "etihad cargo")
  const [short, long] = x.length < y.length ? [x, y] : [y, x], rest = long.startsWith(`${short} `) ? long.slice(short.length + 1).split(' ') : [];
  return short.length >= 4 && rest.length > 0 && !rest.some((w) => /^(logistics|shipping|cargo|skycargo|freight|agency|agencies|airlines?|airways|lines?|express|transport|forwarding|group)$/.test(w));
}

/** Raised when the reading changes: suggestions read the old way (not yet saved) are read again. */
const QUOTE_V = 7;                                                  // 7: rate tables by container size; a rate only in the options is still a rate (12 Dec)
const NOT_SAID = /^\s*(not\s+(stated|mentioned|given|specified|provided|included)|n\/?a|none|nil|-+)\b/i;
/** "Not stated in reply" and the like are no answer; "Direct (no transhipment stated)" → "Direct". */
export const blank = (v: string | null) => { if (!v || NOT_SAID.test(v)) return null; const s = v.replace(/\s*\([^)]*\b(not|no)\b[^)]*\bstated\)/i, '').trim(); return s || null; };

/**
 * The rate total and its charge lines. The vendor's all-in price wins: when the lines also hold the all-in line itself
 * ("all in 4500" + breakup 500 + 75 + 3925), that line is dropped. Lines that do not add up to the total are shown, not saved.
 */
export function settleTotal(total: number | null, currency: string | null, charges: any[], fx: Record<string, number | null> = {}) {
  const cent = (n: number) => Math.round(n * 100);
  const val = (l: any) => cent(Number(l.quantity) * Number(l.amount));
  const cur = currency || charges[0]?.currency || null;
  const lines = charges.filter((l) => l.currency === cur);
  const sum = (ls: any[]) => ls.reduce((t, l) => t + val(l), 0);
  if (lines.length && lines.length !== charges.length && cur) {
    // point 10 (1 Dec): lines in more than one currency are all kept, each in its own currency, with the Settings exchange rate to
    // the rate's currency shown — never added together as if they were one currency
    const xr = charges.map((l) => (l.currency ? fxRate(l.currency, cur, fx) : null));
    const missing = [...new Set(charges.filter((_, i) => xr[i] === null).map((l) => l.currency ?? '?'))];
    if (missing.length) return { total, currency: cur, lines: [] as any[], note: `No exchange rate from ${missing.join(', ')} to ${cur} in Settings — add it there to keep the lines` as string | null };
    const conv = charges.map((l, i) => ({ ...l, exchange_rate: xr[i] }));
    const all = Math.round(conv.reduce((t, l) => t + Number(l.quantity) * Number(l.amount) * Number(l.exchange_rate) * 100, 0)) / 100;
    const rates = [...new Set(charges.map((l) => l.currency).filter((c) => c !== cur))].map((c) => `1 ${c} = ${fxRate(c, cur, fx)} ${cur}`).join(', ');
    return { total: all, currency: cur, lines: conv, note: `Lines in ${[...new Set(charges.map((l) => l.currency))].join(' and ')}: the total is in ${cur} at the Settings rate (${rates})${total !== null && cent(total) !== cent(all) ? ` — the agent wrote ${cur} ${total.toLocaleString('en-US')}` : ''}` };
  }
  if (!lines.length || lines.length !== charges.length) return { total, currency: cur, lines: [] as any[], note: null as string | null };
  if (total === null) return { total: sum(lines) / 100, currency: cur, lines, note: null };
  if (sum(lines) === cent(total)) return { total, currency: cur, lines, note: null };
  // the all-in line listed together with its own breakup
  const allIn = lines.findIndex((l, i) => val(l) === cent(total) && sum(lines.filter((_, j) => j !== i)) === cent(total));
  if (allIn >= 0) return { total, currency: cur, lines: lines.filter((_, j) => j !== allIn), note: null };
  return { total, currency: cur, lines: [], note: `The charge lines add up to ${cur} ${(sum(lines) / 100).toLocaleString('en-US')}, not the ${cur} ${total.toLocaleString('en-US')} quoted — check the breakup` };
}

/** Is this amount written in the text (as 4500, 4,500, 4500.00 or 4.500,00 is not covered)? */
export function writtenIn(text: string, n: number) {
  const [i, d = ''] = String(n).split('.');
  const re = new RegExp(`(^|[^\\d.,])${i.replace(/\B(?=(\d{3})+$)/g, ',?')}${d ? `\\.${d}0*` : '(\\.0+)?'}(?![\\d]|[.,]\\d)`);
  return re.test(text);
}

const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };
const int = (v: unknown, max: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 && n <= max ? n : null; };
const date = (v: unknown) => { const s = String(v ?? '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) ? s : null; };
const txt = (v: unknown, max: number) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };

/** Cost is shown, so: someone who handles rate requests and sees cost. */
function canRead(actor: Actor) { return (actor.isSuperAdmin || actor.has('vendors.requests')) && actor.fin.buyingView; }

export async function readQuote(actor: Actor, emailId: string) {
  if (!isUuid(emailId)) throw notFound('Email');
  if (!canRead(actor)) throw forbidden('Only people who handle rate requests and see cost can read agent rates');
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e || !e.vendor_request_id || e.direction !== 'in') throw bad('This email is not a reply to a rate request');
  if ((await one('select service from vendor_requests where id = $1', [e.vendor_request_id]))?.service !== 'rate') throw bad('This email is about the booking, not a rate');
  await loadFile(actor, e.job_file_id);                                   // may this person open the enquiry?
  const old = await one(`select * from ai_suggestions where email_id = $1 and kind = 'quote'`, [emailId]);
  if (old) return { suggestion: old };                                    // read once
  const r = await one(`select r.*, v.name vendor_name from vendor_requests r join vendors v on v.id = r.vendor_id where r.id = $1`, [e.vendor_request_id]);
  const f = await one('select enquiry_ref, job_no, mode, direction, port_of_loading, port_of_discharge, origin, destination, gross_weight_kg, volume_cbm, chargeable_weight_kg from job_files where id = $1', [e.job_file_id]);
  // 9 Dec: per-kg charges are billed on the HIGHEST of gross, volumetric and chargeable weight — worked out here, never by the AI
  const kg = chargeableKg(f?.mode, f?.gross_weight_kg, f?.volume_cbm, f?.chargeable_weight_kg);

  const body = (await emailText(e)).slice(0, 12000);
  // 12 Dec: our containers — so a rate table with a price per container size (20GP / 40HQ) is read for the right column
  const conts = await q(`select size_type, count(*)::int n from job_file_containers where job_file_id = $1 and deleted_at is null group by size_type order by size_type`, [e.job_file_id]);
  const contText = conts.length ? `\nOur containers: ${conts.map((k: any) => `${k.n} x ${k.size_type}`).join(', ')}` : '';
  // 9 Dec: looked at even with no attachments counted — a screenshot pasted into the email is not counted as one
  const box = e.message_id
    ? await one('select ms_message_id from outlook_inbox where user_id = $1 and internet_message_id = $2 limit 1', [e.created_by, e.message_id]) : null;
  const att = box ? await readAttachments(e.created_by, box.ms_message_id).catch(() => ({ blocks: [], text: '', notes: [], names: [] }))
    : { blocks: [] as any[], text: '', notes: [] as string[], names: [] as string[] };
  const text = `Our rate request ${r.request_no} to ${r.vendor_name}: ${String(r.description ?? '').slice(0, 1500)}
Shipment: ${f?.mode ?? ''} ${[f?.origin || f?.port_of_loading, f?.destination || f?.port_of_discharge].filter(Boolean).join(' to ')}${f?.gross_weight_kg ? `, gross ${Number(f.gross_weight_kg)} kg` : ''}${f?.volume_cbm ? `, ${Number(f.volume_cbm)} CBM` : ''}${kg ? `, chargeable ${kg} kg (bill per-kg charges on this)` : ''}

${contText}

Their reply — from ${e.from_name ? `${e.from_name} <${e.from_addr}>` : e.from_addr}, subject: ${e.subject ?? ''}

${body || '(no text)'}`
    + (att.text ? `\n\n--- Attached files ---\n${att.text}` : '') + (att.blocks.length ? '\n\nThe attached PDF / pictures are included above: read them too.' : '');
  const { input: x, model } = await askWithTool(
    `You read an agent's or carrier's reply to a rate request from Reliance Freight Systems, a freight forwarder in Dubai, UAE.
Pick out the price they offer for this shipment. Use only what the email and attachments say — pictures too (a screenshot of a rate sheet is read like the sheet); never guess a price or fill from general knowledge.
Our own request text is often quoted below their reply: prices only count when the AGENT wrote them. Dates as YYYY-MM-DD (today is ${today()}; with no year, use the next such date).
Copy numbers EXACTLY as the agent wrote them. Never calculate: no multiplying, no adding. A total is only a total / all-in figure the agent wrote; when they wrote none, leave total out — the system adds up the charge lines. A charge line's amount is the RATE PER UNIT as written (e.g. GBP 2.90 per kg), never the line total; quantity is the number of units (the chargeable weight given above for per-kg, the CBM for per-CBM, the container count for per-container). A charge written only as one amount is basis "per shipment", quantity 1.
Charges the agent asks US to add for THEM ("please add profit for our office 0.10 EUR/KG min 50 EUR", handling fee for our office) are a cost to us: a charge line in every option (section "other"), with its minimum.
When the agent gives charges common to all (e.g. FOB / origin charges) and then extra charges per airline or per line ("AF/KLM: 0.27 EUR/KG fuel + 72 EUR non-eAWB", "LH: …", "QR: …", "Iberia: …"): that is ONE OPTION PER AIRLINE — label "Air France-KLM", "Lufthansa"…, carrier that airline, charge lines = the common charges + that airline's own extras + any charge asked for the agent's office. Never put such per-airline charges under "not included".
If they give several options (two carriers, direct and via, two loading ports…): the main fields are the FIRST option they list, and options lists every option (the first one too), each with its own charge lines (and its total only when they wrote one).
"All in 4500, breakup: 500 + 75 + 3925" → total 4500 and three charge lines (the all-in line is NOT a charge line).
Charges that apply to every option (e.g. origin charges listed once above several airline / carrier options) go into EVERY option's charge lines.
Keep every charge in the currency the agent wrote it in (EUR stays EUR, AED stays AED) — never convert.
Leave a field out when the email does not say it — never write "not stated", "N/A" or similar.
A rate TABLE (often pasted from Excel or as a picture): each row with its own carrier / ETD / routing is ONE OPTION. When the table has a price column per container size (20GP, 40GP, 40HQ / 40HC, 45HC…): use the column of OUR container size (40HQ = 40HC), the freight charge amount is that price per container and the quantity is the number of our containers of that size. Extra charge columns (e.g. "DPC / Drop off fee: USD400/800 CC" = 400 per 20', 800 per 40', collect at destination) are destination charge lines for our size; "INCLUDED" adds no line. A remark like "14 days free time" is free_days. A rate table always means has_rate true.`,
    att.blocks.length ? [...att.blocks, { type: 'text', text }] : text, TOOL, 1500, 9000);

  // checked here, never taken on trust
  // 9 Dec: a per-kg / per-CBM line — the amount is the rate (when the AI put the line total there and the vendor wrote the rate, the rate is
  // taken back), and the quantity is ours when it is higher (the vendor's when theirs is)
  const said = `${body}\n${att.text}`;
  const perUnit = (l: any) => {
    const unit = /\b(kg|kgs|kilo|kilos)\b/i.test(l.basis ?? '') ? 'kg' : /\b(cbm|m3|m³|w\/?m)\b/i.test(l.basis ?? '') ? 'cbm' : null;
    if (!unit) return l;
    let { amount, quantity } = l;
    if (quantity > 1) { const rate = Math.round((amount / quantity) * 10000) / 10000; if (writtenIn(said, amount) && writtenIn(said, rate)) amount = rate; }
    const ours = unit === 'kg' ? kg : f?.volume_cbm ? Math.max(Number(f.volume_cbm), f?.mode === 'sea_lcl' ? Number(f?.gross_weight_kg ?? 0) / 1000 : 0) : null;
    if (ours && ours > quantity) quantity = ours;
    return { ...l, amount, quantity };
  };
  // 9 Dec: "0.10 EUR/KG min 50 EUR" — under the minimum, the line becomes the minimum (worked out here, never by the AI)
  const atLeast = ({ minimum, ...l }: any) => (minimum && minimum > 0 && l.quantity * l.amount < minimum
    ? { ...l, description: `${l.description} (minimum; ${l.amount} × ${l.quantity} = ${Math.round(l.quantity * l.amount * 100) / 100})`, basis: 'per shipment', quantity: 1, amount: minimum } : l);
  const chargesOf = (a: unknown) => (Array.isArray(a) ? a : []).slice(0, 40).map((l: any) => ({
    section: CHARGE_SECTIONS.some(([k]) => k === l?.section) ? l.section : 'other', description: txt(l?.description, 200) ?? 'Charge', basis: txt(l?.basis, 60),
    quantity: num(l?.quantity) ?? 1, amount: num(l?.amount), currency: String(l?.currency ?? '').trim().toUpperCase().slice(0, 3) || null, minimum: num(l?.minimum),
  })).filter((l: any) => l.amount !== null).map(perUnit).map(atLeast);
  const charges = chargesOf(x?.charges);
  // 8 Dec: a total that is nowhere in the email was worked out by the AI (and often wrong) — then the lines are added up instead.
  // shortcut: a PDF / picture attachment can't be searched here, so its totals are trusted as read.
  // (an all-in total the AI also listed as one of the lines counts as written: settleTotal drops that line)
  const asWritten = (n: number | null, ls: any[]) => (n !== null && ls.length && !att.blocks.length && !writtenIn(said, n)
    && !ls.some((l) => Math.round(l.quantity * l.amount * 100) === Math.round(n * 100)) ? null : n);
  // 6 Dec: a vendor's lines in other currencies are what we pay — the BUYING rate for this shipment's direction
  const fx = fxFor(Object.fromEntries((await q(`select key, value from settings where key like 'fx\\_%'`)).map((r: any) => [String(r.key).slice(3), r.value === null ? null : Number(r.value)])), f?.direction, 'buy');
  let t: any = settleTotal(asWritten(num(x?.total), charges), String(x?.currency ?? '').trim().toUpperCase().slice(0, 3) || null, charges, fx);
  // 24 Nov (migration 043): the vendor's options, each its own rate — the person picks which go on the quotation
  const optsAll = (Array.isArray(x?.options) ? x.options.slice(0, 6) : []).map((o: any) => {
    const oc = chargesOf(o?.charges);
    const ot = settleTotal(asWritten(num(o?.total), oc), String(o?.currency ?? '').trim().toUpperCase().slice(0, 3) || null, oc, fx);
    return ot.total === null ? null : { label: txt(o?.label, 120) ?? 'Option', quoted_cost: ot.total, currency: ot.currency, currency_ok: isCurrency(ot.currency),
      charges: isCurrency(ot.currency) ? ot.lines : [], charges_seen: oc, note: ot.note, t: ot,
      carrier: lineOnly(blank(txt(o?.carrier, 120)), r.vendor_name), routing: blank(txt(o?.routing, 300)), transit_days: int(o?.transit_days, 365), free_days: int(o?.free_days, 365),
      etd: date(o?.etd), rate_valid_until: date(o?.valid_until) ?? date(x?.valid_until), pol: blank(txt(o?.port_of_loading, 80)), pod: blank(txt(o?.port_of_discharge, 80)) };
  }).filter(Boolean) as any[];
  // 12 Dec: the price only in the options (a rate table) — the first option is the main rate, not "no price"
  const first = !!x?.has_rate && t.total === null && optsAll.length ? optsAll[0] : null;
  if (first) t = first.t;
  const { total, currency } = t;
  const hasRate = !!x?.has_rate && total !== null;
  // our own numbers are not their reference; "not stated" is no answer
  const ours = [r.request_no, f?.enquiry_ref, f?.job_no].filter(Boolean).map((v: string) => v.toUpperCase());
  let ref = blank(txt(x?.vendor_reference, 80));
  if (ref && (ours.includes(ref.toUpperCase()) || /^(ENQ|VR|SI|SE|AI|AE)-/i.test(ref))) ref = null;
  const rate = hasRate ? {
    v: QUOTE_V, quoted_cost: total, currency, currency_ok: isCurrency(currency), charges: isCurrency(currency) ? t.lines : [], charges_seen: charges, note: t.note,
    transit_days: int(x?.transit_days, 365) ?? first?.transit_days ?? null, free_days: int(x?.free_days, 365) ?? first?.free_days ?? null, etd: date(x?.etd) ?? first?.etd ?? null,
    routing: blank(txt(x?.routing, 300)) ?? first?.routing ?? null, carrier: lineOnly(blank(txt(x?.carrier, 120)), r.vendor_name) ?? first?.carrier ?? null,
    rate_valid_until: date(x?.valid_until), vendor_reference: ref, inclusions: blank(txt(x?.inclusions, 2000)), exclusions: blank(txt(x?.exclusions, 2000)),
    quote: txt(x?.quote, 200), pol: blank(txt(x?.port_of_loading, 80)), origin: blank(txt(x?.origin, 120)),
  } : { v: QUOTE_V };
  if (hasRate && optsAll.length >= 2) (rate as any).options = optsAll.map(({ t: _t, ...o }) => o);
  const summary = txt(x?.summary, 300) ?? '';
  const unclear = hasRate ? [...(t.note ? [{ note: t.note }] : []), ...att.notes.map((n: string) => ({ note: n }))]
    : [{ note: txt(x?.no_rate_reason, 200) ?? (x?.has_rate || /\d{3,}/.test(String(x?.quote ?? ''))
      ? 'Prices are in this email but could not be read into a rate — open the email and enter the rate by hand' : 'No price in this reply') }];
  const s = await one(`insert into ai_suggestions (job_file_id, email_id, kind, vendor_request_id, status, summary, answers, unclear, model, read_by)
      values ($1, $2, 'quote', $3, $4, $5, $6, $7, $8, $9)
    on conflict (email_id, kind) do nothing returning *`,
    [e.job_file_id, emailId, r.id, hasRate ? 'open' : 'nothing', summary, JSON.stringify(rate ?? {}), JSON.stringify(unclear), model, actor.id]);
  // 7 Dec (point 12): the team hears what the AI found in the agent's email straight away — a rate to check, or a question
  if (s) await notifyGroup(pool(), null, e.job_file_id, hasRate ? 'agent_rate_read' : 'agent_query',
    `${r.vendor_name} (${r.request_no})${hasRate ? ' — check it and press Save rate' : `: ${String(unclear[0]?.note ?? summary).slice(0, 140)}`}`, { vendorRequestId: r.id, by: r.vendor_name }).catch(() => {});
  return { suggestion: s ?? await one(`select * from ai_suggestions where email_id = $1 and kind = 'quote'`, [emailId]) };
}

// ------------------------------------------------------------------ the box under "Rates and quotation"
export async function quoteBox(actor: Actor, fileId: string) {
  if (!isUuid(fileId)) throw notFound('Job File');
  if (!canRead(actor)) return { allowed: false };                          // rates are cost: nothing shown, nothing read
  await loadFile(actor, fileId);
  await linkOldReplies(fileId);
  // read the old way and not handled yet: read again (they show up as "not read yet" and the AI reads them by itself)
  await q(`delete from ai_suggestions where job_file_id = $1 and kind = 'quote' and status in ('open', 'nothing')
    and coalesce((answers->>'v')::int, 1) < ${QUOTE_V}`, [fileId]);
  const open = await q(`select s.id, s.email_id, s.summary, s.answers rate, s.unclear, s.created_at, e.from_name, e.from_addr, e.subject, e.sent_at,
      r.id request_id, r.request_no, r.status request_status, r.quoted_cost current_cost, r.currency current_currency, v.name vendor_name
    from ai_suggestions s join email_messages e on e.id = s.email_id join vendor_requests r on r.id = s.vendor_request_id join vendors v on v.id = r.vendor_id
    where s.job_file_id = $1 and s.kind = 'quote' and s.status = 'open' and r.service = 'rate' and r.status in ('requested', 'quoted') order by e.sent_at desc nulls last`, [fileId]);
  const noRate = await q(`select s.id, s.unclear, s.summary, e.sent_at, r.request_no, v.name vendor_name
    from ai_suggestions s join email_messages e on e.id = s.email_id join vendor_requests r on r.id = s.vendor_request_id join vendors v on v.id = r.vendor_id
    where s.job_file_id = $1 and s.kind = 'quote' and s.status = 'nothing' and r.status = 'requested'
      and not exists (select 1 from ai_suggestions s2 join email_messages e2 on e2.id = s2.email_id where s2.vendor_request_id = r.id and s2.kind = 'quote' and s2.id <> s.id and e2.sent_at > e.sent_at)
    order by e.sent_at desc`, [fileId]);
  const unread = await q(`select e.id, e.from_name, e.from_addr, e.subject, e.sent_at, r.request_no, v.name vendor_name
    from email_messages e join vendor_requests r on r.id = e.vendor_request_id join vendors v on v.id = r.vendor_id
    where e.job_file_id = $1 and e.direction = 'in' and r.service = 'rate' and r.status in ('requested', 'quoted')
      and not exists (select 1 from ai_suggestions s where s.email_id = e.id and s.kind = 'quote') order by e.sent_at desc nulls last limit 8`, [fileId])
    .then((rs) => rs.filter((m: any) => !isBounce(m)).slice(0, 5));          // a bounce linked before 23 Nov is not read
  // 7 Dec: a rate saved with only some of the vendor's options — the others can still be added (until the customer confirms)
  const f = await one('select stage from job_files where id = $1', [fileId]);
  const left = [];
  if (PRE_CONFIRM.includes(f?.stage ?? '')) {
    for (const s of await q(`select s.id, s.job_file_id, s.vendor_request_id, s.answers, s.applied_keys, r.request_no, v.name vendor_name
        from ai_suggestions s join vendor_requests r on r.id = s.vendor_request_id join vendors v on v.id = r.vendor_id
        where s.job_file_id = $1 and s.kind = 'quote' and s.status = 'applied' and jsonb_array_length(coalesce(s.answers->'options', '[]')) >= 2
        order by s.decided_at desc`, [fileId])) {
      const used = await usedOptions(s);
      const options = (s.answers.options as any[]).map((o, i) => ({ i, label: o.label, carrier: o.carrier ?? null, routing: o.routing ?? null, transit_days: o.transit_days ?? null,
        quoted_cost: o.quoted_cost, currency: o.currency, pol: o.pol ?? null })).filter((o) => !used.has(o.i));
      if (options.length) left.push({ id: s.id, request_no: s.request_no, vendor_name: s.vendor_name, options });
    }
  }
  return { allowed: true, configured: aiConfig().ready, open, no_rate: noRate, unread, left };
}

// ------------------------------------------------------------------ 3. Save rate / Dismiss
/** The rate-request fields from what the person checked (or one of the vendor's options). */
function fieldsOf(o: any, ch: any[], useCharges: boolean) {
  const fields: any = { quoted_cost: String(num(o.quoted_cost)), currency: String(o.currency).toUpperCase() };
  for (const k of ['transit_days', 'free_days']) fields[k] = o[k] === '' || o[k] === null || o[k] === undefined ? null : o[k];
  for (const k of ['etd', 'routing', 'carrier', 'rate_valid_until', 'vendor_reference', 'inclusions', 'exclusions']) fields[k] = o[k] ?? null;
  // the charge lines only when kept as the AI read them (adding up to the rate; point 10: other currencies at their exchange rate)
  const sum = Math.round(ch.reduce((t, l) => t + Number(l.quantity) * Number(l.amount) * Number(l.exchange_rate ?? 1) * 100, 0)) / 100;
  if (useCharges && ch.length && sum === num(o.quoted_cost) && ch.every((l) => l.currency === fields.currency || Number(l.exchange_rate) > 0)) {
    fields.charges = ch.map((l) => ({ section: l.section, description: l.description, basis: l.basis, quantity: String(l.quantity), amount: String(l.amount), currency: l.currency, exchange_rate: String(l.exchange_rate ?? 1) }));
    delete fields.quoted_cost;
  }
  return fields;
}

/** One of the vendor's options as its own route option + rate request (migration 043). Returns "VR-… (option n: label)". */
async function newOption(c: PoolClient, actor: Actor, fileId: string, requestId: string, o: any, useCharges: boolean) {
  const { addOption } = await import('./routing');
  const { vendorRequestAction } = await import('./vendorreqs');
  const full = await one(`select r.*, v.name vendor_name from vendor_requests r join vendors v on v.id = r.vendor_id where r.id = $1`, [requestId], c);
  const fr = await one('select * from job_files where id = $1', [fileId], c);
  const from = await one('select * from vendor_requests where id = $1', [requestId], c);   // option 1 exists once the first addOption ran
  const base = from.route_id ? await one('select * from enquiry_routes where id = $1', [from.route_id], c) : null;
  const route = await addOption(c, actor, fr, {
    origin_country: base?.origin_country ?? undefined, origin_city: base?.origin_city ?? fr.origin ?? undefined,
    pol: o.pol ?? base?.pol ?? fr.port_of_loading ?? undefined, destination_country: base?.destination_country ?? undefined,
    destination_city: base?.destination_city ?? fr.destination ?? undefined, pod: o.pod ?? base?.pod ?? fr.port_of_discharge ?? undefined,
    mode: base?.mode ?? fr.mode ?? undefined, cargo_description: base?.cargo_description ?? fr.cargo_description ?? undefined,
    label: String(o.label).slice(0, 200) });   // the customer sees it: never the vendor's name
  const nr = await one(`insert into vendor_requests (request_no, vendor_id, job_file_id, department_id, service, description, currency, created_by, rate_source, route_id, team_id)
      values ('VR-' || nextval('vendor_request_no_seq'), $1, $2, $3, 'rate', $4, $5, $6, $7, $8, $9) returning id, request_no`,
    [full.vendor_id, fileId, full.department_id, `${o.label} — option ${route.option_no}, from ${full.vendor_name}'s reply to ${full.request_no}\n\n${String(full.description ?? '').slice(0, 1500)}`,
     String(o.currency).toUpperCase(), actor.id, full.rate_source, route.id, full.team_id], c);
  await c.query(`insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1, $2, $3, $4, $5)`,
    [nr.id, 'Request created', `Another option the agent gave in the reply to ${full.request_no} (AI reading, checked)`, actor.id, actor.full_name]);
  await vendorRequestAction(actor, nr.id, { status: 'quoted', ...fieldsOf(o, o.charges ?? [], useCharges) }, c);
  return `${nr.request_no} (option ${route.option_no}: ${o.label})`;
}

/**
 * 7 Dec: the port of loading and origin are not asked from the customer — the vendor's email gives them. Empty ones on the
 * enquiry (and on the rate's route option) are filled from the saved rate; a different port is only noted, never overwritten.
 */
async function fillPlace(c: Db, actor: Actor, fileId: string, requestId: string, v: any) {
  const pol = typeof v.pol === 'string' && v.pol.trim() ? v.pol.trim().slice(0, 120) : null;
  const origin = typeof v.origin === 'string' && v.origin.trim() ? v.origin.trim().slice(0, 120) : null;
  if (!pol && !origin) return;
  const f = await one('select port_of_loading, origin from job_files where id = $1', [fileId], c);
  const set: [string, string, string][] = [];
  if (pol && !f.port_of_loading) set.push(['port_of_loading', pol, 'Port of loading']);
  if (origin && !f.origin) set.push(['origin', origin, 'Origin']);
  if (set.length) {
    await c.query(`update job_files set ${set.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1`, [fileId, ...set.map(([, x]) => x)]);
    for (const [, x, label] of set) await event(c, actor, fileId, { kind: 'edit', title: `${label} taken from the agent's email`, field: label, new_value: x });
  }
  if (pol && f.port_of_loading && f.port_of_loading.trim().toLowerCase() !== pol.toLowerCase()) {
    await event(c, actor, fileId, { kind: 'note', title: `The agent quotes from ${pol}; the enquiry says ${f.port_of_loading} — check before quoting` });
  }
  const r = await one('select route_id from vendor_requests where id = $1', [requestId], c);
  if (r?.route_id) await c.query(`update enquiry_routes set pol = coalesce(pol, $2), origin_city = coalesce(origin_city, $3), updated_at = now()
    where id = $1 and (pol is null or origin_city is null)`, [r.route_id, pol, origin]);
}

/** Which of the vendor's options are already on the enquiry: recorded when saved (option:N), else the same vendor's rate at that price. */
async function usedOptions(s: any, db?: Db) {
  const rec = (Array.isArray(s.applied_keys) ? s.applied_keys : []).map((k: unknown) => /^option:(\d+)$/.exec(String(k))?.[1]).filter(Boolean).map(Number);
  if (rec.length) return new Set<number>(rec);
  const opts: any[] = s.answers?.options ?? [];
  const rates = await q(`select quoted_cost, currency from vendor_requests where job_file_id = $1 and service = 'rate' and status <> 'cancelled'
    and vendor_id = (select vendor_id from vendor_requests where id = $2)`, [s.job_file_id, s.vendor_request_id], db);
  return new Set<number>(opts.map((o, i) => (rates.some((r: any) => Number(r.quoted_cost) === Number(o.quoted_cost) && r.currency === o.currency) ? i : -1)).filter((i) => i >= 0));
}

export async function applyQuote(actor: Actor, id: string, b: any) {
  if (!isUuid(id)) throw notFound('Suggestion');
  if (!canRead(actor)) throw forbidden('Only people who handle rate requests and see cost can save a rate');
  const s = await one(`select * from ai_suggestions where id = $1 and kind = 'quote'`, [id]);
  if (!s) throw notFound('Suggestion');
  if (s.status !== 'open') throw bad('This suggestion is already handled');
  const r = await one('select id, status, request_no from vendor_requests where id = $1', [s.vendor_request_id]);
  if (!['requested', 'quoted'].includes(r?.status)) throw new ApiError(409, 'VR_STATE', 'This rate request is no longer waiting for a rate');
  // 24 Nov (migration 043): with several options, `main` is the one saved on this request (the form shows it) and `extra`
  // the others that go on the quotation too, each as its own option with its own rate
  const opts: any[] = Array.isArray(s.answers?.options) ? s.answers.options : [];
  const mainNo = opts.length && Number.isInteger(b?.main) && opts[b.main] ? b.main : null;
  const base = mainNo !== null ? { ...(s.answers ?? {}), ...opts[mainNo] } : (s.answers ?? {});
  // what the person checked on the screen (they may have corrected the AI)
  const v = { ...base, ...(b?.rate ?? {}) };
  if (num(v.quoted_cost) === null) throw bad('Enter the rate');
  if (!isCurrency(v.currency)) throw bad(`Rate currency: ${currencyList()}`);
  const fields = fieldsOf(v, Array.isArray(base.charges) ? base.charges : [], !!b?.use_charges);
  const extra: number[] = [...new Set<number>((Array.isArray(b?.extra) ? b.extra : []).filter((i: unknown) => Number.isInteger(i) && opts[i as number] && i !== mainNo))];
  for (const i of extra) if (!isCurrency(opts[i].currency)) throw bad(`${opts[i].label}: the rate currency must be ${currencyList()}`);
  const { vendorRequestAction } = await import('./vendorreqs');
  const added: string[] = [];
  await tx(async (c) => {
    if (r.status === 'requested') await vendorRequestAction(actor, r.id, { status: 'quoted', ...fields }, c);
    else await vendorRequestAction(actor, r.id, { what: 'revise_rate', note: 'New rate from the agent\'s email (AI suggestion, checked)', ...fields }, c);
    await fillPlace(c, actor, s.job_file_id, r.id, v);
    if (extra.length) {
      const f = await loadFile(actor, s.job_file_id, c);
      const { canEdit } = await import('./jobfiles');
      if (!canEdit(actor, f)) throw forbidden('You cannot add options to this enquiry');
      for (const i of extra) added.push(await newOption(c, actor, f.id, r.id, opts[i], b?.use_charges !== false));
    }
    await c.query(`update ai_suggestions set status = 'applied', applied_keys = $2, decided_by = $3, decided_at = now() where id = $1`,
      [id, JSON.stringify([...Object.keys(fields), ...(added.length ? ['options'] : []), ...(opts.length ? [mainNo ?? 0, ...extra].map((i) => `option:${i}`) : [])]), actor.id]);
    await c.query(`insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1, $2, $3, $4, $5)`,
      [r.id, 'Rate filled in from the agent\'s email (AI suggestion, checked)', `${fields.currency} ${num(v.quoted_cost)}${added.length ? ` — other options added: ${added.join(', ')}` : ''}`, actor.id, actor.full_name]);
    await event(c, actor, s.job_file_id, { kind: 'note', title: `Rate saved from the agent's email — ${r.request_no}`, new_value: added.length ? `Also as options: ${added.join(', ')}` : 'AI suggestion, checked' });
  });
  return { ok: true, added };
}

export async function dismissQuote(actor: Actor, id: string) {
  if (!isUuid(id)) throw notFound('Suggestion');
  if (!canRead(actor)) throw forbidden();
  const s = await one(`select * from ai_suggestions where id = $1 and kind = 'quote'`, [id]);
  if (!s) throw notFound('Suggestion');
  await loadFile(actor, s.job_file_id);
  if (!['open', 'nothing'].includes(s.status)) throw bad('This suggestion is already handled');
  await q(`update ai_suggestions set status = 'dismissed', decided_by = $2, decided_at = now() where id = $1`, [id, actor.id]);
  return { ok: true };
}

/**
 * 27 Nov: the rate was saved without the vendor's split-up (the tick was off). Add the charge lines the AI read, later.
 * Only when they add up to the saved rate in its currency; the rate itself does not change (kept as a revision with its reason).
 */
export async function addSplitUp(actor: Actor, id: string) {
  if (!isUuid(id)) throw notFound('Suggestion');
  if (!canRead(actor)) throw forbidden('Only people who handle rate requests and see cost can change a rate');
  const s = await one(`select * from ai_suggestions where id = $1 and kind = 'quote' and status = 'applied'`, [id]);
  if (!s) throw notFound('Saved AI rate');
  const r = await one('select id, status, quoted_cost, currency from vendor_requests where id = $1', [s.vendor_request_id]);
  if (!r || !['quoted', 'confirmed'].includes(r.status)) throw new ApiError(409, 'VR_STATE', 'This rate is no longer open to change');
  if ((await one('select count(*)::int n from vendor_rate_charges where request_id = $1', [r.id])).n) throw bad('This rate already has its split-up');
  const opts: any[] = Array.isArray(s.answers?.options) && s.answers.options.length ? s.answers.options : [s.answers ?? {}];
  const sum = (ch: any[]) => Math.round(ch.reduce((t, l) => t + Number(l.quantity) * Number(l.amount) * Number(l.exchange_rate ?? 1) * 100, 0)) / 100;
  // the option that was saved: its lines add up to the saved rate (other currencies at their exchange rate)
  const o = opts.find((x) => Array.isArray(x.charges) && x.charges.length && sum(x.charges) === Number(r.quoted_cost) && x.charges.every((l: any) => l.currency === r.currency || Number(l.exchange_rate) > 0));
  if (!o) throw bad('The split-up the AI read does not add up to the saved rate — add the lines by hand on the request');
  const { vendorRequestAction } = await import('./vendorreqs');
  await vendorRequestAction(actor, r.id, { what: 'revise_rate', note: 'Split-up added from the agent\'s email (read by AI)', currency: r.currency,
    charges: o.charges.map((l: any) => ({ section: l.section, description: l.description, basis: l.basis, quantity: String(l.quantity), amount: String(l.amount), currency: l.currency, exchange_rate: String(l.exchange_rate ?? 1) })) });
  return { ok: true, lines: o.charges.length };
}

/**
 * 7 Dec: the vendor gave two options and only one was ticked when the rate was saved — add another one now, as its own option
 * with its own rate (the same as ticking it at the time). Allowed until the customer confirms.
 */
export async function addLeftOption(actor: Actor, id: string, b: any) {
  if (!isUuid(id)) throw notFound('Suggestion');
  if (!canRead(actor)) throw forbidden('Only people who handle rate requests and see cost can add an agent\'s option');
  const i = Number(b?.option);
  const added = await tx(async (c) => {
    const s = await one(`select * from ai_suggestions where id = $1 and kind = 'quote' for update`, [id], c);
    if (!s) throw notFound('Suggestion');
    if (s.status !== 'applied') throw bad('Save the agent\'s rate first');
    const opts: any[] = Array.isArray(s.answers?.options) ? s.answers.options : [];
    if (!Number.isInteger(i) || !opts[i]) throw bad('Choose the option to add');
    const used = await usedOptions(s, c);
    if (used.has(i)) throw bad(`${opts[i].label} is already on this enquiry`);
    if (!isCurrency(opts[i].currency)) throw bad(`${opts[i].label}: the rate currency must be ${currencyList()}`);
    const f = await loadFile(actor, s.job_file_id, c, true);
    const { canEdit } = await import('./jobfiles');
    if (!canEdit(actor, f)) throw forbidden('You cannot add options to this enquiry');
    const r = await one('select id, request_no from vendor_requests where id = $1', [s.vendor_request_id], c);
    const one_ = await newOption(c, actor, f.id, r.id, opts[i], true);
    await c.query(`update ai_suggestions set applied_keys = $2 where id = $1`,
      [id, JSON.stringify([...(Array.isArray(s.applied_keys) ? s.applied_keys.filter((k: unknown) => !/^option:/.test(String(k))) : []), ...[...used, i].map((n) => `option:${n}`)])]);
    await c.query(`insert into vendor_request_events (request_id, title, details, user_id, user_name) values ($1, $2, $3, $4, $5)`,
      [r.id, 'Another option from the agent\'s email added', one_, actor.id, actor.full_name]);
    await event(c, actor, f.id, { kind: 'note', title: `Agent's other option added — ${r.request_no}`, new_value: one_ });
    return one_;
  });
  return { ok: true, added };
}
