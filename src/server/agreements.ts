/**
 * 12 Dec: trade agreements (CEPA) — each agreement's tariff schedule (e.g. the UAE–India CEPA "Tariff Concessions" Excel):
 * every HS code with the normal duty, its category and the duty for Year 1 … Year 10. Uploaded on Commercials → HS codes
 * (check first, then import); a newer file for the same agreement replaces its codes. Today's rate is worked out from the date
 * the Year 1 rates apply — no yearly update. Shown in the HS check (enquiry and HS codes page).
 */
import { Actor } from './auth';
import { audit, bad, forbidden, one, q, tx } from './db';
import { canManageHs, pad } from './hscodes';

const ISO = /^[A-Z]{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** What the categories of the UAE schedules mean (the file's own "Abbreviations" sheet is used when it has one). */
const CATEGORIES: Record<string, string> = {
  A: 'Duty removed', B: 'Duty removed over a few years', C: 'Duty cut each year until 0% (5 years)', D: 'Duty cut each year until 0% (7 years)',
  E: 'Duty cut each year until 0% (10 years)', TR: 'Duty reduced, not removed', F: 'No reduction — normal duty stays', G: 'Prohibited in the UAE',
  H: 'Special goods — the agreement does not apply', X: 'Excluded — normal duty stays' };

function text(v: any): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return String(v.text ?? v.result ?? (v.richText ? v.richText.map((t: any) => t.text).join('') : ''));
  return String(v);
}
/** "5", "4.5", "Prohibited", "Special goods" — numbers as written, words tidied. */
const cell = (v: any) => { const s = text(v).replace('%', '').trim(); if (!s) return ''; const n = Number(s); return Number.isFinite(n) ? String(n) : s.replace(/^prohibited$/i, 'Prohibited').replace(/^special goods$/i, 'Special goods'); };

/** Which Year column applies on a day: Year 1 from year1_from, Year 2 a year later … (before Year 1 starts: Year 1; after the last: the last). */
export function yearOn(year1From: string | null, onDay: string, years: number) {
  if (!year1From || !years) return 1;
  const [y1, m1, d1] = year1From.split('-').map(Number), [y, m, d] = onDay.split('-').map(Number);
  const n = y - y1 - (m < m1 || (m === m1 && d < d1) ? 1 : 0) + 1;
  return Math.min(Math.max(n, 1), years);
}
/** Today's rate on a code of an agreement: { rate, year, next } — next is the next change ("0% from 1 May 2027"). */
export function rateToday(a: { year1_from: string | null }, r: { base: string | null; years: string[] }, onDay = new Date().toISOString().slice(0, 10)) {
  const ys = r.years ?? [];
  if (!ys.length) return { rate: r.base ?? '', year: null as number | null, next: null as string | null };
  const i = yearOn(a.year1_from, onDay, ys.length);
  let next: string | null = null;
  if (a.year1_from) for (let j = i; j < ys.length; j++) if (ys[j] !== ys[i - 1]) {
    const [y, m, d] = a.year1_from.split('-').map(Number);
    next = `${ys[j]}${/^\d/.test(ys[j]) ? '%' : ''} from ${new Date(Date.UTC(y + j, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
    break;
  }
  return { rate: ys[i - 1], year: i, next };
}

export async function listAgreements() {
  return q(`select id, name, partner_country, (select name from countries where code = a.partner_country) partner_name, direction, in_force::text in_force,
      year1_from::text year1_from, categories, file_name, codes, loaded_at, loaded_by from trade_agreements a order by name`);
}

/** Read the schedule (.xlsx as base64): the sheet with the HS code, the category ("Offer") and the Year columns. */
async function readSchedule(b: any) {
  const raw = String(b?.file ?? '');
  if (!raw) throw bad('Choose the agreement\'s tariff schedule (.xlsx)');
  const buf = Buffer.from(raw.replace(/^data:[^,]*,/, ''), 'base64');
  if (buf.length > 4 * 1024 * 1024) throw bad('The file is bigger than 4 MB');
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { throw bad('This is not an Excel file (.xlsx)'); }
  let ws: any = null, head = 0, col: Record<string, number> = {}, yearCols: number[] = [];
  for (const s of wb.worksheets) for (let r = 1; r <= 15 && !ws; r++) {
    const names = ((s.getRow(r).values as any[]) ?? []).map((v) => text(v).replace(/\s+/g, ' ').trim().toLowerCase());
    const find = (re: RegExp) => names.findIndex((n) => re.test(n));
    const code = find(/^(product|hs ?code|tariff line|code)\b/), cat = find(/^(offer|category|staging)/), y1 = find(/^year 1$/);
    if (code > 0 && cat > 0 && y1 > 0) {
      ws = s; head = r;
      col = { code, desc: find(/^desc/), base: find(/(tariff|base|mfn).*(%|rate)|^(uae )?tariff/), cat };
      yearCols = names.map((n, i) => (/^year \d+$/.test(n) ? i : -1)).filter((i) => i > 0);
    }
  }
  if (!ws) throw bad('No tariff schedule found — a sheet with the columns "Product" (HS code), "Offer" (category) and "Year 1" … is needed');
  const rows = new Map<string, { code: string; description: string | null; base: string; category: string; years: string[] }>();
  const problems: string[] = [];
  let fixed = 0;
  ws.eachRow((r: any, i: number) => {
    if (i <= head) return;
    const v = r.values as any[];
    const rawCode = text(v[col.code]).replace(/[^0-9]/g, '');
    if (!rawCode) return;
    const code = pad(rawCode);
    if (code.length !== 8) { if (problems.length < 20) problems.push(`Row ${i}: "${text(v[col.code])}" is not an 8-digit HS code`); return; }
    if (code !== rawCode) fixed++;
    rows.set(code, { code, description: col.desc > 0 ? text(v[col.desc]).trim().slice(0, 300) || null : null, base: col.base > 0 ? cell(v[col.base]) : '',
      category: text(v[col.cat]).trim().toUpperCase(), years: yearCols.map((j) => cell(v[j])) });
  });
  // the meaning of each category, from the file's "Category / Category Details" table (English)
  const categories: Record<string, string> = {};
  for (const s of wb.worksheets) s.eachRow((r: any) => {
    const v = ((r.values as any[]) ?? []).map((x) => text(x).trim()).filter(Boolean);
    if (v.length === 2 && /^[A-Z]{1,3}$/.test(v[0]) && /[a-z]/i.test(v[1]) && /^[\x20-\x7E ’']+$/.test(v[1])) categories[v[0]] = v[1].replace(/ /g, ' ').trim();
  });
  return { rows: [...rows.values()], fixed, problems, categories, years: yearCols.length };
}

/** Check (preview) or import an agreement's schedule. b: { file, name (file name), preview, agreement: { id? | name, partner_country, direction, in_force, year1_from } } */
export async function importAgreement(actor: Actor, b: any) {
  if (!canManageHs(actor)) throw forbidden('Only the Super Admin or the Commercials Manager loads trade agreements');
  const a = b?.agreement ?? {};
  const name = String(a.name ?? '').trim().slice(0, 80);
  const partner = String(a.partner_country ?? '').trim().toUpperCase();
  const direction = a.direction === 'from_uae' ? 'from_uae' : 'into_uae';
  if (!name) throw bad('Give the agreement a name, e.g. UAE–India CEPA');
  if (!ISO.test(partner)) throw bad('Choose the partner country');
  for (const [k, l] of [['in_force', 'In force from'], ['year1_from', 'Year 1 rates apply from']] as const)
    if (a[k] && !DAY.test(String(a[k]))) throw bad(`${l}: choose a date`);
  if (!a.year1_from) throw bad('Year 1 rates apply from: choose the date');
  const s = await readSchedule(b);
  if (!s.rows.length) throw bad('No HS codes found in the file');
  const byCat: Record<string, number> = {};
  for (const r of s.rows) byCat[r.category || '—'] = (byCat[r.category || '—'] ?? 0) + 1;
  const categories = { ...CATEGORIES, ...s.categories };
  const today = new Date().toISOString().slice(0, 10);
  const year = yearOn(a.year1_from, today, s.years);
  const matched = Number((await one(`select count(*) n from hs_tariff where code = any($1)`, [s.rows.map((r) => r.code)])).n);
  const summary = { codes: s.rows.length, by_category: byCat, fixed: s.fixed, problems: s.problems, years: s.years, year_today: year,
    in_our_list: matched, categories, sample: s.rows.slice(0, 5).map((r) => ({ ...r, today: rateToday({ year1_from: a.year1_from }, r, today) })) };
  if (b.preview) return { preview: true, ...summary };
  const id = await tx(async (c) => {
    const row = await one(`insert into trade_agreements (name, partner_country, direction, in_force, year1_from, categories, file_name, codes, loaded_at, loaded_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9)
      on conflict (name) do update set partner_country = excluded.partner_country, direction = excluded.direction, in_force = excluded.in_force,
        year1_from = excluded.year1_from, categories = excluded.categories, file_name = excluded.file_name, codes = excluded.codes, loaded_at = now(), loaded_by = excluded.loaded_by
      returning id`, [name, partner, direction, a.in_force || null, a.year1_from, JSON.stringify(categories), String(b?.name ?? '').slice(0, 120) || null, s.rows.length, actor.full_name], c);
    await c.query('delete from trade_agreement_rates where agreement_id = $1', [row.id]);
    for (let i = 0; i < s.rows.length; i += 2000) {
      const part = s.rows.slice(i, i + 2000);
      await c.query(`insert into trade_agreement_rates (agreement_id, code, description, base, category, years)
        select $1, x.code, x.description, x.base, x.category, array(select jsonb_array_elements_text(x.years))
        from jsonb_to_recordset($2::jsonb) as x(code text, description text, base text, category text, years jsonb)`, [row.id, JSON.stringify(part)]);
    }
    await audit(c, actor, { entity_type: 'setting', entity_id: null, action: 'Trade agreement loaded', sensitivity: 'admin',
      new_value: `${name}: ${s.rows.length} HS codes (${Object.entries(byCat).map(([k, n]) => `${k} ${n}`).join(', ')}), Year 1 rates from ${a.year1_from}` });
    return row.id;
  });
  return { preview: false, id, ...summary, agreements: await listAgreements() };
}

export type AgreementLine = { agreement: string; partner_country: string; partner_name: string | null; direction: string; category: string; meaning: string | null;
  base: string | null; rate: string; year: number | null; next: string | null; codes?: number; low?: string; high?: string };

/**
 * The agreement rates for a checked HS code (8 digits) or heading (4 / 6 digits: the lowest–highest rate today under it).
 * Customs on 10 / 12 digits are checked on their first 8.
 */
export async function agreementLines(key: string): Promise<AgreementLine[]> {
  const heading = key.length < 8;
  const rows = await q(`select a.name agreement, a.partner_country, (select name from countries where code = a.partner_country) partner_name, a.direction,
      a.year1_from::text year1_from, a.categories, r.code, r.base, r.category, r.years
    from trade_agreement_rates r join trade_agreements a on a.id = r.agreement_id
    where ${heading ? 'r.code like $1 || \'%\'' : 'r.code = $1'} order by a.name, r.code limit 2000`, [key]);
  const out = new Map<string, AgreementLine>();
  for (const r of rows) {
    const t = rateToday(r, r);
    const prev = out.get(r.agreement);
    if (!prev) { out.set(r.agreement, { agreement: r.agreement, partner_country: r.partner_country, partner_name: r.partner_name, direction: r.direction, category: r.category,
      meaning: r.categories?.[r.category] ?? CATEGORIES[r.category] ?? null, base: r.base, rate: t.rate, year: t.year, next: t.next, codes: 1, low: t.rate, high: t.rate }); continue; }
    prev.codes = (prev.codes ?? 1) + 1;
    const n = Number(t.rate);
    if (Number.isFinite(n)) { if (!Number.isFinite(Number(prev.low)) || n < Number(prev.low)) prev.low = t.rate; if (!Number.isFinite(Number(prev.high)) || n > Number(prev.high)) prev.high = t.rate; }
  }
  return [...out.values()];
}
