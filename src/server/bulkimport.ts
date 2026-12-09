/**
 * Bulk upload of customers and agents from the Excel template (Customers, Agents, Agent coverage, Agent teams).
 * 9 Dec: a customer's (an agent's) contacts are on the same sheet — more contacts = more rows with the same name.
 * Files made with the older template (separate "Customer contacts" / "Agent contacts" sheets) still upload. Two steps with the same rules: "Check" reads the file and says, row by row, what would happen
 * (new / already there / problem) without saving anything; "Import" saves the good rows in one go.
 *
 * Never a duplicate: a customer or vendor whose name (or customer code) already exists is matched, not created again —
 * only its empty fields are filled, and a contact whose email is already on that customer is skipped.
 * A customer's main Salesman is set only when it has none (changing owners stays with the Commercials Manager).
 */
import { Actor } from './auth';
import { audit, bad, forbidden, q, tx } from './db';
import { MASTERS, VENDOR_TYPES } from '../lib/masters';
import { parseField } from './masters';
import { salute } from './contacts';
import { ensurePortsLoaded } from './ports';
import { canManageCoverage } from './agents';

export const MAX_ROWS = 1000;
const SHEETS = { customers: 'Customers', contacts: 'Customer contacts', vendors: 'Agents', agentContacts: 'Agent contacts', coverage: 'Agent coverage', teams: 'Agent teams' } as const;
// 9 Dec: contacts as in the old system's Party Maintenance — Salute, Name, Designation, Office phone, Mobile, Email (no fax)
const SALUTE_COL = 'Salute (Mr / Ms / Mrs / Dr)';
// 9 Dec: one sheet for a customer and its contacts (people would not fill a second sheet) — same for agents
const CONTACT_COLS = [SALUTE_COL, 'Contact name', 'Designation', 'Office phone', 'Mobile', 'Contact email'];
const COLS = {
  customers: ['Customer name*', 'Code', 'TRN', 'Main salesman (email)', 'Other salesmen (emails, commas)', 'Company email', 'Address', 'Standing instructions', 'Remarks',
    ...CONTACT_COLS, 'Main contact (Yes/No)', 'On emails (To / CC / Not by default)'],
  contacts: ['Customer name*', SALUTE_COL, 'Contact name*', 'Designation', 'Office phone', 'Mobile', 'Email', 'Main contact (Yes/No)', 'On emails (To / CC / Not by default)', 'Remarks'],
  agentContacts: ['Agent name*', SALUTE_COL, 'Contact name*', 'Designation', 'Office phone', 'Mobile', 'Email', 'Remarks'],
  vendors: ['Agent name*', 'Type*', 'TRN', 'Company email', 'Address', 'Remarks', ...CONTACT_COLS],
  // 23 Nov (migration 038): a vendor's departments — the rate request for that mode / direction goes to the team's email
  teams: ['Agent name*', 'Team name*', 'Email*', 'CC emails (commas)', 'Contact person', 'Phone', 'Modes (FCL, LCL, Air, Road, Courier — empty = all)', 'Direction (Import, Export, Cross trade — empty = all)', 'Note'],
  coverage: ['Agent name*', 'Covers* (Port / Country / Region)', 'Where* (port code, country or region name)', 'Modes (FCL, LCL, Air, Road, Courier — empty = all)', 'Side (Origin / Destination / Both)', 'Priority (Preferred / Normal / Backup)', 'Note'],
};
const MODE_WORDS: Record<string, string> = { fcl: 'sea_fcl', 'sea fcl': 'sea_fcl', lcl: 'sea_lcl', 'sea lcl': 'sea_lcl', air: 'air', road: 'road', courier: 'courier' };
const lc = (s: unknown) => String(s ?? '').trim().toLowerCase();

export type RowResult = { row: number; name: string; status: 'new' | 'exists' | 'problem'; note: string };
type Sheet = { name: string; rows: RowResult[] };

