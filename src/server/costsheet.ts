/**
 * Points 22 / 23 (1 Dec): the shipment's final cost and selling sheet, and its handover to Accounts.
 *
 * Three figures that are never mixed up:
 *   1. the ORIGINAL agreed cost — the cost side of the quotation the customer accepted (it never changes here);
 *   2. ADDITIONAL costs — added later by Operations, Documentation or Transport (or a vendor invoice above the agreed rate,
 *      once accepted), each with a reason and proof, approved by a manager / Accounts;
 *   3. CUSTOMER-BILLABLE extras — only additional costs marked recoverable AND approved by the customer.
 * Every amount is shown in AED at the rate kept with it; nothing in two currencies is added without conversion.
 * "Submit to Accounts" checks that nothing is missing, then keeps the sheet exactly as sent. Accounts approve (the costs are then
 * locked), reject or return it; a later change needs Accounts to return / reopen it first. Everything is in the shipment history.
 */
import { Actor } from './auth';
import { ApiError, bad, Db, forbidden, getSetting, notFound, one, q, tx } from './db';
import { fxRate } from '../lib/currency';
import { customerRounded } from '../lib/quoteRound';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const r2 = (n: number) => Math.round(n * 100) / 100;
export const COST_DEPARTMENTS: [string, string][] = [['vendor', 'Agent / vendor'], ['other_party', 'Other parties (line, customs, third parties)'],
  ['operations', 'Operations'], ['documentation', 'Documentation and clearance'], ['transport', 'Transportation']];
const deptName = (k: string) => COST_DEPARTMENTS.find(([x]) => x === k)?.[1] ?? k;

const canSee = (a: Actor) => a.isSuperAdmin || a.has('costs.accounts') || (a.fin.buyingView && a.fin.sellingView);
async function fxTable(db?: Db) {
  return Object.fromEntries((await q(`select key, value from settings where key like 'fx\\_%'`, [], db)).map((r: any) => [String(r.key).slice(3), r.value === null ? null : Number(r.value)]));
}

/** Which department an agreed quotation line belongs to (its vendor's type first, then what it says). */
export function lineDepartment(l: { description?: string | null; vendor_type?: string | null }) {
  const t = l.vendor_type ?? '';
  if (t === 'transporter') return 'transport';
  if (t === 'customs_broker') return 'documentation';
  if (['shipping_line', 'airline', 'overseas_agent', 'freight_agent', 'courier'].includes(t)) return 'vendor';
  const d = String(l.description ?? '').toLowerCase();
  if (/transport|truck|delivery|pick ?-?up|collection|haulage|cartage/.test(d)) return 'transport';
  if (/custom|clearance|duty|boe|declaration|documentation|permit|inspection/.test(d)) return 'documentation';
  if (/thc|terminal|port|do fee|delivery order|storage|demurrage|detention/.test(d)) return 'other_party';
  if (/freight|surcharge|baf|caf|bl fee|origin|destination/.test(d)) return 'vendor';
  return 'operations';
}

async function locked(db: Db, fileId: string) {
  const s = await one(`select status from cost_sheets where job_file_id = $1 order by version desc limit 1`, [fileId], db);
  return s && ['submitted', 'approved'].includes(s.status) ? s.status as string : null;
}