// ---------------------------------------------------------------- the template
/** 9 Dec: two templates — one for customers, one for agents (either file uploads the same way). */
export async function template(actor: Actor, kind: 'customers' | 'agents' = 'customers') {
  if (!actor.isSuperAdmin && !actor.has(kind === 'customers' ? 'customers.manage' : 'vendors.manage')) throw forbidden();
  const cust = kind === 'customers';
  await ensurePortsLoaded();
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'RFS CRM';
  const read = wb.addWorksheet('Read me');
  read.columns = [{ width: 110 }];
  for (const line of [
    `RFS CRM — bulk upload of ${cust ? 'customers' : 'agents'}`,
    '',
    'Columns with * are required. Do not change the column headings.',
    'Then: Administration → Bulk upload → choose this file → Check. You see, row by row, what will happen. Nothing is saved until you press Import.',
    '',
    ...(cust ? [
    'Customers: one row per customer, with its contact person on the same row (Salute, Contact name, Designation, Office phone, Mobile, Contact email).',
    '   More contacts for the same customer: add more rows with the same Customer name and fill only the contact columns.',
    '   Main salesman: the salesman\'s email in RFS CRM (see the Lists sheet). Other salesmen: emails separated by commas.',
    '   A customer whose name or code is already in RFS CRM is not added again: only its empty fields are filled in.',
    '   Its main salesman is set only if it has none yet. Salute: Mr, Ms, Mrs, Miss or Dr. A contact needs a phone (office or mobile) or an email.',
    '   On emails: To = always in To, CC = always in CC, Not by default = offered but not ticked. A contact whose email is already there is skipped.',
  ] : [
    'Agents: one row per agent, with its contact person on the same row — more contacts = more rows with the same Agent name.',
    '   Type: choose from the list (Shipping line, Airline, Freight agent, Overseas agent, …).',
    'Agent teams: an agent\'s departments, one row per team (e.g. Sea FCL team, Air import team, Cross trade team). Rate requests for that',
    '   mode / direction go to the team\'s email (its CC emails copied). A team already there for that agent (same name) is updated, not added twice.',
    'Agent coverage: where each agent works — one row per port, country or region.',
    '   Covers = Port → Where = the port code (e.g. DEHAM for Hamburg, INMAA for Chennai). Covers = Country → Where = the country name (e.g. Germany).',
    '   Covers = Region → Where = the region name from Commercials → Ports & regions (e.g. North Europe).',
  ]), '', `Up to ${MAX_ROWS} rows per sheet in one file.`]) read.addRow([line]);
  read.getRow(1).font = { bold: true, size: 14 };
  // lists for the drop-downs
  const lists = wb.addWorksheet('Lists');
  const salesmen = await q(`select u.full_name, u.email from users u join roles r on r.id = u.role_id where r.code = 'sales' and u.is_active and u.deleted_at is null order by u.full_name`);
  const regions = await q('select name from regions where is_active order by name');
  const cols: [string, string[]][] = [
    ['Salesmen (email)', salesmen.map((s) => s.email)], ['Salesman name', salesmen.map((s) => s.full_name)],
    ['Agent types', VENDOR_TYPES.map((o) => o.label)], ['Yes / No', ['Yes', 'No']], ['On emails', ['To', 'CC', 'Not by default']],
    ['Covers', ['Port', 'Country', 'Region']], ['Side', ['Both', 'Origin', 'Destination']], ['Priority', ['Preferred', 'Normal', 'Backup']],
    ['Regions', regions.map((r) => r.name)], ['Salute', ['Mr', 'Ms', 'Mrs', 'Miss', 'Dr']],
  ];
  cols.forEach(([h, vals], i) => { lists.getCell(1, i + 1).value = h; lists.getCell(1, i + 1).font = { bold: true }; vals.forEach((v, j) => { lists.getCell(j + 2, i + 1).value = v; }); lists.getColumn(i + 1).width = 28; });
  const ref = (i: number, n: number) => `Lists!$${String.fromCharCode(65 + i)}$2:$${String.fromCharCode(65 + i)}$${Math.max(2, n + 1)}`;
  const add = (key: keyof typeof COLS, drops: Record<number, string>) => {
    const ws = wb.addWorksheet(SHEETS[key]);
    ws.addRow(COLS[key]);
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F2A4A' } };
    ws.columns.forEach((c, i) => { c.width = Math.min(45, Math.max(16, COLS[key][i].length + 4)); });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const [col, formula] of Object.entries(drops))
      for (let r = 2; r <= MAX_ROWS + 1; r++) ws.getCell(r, Number(col)).dataValidation = { type: 'list', allowBlank: true, formulae: [formula] };
  };
  if (cust) add('customers', { 4: ref(0, salesmen.length), 10: ref(9, 5), 16: ref(3, 2), 17: ref(4, 3) });
  else {
    add('vendors', { 2: ref(2, VENDOR_TYPES.length), 7: ref(9, 5) });
    add('coverage', { 2: ref(5, 3), 5: ref(6, 3), 6: ref(7, 3) });
    add('teams', {});
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------------------------------------------------------------- reading the file
function cellText(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if ('text' in v) return String(v.text ?? '');                       // hyperlink (emails)
    if ('richText' in v) return v.richText.map((t: any) => t.text).join('');
    if ('result' in v) return String(v.result ?? '');                   // formula
    return '';
  }
  return String(v);
}
async function readBook(buf: Buffer) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { throw bad('This is not an Excel file (.xlsx). Download the template and fill that in.'); }
  const out: Record<keyof typeof SHEETS, { row: number; v: Record<string, string> }[]> = { customers: [], contacts: [], vendors: [], agentContacts: [], coverage: [], teams: [] };
  for (const key of Object.keys(SHEETS) as (keyof typeof SHEETS)[]) {
    // 9 Dec: "Vendor" became "Agent" — a template downloaded before still reads
    const ws = wb.getWorksheet(SHEETS[key]) ?? wb.getWorksheet(SHEETS[key].replace('Agent', 'Vendor'));
    if (!ws) continue;
    const head: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { head[i] = lc(cellText(c.value)).replace(/\*/g, '').replace(/\bvendor\b/, 'agent').trim(); });
    // 9 Dec: a template from before — "Role" is now "Designation"
    head.forEach((h, i) => { if (h === 'role') head[i] = 'designation'; });
    // 9 Dec: an older Customers / Agents sheet — the company email, and its contact person becomes the first contact
    if (key === 'customers' || key === 'vendors')
      head.forEach((h, i) => { head[i] = ({ email: 'company email', 'contact person': 'contact name', 'contact number': 'office phone' } as Record<string, string>)[h] ?? h; });
    const want = COLS[key].map((h) => lc(h).replace(/\*/g, '').trim());
    const pos = want.map((h) => head.indexOf(h));
    if (pos[0] < 0) throw bad(`The sheet "${SHEETS[key]}" has changed column headings. Download a fresh template.`);
    ws.eachRow({ includeEmpty: false }, (r, n) => {
      if (n === 1) return;
      const v: Record<string, string> = {};
      want.forEach((h, i) => { v[h] = pos[i] > 0 ? cellText(r.getCell(pos[i]).value).trim() : ''; });
      if (Object.values(v).some((x) => x)) out[key].push({ row: n, v });
    });
    if (out[key].length > MAX_ROWS) throw bad(`"${SHEETS[key]}" has ${out[key].length} rows — up to ${MAX_ROWS} per file. Split it into smaller files.`);
  }
  // 9 Dec: the contacts on the Customers / Agents rows become contact rows; the first row of a name is the customer (agent)
  const split = (key: 'customers' | 'vendors', ck: 'contacts' | 'agentContacts') => {
    const firsts: typeof out.customers = [], seen = new Set<string>();
    const from: Record<string, string> = { [col(ck, 0)]: '', salute: 'Salute', 'contact name': 'Contact name', designation: 'Designation', 'office phone': 'Office phone',
      mobile: 'Mobile', email: 'Contact email', 'main contact (yes/no)': 'Main contact', 'on emails (to / cc / not by default)': 'On emails' };
    const derived: typeof out.contacts = [];
    for (const r of out[key]) {
      const name = r.v[col(key, 0)];
      if (!seen.has(lc(name)) || !name) { seen.add(lc(name)); firsts.push(r); }
      if (!CONTACT_COLS.some((h) => cell(key, r.v, h.split(' (')[0]))) continue;
      const v: Record<string, string> = {};
      COLS[ck].forEach((h, i) => { const k = col(ck, i); const f = from[k] ?? from[k.split(' (')[0]]; v[k] = i === 0 ? name : f ? cell(key, r.v, f) : ''; });
      derived.push({ row: r.row, v });
    }
    out[key] = firsts;
    out[ck] = [...derived, ...out[ck]];
  };
  split('customers', 'contacts');
  split('vendors', 'agentContacts');
  return out;
}
const col = (key: keyof typeof COLS, i: number) => lc(COLS[key][i]).replace(/\*/g, '').trim();
/** A cell by the start of its heading ("Office phone"), so a column added in between never shifts the others. */
const cell = (key: keyof typeof COLS, v: Record<string, string>, start: string) => v[col(key, COLS[key].findIndex((h) => lc(h).startsWith(lc(start))))] ?? '';
/** The contact fields both contact sheets share: salute, name, designation, office phone, mobile, email. */
function contactOf(key: 'contacts' | 'agentContacts', v: Record<string, string>) {
  const who = cell(key, v, 'Contact name');
  if (!who) throw bad('Contact name is required');
  if (who.length > 120) throw bad('Contact name is too long');
  const phone = (label: string, k: string) => { const x = cell(key, v, label); return x ? String(parseField({ key: k, label, type: 'phone', max: 30 } as any, x)) : null; };
  const email = cell(key, v, 'Email') ? String(parseField({ key: 'email', label: 'Email', type: 'email' } as any, cell(key, v, 'Email'))) : null;
  const out = { salutation: salute(cell(key, v, 'Salute')), full_name: who, role: cell(key, v, 'Designation').slice(0, 80) || null,
    phone: phone('Office phone', 'phone'), mobile: phone('Mobile', 'mobile'), email, remarks: cell(key, v, 'Remarks').slice(0, 500) || null };
  if (!out.phone && !out.mobile && !out.email) throw bad('A phone (office or mobile) or an email is needed');
  return out;
}