/** The sheet as it stands now (or as kept in a submission). */
export async function buildSheet(fileId: string, db?: Db) {
  const fx = await fxTable(db);
  const x = await one(`select id, quote_no, version_no, currency, company_rate, selected_route_id from quotations where job_file_id = $1 and status = 'accepted' and deleted_at is null
     order by updated_at desc limit 1`, [fileId], db);
  const problems: string[] = [];
  if (!x) problems.push('The customer has not accepted a quotation on this shipment');
  const k = x ? Number(x.company_rate) || fxRate(x.currency, 'AED', fx) : 1;
  if (x && !k) problems.push(`No exchange rate from ${x.currency} to AED in Settings`);
  const rate = k ?? 1;
  const route = (l: any) => !x?.selected_route_id || !l.route_id || l.route_id === x.selected_route_id;
  const lines = x ? (await q(`select l.description, l.quantity::float quantity, l.cost_rate::float cost_rate, l.sell_rate, l.route_id, l.optional, v.vendor_type
       from quotation_lines l left join vendor_requests r on r.id = l.vendor_request_id left join vendors v on v.id = r.vendor_id
       where l.quotation_id = $1 order by l.sort_order`, [x.id], db)).filter((l: any) => !l.optional && route(l)) : [];
  // 1. the original agreed cost
  const original = lines.map((l: any) => ({ description: l.description, department: lineDepartment(l), amount: r2(l.quantity * l.cost_rate * rate),
    original: `${x.currency} ${r2(l.quantity * l.cost_rate).toLocaleString('en-US')}` }));
  // 2. additional costs (approved count; pending are shown apart) + vendor invoices above the agreed rate, once accepted
  const extra = await q(`select c.*, d.file_name, u.full_name created_by_name, a.full_name decided_by_name from shipment_charges c left join jf_documents d on d.id = c.document_id
     left join users u on u.id = c.created_by left join users a on a.id = c.decided_by where c.job_file_id = $1 and c.deleted_at is null order by c.created_at`, [fileId], db);
  const invoices = await q(`select id, invoice_no, currency, agreed_total::float agreed_total, invoiced_total::float invoiced_total, difference::float difference, status
     from vendor_invoice_checks where job_file_id = $1 order by created_at`, [fileId], db);
  const additional = extra.map((c: any) => ({ id: c.id, description: c.description, department: c.department, amount: r2(Number(c.amount) * Number(c.exchange_rate)),
    original: `${c.currency} ${Number(c.amount).toLocaleString('en-US')}`, reason: c.reason, document: c.file_name, document_id: c.document_id, status: c.status,
    recoverable: c.recoverable, customer_status: c.customer_status, sell_amount: c.sell_amount === null ? null : Number(c.sell_amount), by: c.created_by_name, at: c.created_at,
    decided_by: c.decided_by_name, decision_note: c.decision_note }));
  for (const i of invoices) if (i.status === 'accepted' && i.difference) {
    const kk = fxRate(i.currency, 'AED', fx) ?? 1;
    additional.push({ id: `inv-${i.id}`, description: `Vendor invoice${i.invoice_no ? ` ${i.invoice_no}` : ''} above the agreed rate (accepted)`, department: 'vendor', amount: r2(i.difference * kk),
      original: `${i.currency} ${i.difference}`, reason: 'Vendor invoice checked against the agreed rate', document: null, document_id: null, status: 'approved', recoverable: false,
      customer_status: 'not_applicable', sell_amount: null, by: null, at: null, decided_by: null, decision_note: null } as any);
  }
  const sum = (ls: { amount: number }[]) => r2(ls.reduce((t, l) => t + l.amount, 0));
  const by = (ls: any[]) => Object.fromEntries(COST_DEPARTMENTS.map(([d]) => [d, sum(ls.filter((l) => l.department === d))]));
  const approved = additional.filter((a) => a.status === 'approved');
  // 3. selling: what was first quoted, what the customer confirmed (after negotiation), approved extras billed to them
  const sellOf = (ls: any[]) => r2(customerRounded(ls.map((l: any) => ({ quantity: l.quantity, sell_rate: l.sell_rate, optional: l.optional, route_id: l.route_id })))
    .lines.filter((l: any) => !l.optional && route(l)).reduce((t: number, l: any) => t + Number(l.quantity) * Number(l.sell_rate), 0) * rate);
  const first = x ? await one(`select snapshot from quotation_versions where quotation_id = $1 and reason = 'approved' order by version_no, id limit 1`, [x.id], db) : null;
  const confirmed = sellOf(lines);
  const quoted = first ? sellOf((first.snapshot.lines ?? []).map((l: any) => ({ ...l, quantity: Number(l.quantity) }))) : confirmed;
  const billable = approved.filter((a) => a.recoverable && a.customer_status === 'approved').map((a) => ({ description: a.description, amount: r2(Number(a.sell_amount ?? 0)) }));
  const extraSell = sum(billable);
  const vatPct = Number(await getSetting('vat_rate', 5, db));
  const finalSell = r2(confirmed + extraSell);
  const cost = r2(sum(original) + sum(approved));
  // what Accounts need before it can go: decided extras, proof, the vendor invoice
  for (const a of additional) {
    if (a.status === 'pending') problems.push(`Extra cost not approved yet: ${a.description}`);
    if (!a.id.startsWith('inv-') && !a.document_id && a.status !== 'rejected') problems.push(`No supporting document: ${a.description}`);
    if (a.recoverable && a.status === 'approved' && a.customer_status === 'pending') problems.push(`Customer has not approved the extra charge: ${a.description}`);
  }
  for (const i of invoices) if (['pending', 'queried'].includes(i.status)) problems.push(`Vendor invoice${i.invoice_no ? ` ${i.invoice_no}` : ''} not accepted or rejected yet`);
  if (!invoices.length && !(await one(`select 1 from jf_documents where job_file_id = $1 and doc_type = 'vendor_invoice' and deleted_at is null`, [fileId], db)))
    problems.push('No vendor invoice on the shipment yet');
  return {
    currency: 'AED', quotation: x ? { id: x.id, quote_no: x.quote_no, version: x.version_no, currency: x.currency, rate } : null,
    original: { lines: original, by_department: by(original), total: sum(original) },
    additional: { lines: additional, by_department: by(approved), approved_total: sum(approved), pending_total: sum(additional.filter((a) => a.status === 'pending')) },
    billable: { lines: billable, total: extraSell },
    selling: { original_quoted: quoted, confirmed, revised: confirmed !== quoted, additional_approved: extraSell, final: finalSell, vat_pct: vatPct, vat: r2(finalSell * vatPct / 100), payable: r2(finalSell * (1 + vatPct / 100)) },
    totals: { actual_cost: cost, gross_profit: r2(finalSell - cost), margin_pct: finalSell > 0 ? r2(((finalSell - cost) / finalSell) * 100) : null,
      by_department: Object.fromEntries(COST_DEPARTMENTS.map(([d]) => [d, r2((by(original) as any)[d] + (by(approved) as any)[d])])) },
    invoices, problems,
  };
}