// ---------------------------------------------------------------- check (and import)
/** Check the file (apply = false) or import it (apply = true). Both give the same row-by-row result. */
export async function bulkUpload(actor: Actor, b: any, apply: boolean) {
  const canCust = actor.isSuperAdmin || actor.has('customers.manage');
  const canVend = actor.isSuperAdmin || actor.has('vendors.manage');
  if (!canCust && !canVend) throw forbidden();
  const isManager = actor.isSuperAdmin || actor.has('commercial.manage');
  const raw = String(b?.file ?? '');
  if (!raw) throw bad('Choose the Excel file');
  const buf = Buffer.from(raw.replace(/^data:[^,]*,/, ''), 'base64');
  if (buf.length > 5 * 1024 * 1024) throw bad('The file is bigger than 5 MB. Split it into smaller files.');
  const data = await readBook(buf);
  if (!Object.values(data).some((x) => x.length)) throw bad('The file has no rows to upload. Fill in the template first.');
  await ensurePortsLoaded();

  // everything needed to check, loaded once
  const custs = await q(`select id, name, code, trn, email, contact_person, contact_number, address, service_instructions, remarks from customers where deleted_at is null`);
  const byName = new Map(custs.map((c) => [lc(c.name), c])), byCode = new Map(custs.filter((c) => c.code).map((c) => [lc(c.code), c]));
  const owners = await q(`select customer_id, user_id, is_main from customer_salesmen where removed_at is null`);
  const sales = await q(`select u.id, lower(u.email) email, lower(u.full_name) full_name, u.full_name name from users u join roles r on r.id = u.role_id
    where r.code = 'sales' and u.is_active and u.deleted_at is null`);
  const findSales = (s: string) => sales.find((x) => x.email === lc(s) || x.full_name === lc(s));
  const contacts = await q(`select customer_id, lower(email) email, is_primary from customer_contacts where deleted_at is null`);
  const vends = await q(`select id, name, vendor_type, trn, contact_person, contact_number, email, address, remarks from vendors where deleted_at is null`);
  const vByName = new Map(vends.map((v) => [String(v.name).trim().toUpperCase(), v]));
  const countries = await q('select code, lower(name) name from countries');
  const regions = await q('select id, lower(name) name from regions where is_active');
  const coverage = await q('select vendor_id, scope, port_code, country_code, region_id from agent_coverage');
  const custDef = MASTERS.customers, vendDef = MASTERS.vendors;
  const field = (d: typeof custDef, k: string) => d.fields.find((f) => f.key === k)!;

  const sheets: Sheet[] = [];
  const plan = { newCust: [] as any[], fillCust: [] as any[], owners: [] as any[], contacts: [] as any[], newVend: [] as any[], fillVend: [] as any[], coverage: [] as any[], teams: [] as any[], agentContacts: [] as any[] };
  const fileCust = new Map<string, { key: string }>();       // customers in this file (by lower name) → key used to link
  const fileVend = new Map<string, true>();

  // ---- customers
  if (data.customers.length) {
    const rows: RowResult[] = [];
    if (!canCust) for (const r of data.customers) rows.push({ row: r.row, name: r.v[col('customers', 0)], status: 'problem', note: 'You cannot add customers' });
    else for (const { row, v } of data.customers) {
      const name = v[col('customers', 0)];
      try {
        const vals: Record<string, any> = {};
        for (const [i, k] of [[0, 'name'], [1, 'code'], [2, 'trn'], [5, 'email'], [6, 'address'], [7, 'service_instructions'], [8, 'remarks']] as [number, string][])
          vals[k] = parseField(field(custDef, k), v[col('customers', i)]);
        // the first row's contact is also the customer's contact person / number
        vals.contact_person = parseField(field(custDef, 'contact_person'), cell('customers', v, 'Contact name'));
        vals.contact_number = parseField(field(custDef, 'contact_number'), cell('customers', v, 'Office phone') || cell('customers', v, 'Mobile'));
        if (fileCust.has(lc(name))) throw bad('This customer is listed twice in the file');
        let main = v[col('customers', 3)] ? findSales(v[col('customers', 3)]) : null;
        if (v[col('customers', 3)] && !main) throw bad(`"${v[col('customers', 3)]}" is not an active Salesman (use their email from the Lists sheet)`);
        if (!main && actor.role_code === 'sales') main = sales.find((x) => x.id === actor.id) ?? null;
        if (main && main.id !== actor.id && !isManager) throw bad('Only the Commercials Manager gives customers to other Salesmen');
        const others = v[col('customers', 4)].split(/[,;]+/).map((x) => x.trim()).filter(Boolean).map((x) => { const s = findSales(x); if (!s) throw bad(`"${x}" is not an active Salesman`); return s; });
        if (others.length && !isManager) throw bad('Only the Commercials Manager adds more Salesmen to a customer');
        const ex = byName.get(lc(name)) ?? (vals.code ? byCode.get(lc(vals.code)) : undefined);
        const notes: string[] = [];
        if (ex) {
          const fill: Record<string, any> = {};
          for (const k of Object.keys(vals)) if (k !== 'name' && vals[k] !== null && (ex[k] === null || ex[k] === '')) fill[k] = vals[k];
          if (fill.code && byCode.has(lc(fill.code))) throw bad(`The code ${fill.code} is already used by ${byCode.get(lc(fill.code))!.name}`);
          if (Object.keys(fill).length) { plan.fillCust.push({ id: ex.id, ...fill }); notes.push(`fills ${Object.keys(fill).map((k) => field(custDef, k).label.toLowerCase()).join(', ')}`); }
          const hasMain = owners.some((o) => o.customer_id === ex.id && o.is_main);
          if (main && !hasMain) { plan.owners.push({ cust: ex.id, user: main.id, main: true }); notes.push(`main salesman ${main.name}`); }
          else if (main && hasMain && !owners.some((o) => o.customer_id === ex.id && o.is_main && o.user_id === main!.id)) notes.push('main salesman stays as it is (change it under Contacts & Salesmen)');
          for (const o of others) if (!owners.some((x) => x.customer_id === ex.id && x.user_id === o.id) && o.id !== main?.id) { plan.owners.push({ cust: ex.id, user: o.id, main: false }); notes.push(`adds salesman ${o.name}`); }
          fileCust.set(lc(name), { key: ex.id });
          rows.push({ row, name: ex.name, status: 'exists', note: notes.length ? `Already in RFS CRM — ${notes.join('; ')}` : 'Already in RFS CRM — nothing to change' });
        } else {
          if (vals.code && byCode.has(lc(vals.code))) throw bad(`The code ${vals.code} is already used by ${byCode.get(lc(vals.code))!.name}`);
          if (vals.code && plan.newCust.some((c) => lc(c.code) === lc(vals.code))) throw bad(`The code ${vals.code} is used twice in the file`);
          const key = `newc:${lc(name)}`;
          plan.newCust.push({ key, ...vals, is_active: true });
          if (main) plan.owners.push({ cust: key, user: main.id, main: true });
          for (const o of others) if (o.id !== main?.id) plan.owners.push({ cust: key, user: o.id, main: false });
          fileCust.set(lc(name), { key });
          rows.push({ row, name, status: 'new', note: [main ? `main salesman ${main.name}` : 'no salesman yet', others.length ? `+ ${others.map((o) => o.name).join(', ')}` : ''].filter(Boolean).join(' ') });
        }
      } catch (e: any) { rows.push({ row, name: name || '(no name)', status: 'problem', note: e.message }); }
    }
    sheets.push({ name: SHEETS.customers, rows });
  }

  // ---- customer contacts
  if (data.contacts.length) {
    const rows: RowResult[] = [];
    const seen = new Set<string>();
    const primarySet = new Set<string>();
    for (const { row, v } of data.contacts) {
      const cname = cell('contacts', v, 'Customer name'), who = cell('contacts', v, 'Contact name');
      try {
        if (!canCust) throw bad('You cannot change customers');
        if (!cname) throw bad('Customer name is required');
        const target = fileCust.get(lc(cname))?.key ?? byName.get(lc(cname))?.id;
        if (!target) throw bad(`"${cname}" is not in the Customers sheet or in RFS CRM`);
        const k = contactOf('contacts', v);
        const yes = lc(cell('contacts', v, 'Main contact'));
        if (yes && !['yes', 'no', 'y', 'n'].includes(yes)) throw bad('Main contact: Yes or No');
        const asRaw = lc(cell('contacts', v, 'On emails'));
        const emailAs = !asRaw ? null : asRaw === 'to' ? 'to' : asRaw === 'cc' ? 'cc' : asRaw.startsWith('not') || asRaw === 'none' ? 'none' : (() => { throw bad('On emails: To, CC or Not by default'); })();
        const dupKey = `${target}|${k.email ?? lc(who)}`;
        if (seen.has(dupKey)) throw bad('This contact is listed twice in the file');
        seen.add(dupKey);
        if (k.email && contacts.some((x) => x.customer_id === target && x.email === k.email)) { rows.push({ row, name: `${who} (${cname})`, status: 'exists', note: 'This email is already a contact of the customer — skipped' }); continue; }
        let primary = yes.startsWith('y');
        const note: string[] = [];
        if (primary && (primarySet.has(target) || contacts.some((x) => x.customer_id === target && x.is_primary))) { primary = false; note.push('the customer already has a main contact — added as a normal contact'); }
        if (primary) primarySet.add(target);
        plan.contacts.push({ cust: target, ...k, is_primary: primary, email_as: emailAs });
        rows.push({ row, name: `${k.salutation ? `${k.salutation}. ` : ''}${who} (${cname})`, status: 'new', note: [emailAs ? `on emails: ${emailAs === 'none' ? 'not by default' : emailAs.toUpperCase()}` : '', primary ? 'main contact' : '', ...note].filter(Boolean).join('; ') });
      } catch (e: any) { rows.push({ row, name: `${who || '(no name)'} (${cname || '?'})`, status: 'problem', note: e.message }); }
    }
    sheets.push({ name: SHEETS.contacts, rows });
  }

  // ---- vendors
  if (data.vendors.length) {
    const rows: RowResult[] = [];
    for (const { row, v } of data.vendors) {
      const name = v[col('vendors', 0)];
      try {
        if (!canVend) throw bad('You cannot add agents');
        const typeRaw = lc(v[col('vendors', 1)]);
        const type = VENDOR_TYPES.find((o) => o.value === typeRaw || lc(o.label) === typeRaw)?.value;
        if (!typeRaw) throw bad('Type is required');
        if (!type) throw bad(`Type "${v[col('vendors', 1)]}" is not in the list (${VENDOR_TYPES.map((o) => o.label).join(', ')})`);
        const vals: Record<string, any> = { vendor_type: type };
        for (const [i, k] of [[0, 'name'], [2, 'trn'], [3, 'email'], [4, 'address'], [5, 'remarks']] as [number, string][])
          vals[k] = parseField(field(vendDef, k), v[col('vendors', i)]);
        vals.contact_person = parseField(field(vendDef, 'contact_person'), cell('vendors', v, 'Contact name'));
        vals.contact_number = parseField(field(vendDef, 'contact_number'), cell('vendors', v, 'Office phone') || cell('vendors', v, 'Mobile'));
        const k = String(name).trim().toUpperCase();
        if (fileVend.has(k)) throw bad('This agent is listed twice in the file');
        fileVend.set(k, true);
        const ex = vByName.get(k);
        if (ex) {
          const fill: Record<string, any> = {};
          for (const f of Object.keys(vals)) if (!['name', 'vendor_type'].includes(f) && vals[f] !== null && (ex[f] === null || ex[f] === '')) fill[f] = vals[f];
          if (Object.keys(fill).length) plan.fillVend.push({ id: ex.id, ...fill });
          rows.push({ row, name: ex.name, status: 'exists', note: Object.keys(fill).length ? `Already in RFS CRM — fills ${Object.keys(fill).map((f) => field(vendDef, f).label.toLowerCase()).join(', ')}` : 'Already in RFS CRM — nothing to change' });
        } else {
          plan.newVend.push({ ...vals, is_active: true });
          rows.push({ row, name, status: 'new', note: VENDOR_TYPES.find((o) => o.value === type)!.label });
        }
      } catch (e: any) { rows.push({ row, name: name || '(no name)', status: 'problem', note: e.message }); }
    }
    sheets.push({ name: SHEETS.vendors, rows });
  }

  // ---- vendor coverage
  if (data.coverage.length) {
    const rows: RowResult[] = [];
    const seen = new Set<string>();
    for (const { row, v } of data.coverage) {
      const vname = v[col('coverage', 0)], where = v[col('coverage', 2)];
      try {
        if (!canManageCoverage(actor)) throw bad('Only the Super Admin, the Commercials Manager or whoever manages agents sets coverage');
        const vk = String(vname).trim().toUpperCase();
        if (!vk) throw bad('Agent name is required');
        const vendor = vByName.get(vk)?.id ?? (fileVend.has(vk) && plan.newVend.some((x) => String(x.name).trim().toUpperCase() === vk) ? `newv:${vk}` : null);
        if (!vendor) throw bad(`"${vname}" is not in the Agents sheet or in RFS CRM`);
        const scopeRaw = lc(v[col('coverage', 1)]);
        const scope = scopeRaw.startsWith('port') ? 'port' : scopeRaw.startsWith('country') ? 'country' : scopeRaw.startsWith('region') ? 'region' : null;
        if (!scope) throw bad('Covers: Port, Country or Region');
        if (!where) throw bad('Where is required');
        let port: string | null = null, country: string | null = null, region: string | null = null;
        if (scope === 'port') {
          const p = (await q(`select code, name from ports where code = upper($1) or (lower(name) = $2 and weight >= 1) order by (code = upper($1)) desc, weight desc limit 1`, [where.trim(), lc(where)]))[0];
          if (!p) throw bad(`Port "${where}" not found — use the port code (e.g. DEHAM)`); port = p.code;
        } else if (scope === 'country') {
          const c = countries.find((x) => x.code === where.trim().toUpperCase() || x.name === lc(where) || x.name.replace(/,.*$/, '') === lc(where));
          if (!c) throw bad(`Country "${where}" not found`); country = c.code;
        } else {
          const r = regions.find((x) => x.name === lc(where));
          if (!r) throw bad(`Region "${where}" not found — see Commercials → Ports & regions`); region = r.id;
        }
        const modes = v[col('coverage', 3)].split(/[,;/]+/).map((x) => lc(x)).filter(Boolean).map((m) => { const c = MODE_WORDS[m]; if (!c) throw bad(`Mode "${m}" — use FCL, LCL, Air, Road or Courier`); return c; });
        const sideRaw = lc(v[col('coverage', 4)]);
        const side = !sideRaw || sideRaw === 'both' ? 'both' : sideRaw.startsWith('orig') ? 'origin' : sideRaw.startsWith('dest') ? 'destination' : (() => { throw bad('Side: Origin, Destination or Both'); })();
        const priRaw = lc(v[col('coverage', 5)]);
        const priority = !priRaw || priRaw.startsWith('norm') ? 2 : priRaw.startsWith('pref') ? 1 : priRaw.startsWith('back') ? 3 : (() => { throw bad('Priority: Preferred, Normal or Backup'); })();
        const dk = `${vendor}|${scope}|${port ?? country ?? region}`;
        if (seen.has(dk)) throw bad('This coverage is listed twice in the file');
        seen.add(dk);
        if (coverage.some((c) => c.vendor_id === vendor && c.scope === scope && (c.port_code ?? c.country_code ?? c.region_id) === (port ?? country ?? region)))
          { rows.push({ row, name: `${vname}: ${where}`, status: 'exists', note: 'Already in this agent\'s coverage — skipped' }); continue; }
        plan.coverage.push({ vendor, scope, port, country, region, modes, side, priority, note: v[col('coverage', 6)].slice(0, 200) || null });
        rows.push({ row, name: `${vname}: ${where}`, status: 'new', note: `${scope}${modes.length ? ` · ${modes.join(', ')}` : ''}${side !== 'both' ? ` · ${side}` : ''}${priority === 1 ? ' · preferred' : priority === 3 ? ' · backup' : ''}` });
      } catch (e: any) { rows.push({ row, name: `${vname || '?'}: ${where || '?'}`, status: 'problem', note: e.message }); }
    }
    sheets.push({ name: SHEETS.coverage, rows });
  }

  // ---- vendor teams (migration 038)
  if (data.teams.length) {
    const rows: RowResult[] = [];
    const seen = new Set<string>();
    const existing = await q('select id, vendor_id, lower(name) n from vendor_teams');
    const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
    const DIRS: Record<string, string> = { import: 'import', imports: 'import', export: 'export', exports: 'export', 'cross trade': 'cross_trade', 'cross-trade': 'cross_trade', crosstrade: 'cross_trade' };
    for (const { row, v } of data.teams) {
      const vname = v[col('teams', 0)], tname = String(v[col('teams', 1)] ?? '').trim();
      try {
        if (!canManageCoverage(actor)) throw bad('Only the Super Admin, the Commercials Manager or whoever manages agents sets agent teams');
        const vk = String(vname).trim().toUpperCase();
        if (!vk) throw bad('Agent name is required');
        const vendor = vByName.get(vk)?.id ?? (fileVend.has(vk) && plan.newVend.some((x) => String(x.name).trim().toUpperCase() === vk) ? `newv:${vk}` : null);
        if (!vendor) throw bad(`"${vname}" is not in the Agents sheet or in RFS CRM`);
        if (!tname) throw bad('Team name is required');
        const email = lc(v[col('teams', 2)]);
        if (!EMAIL.test(email)) throw bad('Email: the team\'s email address');
        const cc = String(v[col('teams', 3)] ?? '').split(/[,;\s]+/).map(lc).filter(Boolean);
        const badCc = cc.find((x) => !EMAIL.test(x)); if (badCc) throw bad(`Not an email address: ${badCc}`);
        const modes = String(v[col('teams', 6)] ?? '').split(/[,;/]+/).map((x) => lc(x)).filter(Boolean).map((m) => { const c = MODE_WORDS[m]; if (!c) throw bad(`Mode "${m}" — use FCL, LCL, Air, Road or Courier`); return c; });
        const dirs = String(v[col('teams', 7)] ?? '').split(/[,;/]+/).map((x) => lc(x)).filter(Boolean).map((d) => { const c = DIRS[d]; if (!c) throw bad(`Direction "${d}" — use Import, Export or Cross trade`); return c; });
        const dk = `${vendor}|${tname.toLowerCase()}`;
        if (seen.has(dk)) throw bad('This team is listed twice in the file');
        seen.add(dk);
        const ex = existing.find((t) => t.vendor_id === vendor && t.n === tname.toLowerCase());
        plan.teams.push({ id: ex?.id ?? null, vendor, name: tname.slice(0, 80), email, cc: cc.join(', ') || null, contact: String(v[col('teams', 4)] ?? '').trim().slice(0, 120) || null,
          phone: String(v[col('teams', 5)] ?? '').trim().slice(0, 40) || null, modes: [...new Set(modes)], dirs: [...new Set(dirs)], note: String(v[col('teams', 8)] ?? '').trim().slice(0, 300) || null });
        const what = `${email}${modes.length ? ` · ${modes.join(', ')}` : ''}${dirs.length ? ` · ${dirs.join(', ')}` : ''}`;
        rows.push({ row, name: `${vname}: ${tname}`, status: ex ? 'exists' : 'new', note: ex ? `Already there — updated: ${what}` : what });
      } catch (e: any) { rows.push({ row, name: `${vname || '?'}: ${tname || '?'}`, status: 'problem', note: e.message }); }
    }
    sheets.push({ name: SHEETS.teams, rows });
  }

  // 9 Dec: agent contacts — one row per person at an agent (like customer contacts)
  if (data.agentContacts.length) {
    const rows: RowResult[] = [];
    const seen = new Set<string>();
    const existing = await q('select vendor_id, lower(email) email, lower(full_name) n from vendor_contacts where deleted_at is null');
    for (const { row, v } of data.agentContacts) {
      const vname = cell('agentContacts', v, 'Agent name'), who = cell('agentContacts', v, 'Contact name');
      try {
        if (!canVend) throw bad('You cannot change agents');
        const vk = String(vname).trim().toUpperCase();
        if (!vk) throw bad('Agent name is required');
        const vendor = vByName.get(vk)?.id ?? (fileVend.has(vk) && plan.newVend.some((x) => String(x.name).trim().toUpperCase() === vk) ? `newv:${vk}` : null);
        if (!vendor) throw bad(`"${vname}" is not in the Agents sheet or in RFS CRM`);
        const k = contactOf('agentContacts', v);
        const dupKey = `${vendor}|${k.email ?? lc(who)}`;
        if (seen.has(dupKey)) throw bad('This contact is listed twice in the file');
        seen.add(dupKey);
        if (existing.some((x) => x.vendor_id === vendor && (k.email ? x.email === k.email.toLowerCase() : x.n === lc(who)))) {
          rows.push({ row, name: `${who} (${vname})`, status: 'exists', note: 'Already a contact of this agent — skipped' }); continue;
        }
        plan.agentContacts.push({ vendor, ...k });
        rows.push({ row, name: `${k.salutation ? `${k.salutation}. ` : ''}${who} (${vname})`, status: 'new', note: [k.role, k.email].filter(Boolean).join(' · ') });
      } catch (e: any) { rows.push({ row, name: `${who || '(no name)'} (${vname || '?'})`, status: 'problem', note: e.message }); }
    }
    sheets.push({ name: SHEETS.agentContacts, rows });
  }

  const count = (s: RowResult['status']) => sheets.reduce((n, sh) => n + sh.rows.filter((r) => r.status === s).length, 0);
  const summary = { new: count('new'), exists: count('exists'), problems: count('problem') };
  if (!apply) return { checked: true, sheets, summary };

  // ---------------------------------------------------------------- import: everything good in one transaction
  await tx(async (c) => {
    const ids = new Map<string, string>();
    if (plan.newCust.length) {
      const ks = ['name', 'code', 'trn', 'email', 'contact_person', 'contact_number', 'address', 'service_instructions', 'remarks'];
      const r = await c.query(`insert into customers (${ks.join(', ')}, is_active) select ${ks.join(', ')}, true from unnest(${ks.map((_, i) => `$${i + 1}::text[]`).join(', ')}) as t(${ks.join(', ')})
        returning id, lower(name) n`, ks.map((k) => plan.newCust.map((x) => x[k] ?? null)));
      for (const x of r.rows) ids.set(`newc:${x.n}`, x.id);
    }
    for (const f of plan.fillCust) {
      const ks = Object.keys(f).filter((k) => k !== 'id');
      await c.query(`update customers set ${ks.map((k, i) => `${k} = coalesce(nullif(${k}, ''), $${i + 2})`).join(', ')} where id = $1`, [f.id, ...ks.map((k) => f[k])]);
    }
    const idOf = (k: string) => ids.get(k) ?? k;
    if (plan.owners.length)
      await c.query(`insert into customer_salesmen (customer_id, user_id, is_main, created_by) select * , $4::uuid from unnest($1::uuid[], $2::uuid[], $3::bool[]) on conflict do nothing`,
        [plan.owners.map((o) => idOf(o.cust)), plan.owners.map((o) => o.user), plan.owners.map((o) => o.main), actor.id]);
    if (plan.contacts.length) {
      const ks = ['salutation', 'full_name', 'role', 'phone', 'mobile', 'email', 'email_as', 'remarks'];
      await c.query(`insert into customer_contacts (customer_id, is_primary, ${ks.join(', ')}) select * from unnest($1::uuid[], $2::bool[], ${ks.map((_, i) => `$${i + 3}::text[]`).join(', ')})`,
        [plan.contacts.map((x) => idOf(x.cust)), plan.contacts.map((x) => x.is_primary), ...ks.map((k) => plan.contacts.map((x) => x[k] ?? null))]);
    }
    if (plan.newVend.length) {
      const ks = ['name', 'vendor_type', 'trn', 'contact_person', 'contact_number', 'email', 'address', 'remarks'];
      const r = await c.query(`insert into vendors (${ks.join(', ')}, is_active) select ${ks.join(', ')}, true from unnest(${ks.map((_, i) => `$${i + 1}::text[]`).join(', ')}) as t(${ks.join(', ')})
        returning id, upper(btrim(name)) n`, ks.map((k) => plan.newVend.map((x) => x[k] ?? null)));
      for (const x of r.rows) ids.set(`newv:${x.n}`, x.id);
    }
    for (const f of plan.fillVend) {
      const ks = Object.keys(f).filter((k) => k !== 'id');
      await c.query(`update vendors set ${ks.map((k, i) => `${k} = coalesce(nullif(${k}, ''), $${i + 2})`).join(', ')} where id = $1`, [f.id, ...ks.map((k) => f[k])]);
    }
    for (const x of plan.coverage)
      await c.query(`insert into agent_coverage (vendor_id, scope, port_code, country_code, region_id, modes, side, priority, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [idOf(x.vendor), x.scope, x.port, x.country, x.region, x.modes, x.side, x.priority, x.note, actor.id]);
    for (const t of plan.teams) {
      const vals = [t.name, t.modes, t.dirs, t.contact, t.email, t.cc, t.phone, t.note];
      if (t.id) await c.query(`update vendor_teams set name = $2, modes = $3, directions = $4, contact_person = $5, email = $6, cc_emails = $7, phone = $8, note = $9, is_active = true, updated_at = now() where id = $1`, [t.id, ...vals]);
      else await c.query(`insert into vendor_teams (vendor_id, name, modes, directions, contact_person, email, cc_emails, phone, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [idOf(t.vendor), ...vals, actor.id]);
    }
    for (const x of plan.agentContacts)
      await c.query(`insert into vendor_contacts (vendor_id, salutation, full_name, role, phone, mobile, email, remarks) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [idOf(x.vendor), x.salutation, x.full_name, x.role, x.phone, x.mobile, x.email, x.remarks]);
    await audit(c, actor, { entity_type: 'setting', entity_id: null, action: 'Bulk upload', sensitivity: 'admin',
      new_value: `customers +${plan.newCust.length} (filled ${plan.fillCust.length}), contacts +${plan.contacts.length}, salesmen +${plan.owners.length}, agents +${plan.newVend.length} (filled ${plan.fillVend.length}), coverage +${plan.coverage.length}, teams ${plan.teams.length}, agent contacts +${plan.agentContacts.length}; ${summary.problems} row(s) with problems skipped` });
  });
  return { imported: true, sheets, summary };
}