export async function costSheet(actor: Actor, fileId: string) {
  if (!canSee(actor)) throw forbidden('You need to see cost and selling for the cost sheet');
  const { loadFile, canEdit } = await import('./jobfiles');
  const f = await loadFile(actor, fileId);
  const sheets = await q(`select s.id, s.version, s.status, s.snapshot, s.vat_pct, s.submitted_at, s.decided_at, s.note, u.full_name submitted_by_name, a.full_name decided_by_name
     from cost_sheets s left join users u on u.id = s.submitted_by left join users a on a.id = s.decided_by where s.job_file_id = $1 order by s.version desc`, [fileId]);
  const lock = sheets[0] && ['submitted', 'approved'].includes(sheets[0].status) ? sheets[0].status : null;
  return { now: await buildSheet(fileId), sheets, locked: lock, departments: COST_DEPARTMENTS,
    can: { add: !lock && canEdit(actor, f) && actor.fin.buyingView, approve: actor.isSuperAdmin || actor.has('costs.approve'),
      submit: !lock && canEdit(actor, f), accounts: actor.isSuperAdmin || actor.has('costs.accounts') } };
}

/** add / edit / remove an extra cost; approve / reject it; the customer's yes / no on a recoverable one; submit; Accounts' decision. */
export async function costAction(actor: Actor, fileId: string, b: any) {
  if (!canSee(actor) && !actor.fin.buyingView) throw forbidden();
  const { loadFile, canEdit } = await import('./jobfiles');
  const f = await loadFile(actor, fileId);
  const what = String(b.action ?? '');
  const { jfEvent } = await import('./commercial');
  const { notifyGroup } = await import('./notify');
  await tx(async (c) => {
    const lock = await locked(c, fileId);
    const charge = async () => {
      if (!isUuid(b.id)) throw notFound('Cost');
      const x = await one('select * from shipment_charges where id = $1 and job_file_id = $2 and deleted_at is null for update', [b.id, fileId], c);
      if (!x) throw notFound('Cost');
      return x;
    };
    const fields = async () => {
      const department = String(b.department ?? '');
      if (!COST_DEPARTMENTS.some(([d]) => d === department)) throw bad('Choose the department');
      const description = String(b.description ?? '').trim().slice(0, 300); if (!description) throw bad('Describe the charge');
      const amount = Number(b.amount); if (!(amount > 0)) throw bad('Enter the amount');
      const currency = String(b.currency ?? 'AED').toUpperCase();
      const reason = String(b.reason ?? '').trim().slice(0, 500); if (!reason) throw bad('Say why this extra cost happened');
      const xr = b.exchange_rate ? Number(b.exchange_rate) : fxRate(currency, 'AED', await fxTable(c));
      if (!xr || !(xr > 0)) throw bad(`No exchange rate from ${currency} to AED — enter it`);
      const doc = b.document_id || null;
      if (doc && !(isUuid(doc) && await one('select 1 from jf_documents where id = $1 and job_file_id = $2 and deleted_at is null', [doc, fileId], c))) throw bad('Upload the supporting document to this shipment first');
      const recoverable = !!b.recoverable;
      const sell = recoverable ? Number(b.sell_amount) : null;
      if (recoverable && !(Number(sell) > 0)) throw bad('Enter what the customer is billed for it (AED)');
      return { department, description, amount: r2(amount), currency, reason, xr, doc, recoverable, sell: sell === null ? null : r2(sell) };
    };
    switch (what) {
      case 'add': case 'edit': {
        if (lock) throw new ApiError(409, 'LOCKED', lock === 'approved' ? 'Accounts approved this cost sheet — ask Accounts to reopen it' : 'The cost sheet is with Accounts — ask them to return it first');
        if (!canEdit(actor, f) || !actor.fin.buyingView) throw forbidden('You cannot add costs to this shipment');
        const v = await fields();
        if (what === 'add') {
          await c.query(`insert into shipment_charges (job_file_id, department, description, amount, currency, exchange_rate, reason, document_id, recoverable, sell_amount, customer_status, created_by)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [fileId, v.department, v.description, v.amount, v.currency, v.xr, v.reason, v.doc, v.recoverable, v.sell, v.recoverable ? 'pending' : 'not_applicable', actor.id]);
          await jfEvent(c, actor, fileId, { kind: 'edit', title: `Extra cost added (${deptName(v.department)})`, field: 'Extra cost', new_value: `${v.description}: ${v.currency} ${v.amount}${v.recoverable ? ' — to bill the customer' : ''}`, remarks: v.reason });
          await notifyGroup(c, actor, fileId, 'shipment_change', `extra cost ${v.currency} ${v.amount} (${v.description}) — to approve`).catch(() => {});
        } else {
          const x = await charge();
          if (x.status !== 'pending') throw new ApiError(409, 'DECIDED', 'This cost is already decided');
          if (x.created_by !== actor.id && !(actor.isSuperAdmin || actor.has('costs.approve'))) throw forbidden('Only who added it (or an approver) can change it');
          await c.query(`update shipment_charges set department = $2, description = $3, amount = $4, currency = $5, exchange_rate = $6, reason = $7, document_id = $8, recoverable = $9, sell_amount = $10,
             customer_status = case when $9 then (case when customer_status = 'not_applicable' then 'pending' else customer_status end) else 'not_applicable' end, updated_by = $11, updated_at = now() where id = $1`,
            [x.id, v.department, v.description, v.amount, v.currency, v.xr, v.reason, v.doc, v.recoverable, v.sell, actor.id]);
          await jfEvent(c, actor, fileId, { kind: 'edit', title: 'Extra cost changed', field: 'Extra cost', old_value: `${x.description}: ${x.currency} ${x.amount}`, new_value: `${v.description}: ${v.currency} ${v.amount}`, remarks: v.reason });
        }
        break;
      }
      case 'remove': {
        if (lock) throw new ApiError(409, 'LOCKED', 'The cost sheet is with Accounts');
        const x = await charge();
        if (x.status !== 'pending') throw new ApiError(409, 'DECIDED', 'Only a cost not decided yet can be removed');
        if (x.created_by !== actor.id && !(actor.isSuperAdmin || actor.has('costs.approve'))) throw forbidden();
        await c.query('update shipment_charges set deleted_at = now(), updated_by = $2 where id = $1', [x.id, actor.id]);
        await jfEvent(c, actor, fileId, { kind: 'edit', title: 'Extra cost removed', field: 'Extra cost', old_value: `${x.description}: ${x.currency} ${x.amount}` });
        break;
      }
      case 'approve': case 'reject': {
        if (!(actor.isSuperAdmin || actor.has('costs.approve'))) throw forbidden('Only a manager or Accounts can approve extra costs');
        if (lock) throw new ApiError(409, 'LOCKED', 'The cost sheet is with Accounts');
        const x = await charge();
        if (x.status !== 'pending') throw new ApiError(409, 'DECIDED', 'Already decided');
        const note = String(b.note ?? '').trim().slice(0, 500) || null;
        if (what === 'reject' && !note) throw bad('Say why it is rejected');
        await c.query(`update shipment_charges set status = $2, decision_note = $3, decided_by = $4, decided_at = now() where id = $1`, [x.id, what === 'approve' ? 'approved' : 'rejected', note, actor.id]);
        await jfEvent(c, actor, fileId, { kind: 'edit', title: `Extra cost ${what === 'approve' ? 'approved' : 'rejected'}`, field: 'Extra cost', new_value: `${x.description}: ${x.currency} ${x.amount}`, remarks: note });
        break;
      }
      case 'customer': {
        if (lock) throw new ApiError(409, 'LOCKED', 'The cost sheet is with Accounts');
        if (!canEdit(actor, f)) throw forbidden();
        const x = await charge();
        if (!x.recoverable) throw bad('This cost is not billed to the customer');
        const ans = b.answer === 'approved' ? 'approved' : b.answer === 'declined' ? 'declined' : null;
        if (!ans) throw bad('Approved or declined by the customer?');
        const note = String(b.note ?? '').trim().slice(0, 500);
        if (!note) throw bad('Say how the customer answered (their email, date)');
        await c.query('update shipment_charges set customer_status = $2, updated_by = $3, updated_at = now() where id = $1', [x.id, ans, actor.id]);
        await jfEvent(c, actor, fileId, { kind: 'edit', title: `Customer ${ans} the extra charge`, field: 'Extra charge to the customer', new_value: `${x.description}: AED ${x.sell_amount}`, remarks: note });
        break;
      }
      case 'submit': {
        if (lock) throw new ApiError(409, 'LOCKED', lock === 'approved' ? 'Already approved by Accounts' : 'Already with Accounts');
        if (!canEdit(actor, f)) throw forbidden();
        const s = await buildSheet(fileId, c);
        if (s.problems.length) throw bad(`Before it goes to Accounts: ${s.problems.join('; ')}`, { problems: s.problems });
        const v = ((await one('select max(version) v from cost_sheets where job_file_id = $1', [fileId], c))?.v ?? 0) + 1;
        await c.query(`insert into cost_sheets (job_file_id, version, snapshot, vat_pct, submitted_by) values ($1,$2,$3,$4,$5)`, [fileId, v, JSON.stringify(s), s.selling.vat_pct, actor.id]);
        await jfEvent(c, actor, fileId, { kind: 'status', title: `Cost sheet v${v} submitted to Accounts`, new_value: `Cost AED ${s.totals.actual_cost} · Selling AED ${s.selling.final} · Profit AED ${s.totals.gross_profit}` });
        const acc = await q(`select distinct u.id from users u where u.is_active and u.deleted_at is null and user_has_perm(u.id, 'costs.accounts')`, [], c);
        for (const u of acc) await c.query(`insert into notifications (user_id, type, event, title, job_file_id, actor_name) values ($1, 'direct', 'handed_over', $2, $3, $4)`,
          [u.id, `${f.job_no ?? f.shipping_ref ?? f.enquiry_ref}: cost sheet v${v} to review`, fileId, actor.full_name]);
        break;
      }
      case 'accounts_approve': case 'accounts_reject': case 'accounts_return': case 'accounts_reopen': {
        if (!(actor.isSuperAdmin || actor.has('costs.accounts'))) throw forbidden('Only Accounts can do this');
        const s = await one('select * from cost_sheets where job_file_id = $1 order by version desc limit 1 for update', [fileId], c);
        if (!s) throw notFound('Cost sheet');
        const note = String(b.note ?? '').trim().slice(0, 1000) || null;
        if (what !== 'accounts_approve' && !note) throw bad('Say why');
        if (what === 'accounts_reopen' ? s.status !== 'approved' : s.status !== 'submitted') throw new ApiError(409, 'SHEET_STATE', `The cost sheet is ${s.status}`);
        const to = what === 'accounts_approve' ? 'approved' : what === 'accounts_reject' ? 'rejected' : 'returned';
        const vat = b.vat_pct !== undefined && b.vat_pct !== '' ? Number(b.vat_pct) : null;
        if (vat !== null && !(vat >= 0 && vat <= 100)) throw bad('VAT % must be 0–100');
        await c.query('update cost_sheets set status = $2, note = $3, decided_by = $4, decided_at = now(), vat_pct = coalesce($5, vat_pct) where id = $1', [s.id, to, note, actor.id, vat]);
        await jfEvent(c, actor, fileId, { kind: 'status', title: `Cost sheet v${s.version} ${what === 'accounts_reopen' ? 'reopened for a revision' : to} by Accounts`, remarks: note });
        await notifyGroup(c, actor, fileId, 'shipment_change', `cost sheet v${s.version} ${what === 'accounts_reopen' ? 'reopened' : to} by Accounts${note ? `: ${note}` : ''}`.slice(0, 160)).catch(() => {});
        break;
      }
      default: throw bad('Unknown action');
    }
  });
  return costSheet(actor, fileId);
}
