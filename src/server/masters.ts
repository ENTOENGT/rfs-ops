import { Actor } from './auth';
import { canDo } from '../lib/permissions';
import { ApiError, audit, bad, forbidden, notFound, one, q, tx } from './db';
import { MASTERS, MasterDef, MasterField } from '../lib/masters';

function def(key: string): MasterDef {
  const d = MASTERS[key];
  if (!d) throw notFound('List');
  return d;
}
const UUID = /^[0-9a-f-]{36}$/i;

export function parseField(f: MasterField, raw: unknown): unknown {
  if (f.type === 'bool') return raw === true || raw === 'true';
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    if (f.required) throw bad(`${f.label} is required`);
    return null;
  }
  const s = String(raw).trim();
  switch (f.type) {
    case 'text': case 'longtext': case 'phone':
      if (s.length > (f.max ?? 500)) throw bad(`${f.label} is too long (max ${f.max ?? 500} characters)`);
      if (f.type === 'phone' && !/^[+0-9 ()-]{5,30}$/.test(s)) throw bad(`${f.label} doesn't look like a phone number`);
      return s;
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw bad(`${f.label} is not a valid email`);
      return s.toLowerCase();
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) throw bad(`${f.label} is not a valid date`);
      return s;
    case 'number': case 'int': {
      const n = Number(s);
      const neg = f.key === 'latitude' || f.key === 'longitude';
      if (!Number.isFinite(n) || (!neg && n < 0) || (f.type === 'int' && !Number.isInteger(n))) throw bad(`${f.label} must be a valid number`);
      if (f.key === 'latitude' && Math.abs(n) > 90) throw bad('Latitude must be between -90 and 90');
      if (f.key === 'longitude' && Math.abs(n) > 180) throw bad('Longitude must be between -180 and 180');
      if (f.key === 'year' && (n < 1980 || n > 2100)) throw bad('Year looks wrong');
      return n;
    }
    case 'select':
      if (!f.options!.some((o) => o.value === s)) throw bad(`Choose a valid ${f.label.toLowerCase()}`);
      return s;
    case 'ref':
      if (!UUID.test(s)) throw bad(`Choose a valid ${f.label.toLowerCase()}`);
      return s;
    case 'country':
      if (!/^[A-Za-z]{2}$/.test(s)) throw bad(`Choose the ${f.label.toLowerCase()} from the list`);
      return s.toUpperCase();
  }
}

async function checkRefs(d: MasterDef, values: Record<string, unknown>) {
  for (const f of d.fields.filter((x) => x.type === 'ref')) {
    const v = values[f.key];
    if (!v) continue;
    const t = f.ref!;
    const ok = await one(`select 1 from ${t} where id = $1 ${t === 'vehicle_types' ? '' : 'and deleted_at is null'}`, [v]);
    if (!ok) throw bad(`${f.label} not found`);
  }
}

// migration 047: "x.manage" = everything; "x.create" / "x.edit" / "x.delete" / "x.view" = that action only
const may = (a: Actor, d: MasterDef, act: 'view' | 'create' | 'edit' | 'delete') => a.isSuperAdmin || canDo(a.has, d.perm, act);

export async function listMaster(actor: Actor, key: string, p: Record<string, string>, maxRows = 500) {
  const d = def(key);
  if (!actor.has('jobs.view') && !may(actor, d, 'view')) throw forbidden();
  if (d.costly && !may(actor, d, 'view') && !actor.fin.buyingView) throw forbidden();
  const params: unknown[] = [];
  let where = d.softDelete ? 'where e.deleted_at is null' : 'where true';
  if (p.q?.trim()) {
    params.push('%' + p.q.trim().replace(/[%_\\]/g, '\\$&') + '%');
    where += ` and concat_ws(' ', ${d.search.join(', ')}) ilike $${params.length}`;
  }
  if (key === 'drivers' || key === 'vehicles') where += ' and e.subcontractor_id is null';
  if (key === 'customers') { const { customerScopeSql } = await import('./commercial'); where += customerScopeSql(actor, params, 'e'); }   // hired trucks live on the rental, not the own fleet
  if (p.active === '1') where += d.activeField === 'is_active' ? ' and e.is_active' : ` and e.status <> 'inactive'`;
  if (p.active === '0' && d.activeField === 'is_active') where += ' and not e.is_active';
  // 7 Dec (point 14): the filters of the Customers and Vendors pages — any together, with the search and the pages
  const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (key === 'customers' || key === 'vendors') {
    const vend = key === 'vendors';
    const covers = (c: string) => vend ? ` or exists (select 1 from agent_coverage a left join ports pt on pt.code = a.port_code left join regions rg on rg.id = a.region_id
        where a.vendor_id = e.id and (a.country_code = ${c} or pt.country_code = ${c} or ${c} = any(rg.countries)))` : '';
    if (/^[A-Z]{2}$/.test(p.country ?? '')) { const c = add(p.country); where += ` and (e.country_code = ${c}${covers(c)})`; }
    if (UUID.test(p.region ?? '')) {
      const r = add(p.region);
      where += ` and (e.country_code = any((select countries from regions where id = ${r}))${vend ? ` or exists (select 1 from agent_coverage a where a.vendor_id = e.id and (a.region_id = ${r}
        or a.country_code = any((select countries from regions where id = ${r})) or (select country_code from ports where code = a.port_code) = any((select countries from regions where id = ${r}))))` : ''})`;
    }
    if (p.city?.trim()) where += ` and e.city ilike ${add('%' + p.city.trim().replace(/[%_\\]/g, '\\$&') + '%')}`;
    if (p.type?.trim()) where += ` and e.${vend ? 'vendor_type' : 'customer_type'} = ${add(p.type.trim())}`;
    if (!vend && UUID.test(p.salesman ?? '')) where += ` and exists (select 1 from customer_salesmen cs where cs.customer_id = e.id and cs.user_id = ${add(p.salesman)} and cs.removed_at is null)`;
    if (vend && p.mode?.trim()) where += ` and exists (select 1 from agent_coverage a where a.vendor_id = e.id and (cardinality(a.modes) = 0 or ${add(p.mode.trim())} = any(a.modes)))`;
    if (vend && p.preferred === '1') where += ' and exists (select 1 from agent_coverage a where a.vendor_id = e.id and a.priority = 1)';
  }
  const size = Math.min(Math.max(Number(p.page_size) || 50, 1), maxRows);
  const page = Math.max(Number(p.page) || 1, 1);
  const cols = ['e.id', ...d.fields.map((f) => `e.${f.key}`), d.joinCols].filter(Boolean).join(', ');
  const rows = await q(`select ${cols}, count(*) over() _total from ${d.table} e ${d.joins ?? ''} ${where}
    order by ${d.orderBy} limit ${size} offset ${(page - 1) * size}`, params);
  const keep = ['id', ...d.fields.map((f) => f.key), ...Object.values(d.display ?? {})];
  const out = rows.map((r) => Object.fromEntries(keep.map((k) => [k, r[k] ?? null])));
  if (key === 'drivers' && out.length) {
    // Phone app state per driver: none → link sent → using the app
    const app = await q(`select dr.id, u.is_active, u.last_login_at,
        exists (select 1 from app_links l where l.user_id = u.id and l.used_at is null and l.expires_at > now()) link_open
      from drivers dr join users u on u.id = dr.user_id and u.deleted_at is null where dr.id = any($1)`, [out.map((r) => r.id)]);
    const by = new Map(app.map((a) => [a.id, a]));
    for (const r of out) {
      const a = by.get(r.id);
      r.app = !a ? 'none' : !a.is_active ? 'off' : a.last_login_at ? 'active' : a.link_open ? 'sent' : 'expired';
    }
  }
  const regions = key === 'customers' || key === 'vendors' ? await q('select id, name from regions where is_active order by name') : undefined;   // for the filter
  return { total: Number(rows[0]?._total ?? 0), page, page_size: size, rows: out, ...(regions ? { regions } : {}) };
}

const dupMessages: Record<string, string> = {
  vehicles_number_uq: 'A vehicle with this plate number already exists',
  drivers_driver_code_key: 'A driver with this Driver ID already exists',
  customers_code_key: 'A customer with this code already exists',
  customers_name_uq: 'A customer with this name already exists',
  subcontractors_name_uq: 'A rental company with this name already exists',
  vendors_name_uq: 'A vendor with this name already exists',
  rental_rates_uq: 'This company already has a rate for this truck type and route',
  vehicle_types_name_key: 'A vehicle type with this name already exists',
};
function mapDup(e: any): never {
  if (e?.code === '23505') throw new ApiError(409, 'DUPLICATE', dupMessages[e.constraint] ?? 'That value already exists');
  throw e;
}
const norm = (d: MasterDef, k: string, v: unknown) =>
  k === 'vehicle_number' && typeof v === 'string' ? v.toUpperCase().replace(/\s+/g, ' ') : v;

/** Job search text includes driver, vehicle and customer names — keep it in step. */
async function refreshSearch(c: any, key: string, id: string) {
  const sql: Record<string, string> = {
    drivers: 'select refresh_job_search(job_id) from transport_assignments where driver_id = $1 and is_current',
    vehicles: 'select refresh_job_search(job_id) from transport_assignments where vehicle_id = $1 and is_current',
    customers: 'select refresh_job_search(id) from transport_requests where customer_id = $1',
  };
  if (sql[key]) await c.query(sql[key], [id]);
}

export async function createMaster(actor: Actor, key: string, b: any) {
  const d = def(key);
  if (!may(actor, d, 'create')) throw forbidden();
  const values: Record<string, unknown> = {};
  for (const f of d.fields) {
    let raw = b[f.key];
    if (raw === undefined && f.type === 'bool') raw = true;          // new records start active
    if (raw === undefined && f.key === 'status') raw = 'available';
    values[f.key] = norm(d, f.key, parseField(f, raw));
  }
  await checkRefs(d, values);
  const keys = Object.keys(values);
  return tx(async (c) => {
    const r = await c.query(`insert into ${d.table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
      keys.map((k) => values[k])).catch(mapDup);
    const id = r.rows[0].id;
    if (key === 'customers') { const { ownNewCustomer } = await import('./commercial'); await ownNewCustomer(c, actor, id); }
    const label = String(values[d.fields[0].key]);
    await audit(c, actor, { entity_type: d.key, entity_id: id, action: `${cap(d.singular)} created`, new_value: label });
    return { id };
  });
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export async function updateMaster(actor: Actor, key: string, id: string, b: any) {
  const d = def(key);
  if (!may(actor, d, 'edit')) throw forbidden();
  if (!UUID.test(id)) throw notFound(cap(d.singular));
  const cur = await one(`select * from ${d.table} where id = $1 ${d.softDelete ? 'and deleted_at is null' : ''}`, [id]);
  if (!cur) throw notFound(cap(d.singular));
  const changes: Record<string, unknown> = {};
  for (const f of d.fields) {
    if (!(f.key in b)) continue;
    const v = norm(d, f.key, parseField(f, b[f.key]));
    const old = cur[f.key];
    const same = (old === null && v === null) || String(old ?? '') === String(v ?? '') ||
      (f.type === 'number' && old !== null && v !== null && Number(old) === Number(v));
    if (!same) changes[f.key] = v;
  }
  if (!Object.keys(changes).length) return { id, changed: 0 };
  await checkRefs(d, changes);
  await tx(async (c) => {
    const keys = Object.keys(changes);
    await c.query(`update ${d.table} set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}
      ${'updated_at' in cur ? ', updated_at = now()' : ''} where id = $1`, [id, ...keys.map((k) => changes[k])]).catch(mapDup);
    for (const k of keys)
      await audit(c, actor, { entity_type: d.key, entity_id: id, action: `${cap(d.singular)} updated`,
        field: d.fields.find((f) => f.key === k)!.label, old_value: cur[k], new_value: changes[k] });
    await refreshSearch(c, key, id);
  });
  return { id, changed: Object.keys(changes).length };
}

export async function deleteMaster(actor: Actor, key: string, id: string) {
  const d = def(key);
  if (!may(actor, d, 'delete')) throw forbidden();
  if (!UUID.test(id)) throw notFound(cap(d.singular));
  const openJobs: Record<string, string> = {
    drivers: `select t.job_number from transport_assignments a join transport_requests t on t.id = a.job_id join job_statuses s on s.code = t.status_code
      where a.driver_id = $1 and a.is_current and s.stage in ('open','active') and t.deleted_at is null limit 5`,
    vehicles: `select t.job_number from transport_assignments a join transport_requests t on t.id = a.job_id join job_statuses s on s.code = t.status_code
      where a.vehicle_id = $1 and a.is_current and s.stage in ('open','active') and t.deleted_at is null limit 5`,
    customers: `select t.job_number from transport_requests t join job_statuses s on s.code = t.status_code
      where t.customer_id = $1 and s.stage in ('draft','open','active') and t.deleted_at is null limit 5`,
  };
  if (openJobs[key]) {
    const jobs = await q(openJobs[key], [id]);
    if (jobs.length) throw new ApiError(409, 'IN_USE', `Can't remove: still on open job(s) ${jobs.map((j) => j.job_number).join(', ')}. Reassign or finish them first.`);
  }
  if (key === 'vehicle_types') {
    const used = await one('select count(*)::int n from vehicles where vehicle_type_id = $1 and deleted_at is null', [id]);
    if (used!.n) throw new ApiError(409, 'IN_USE', `Can't remove: ${used!.n} vehicle(s) use this type. Mark it inactive instead.`);
  }
  await tx(async (c) => {
    if (key === 'drivers')      // a removed driver can no longer use the phone app
      await c.query(`update users set is_active = false, token_version = token_version + 1, updated_at = now()
        where id = (select user_id from drivers where id = $1)`, [id]);
    const r = d.softDelete
      ? await c.query(`update ${d.table} set deleted_at = now() where id = $1 and deleted_at is null returning id`, [id])
      : await c.query(`delete from ${d.table} where id = $1 returning id`, [id]).catch(() => {
          throw new ApiError(409, 'IN_USE', 'This is used on existing jobs. Mark it inactive instead.');
        });
    if (!r.rowCount) throw notFound(cap(d.singular));
    await audit(c, actor, { entity_type: d.key, entity_id: id, action: `${cap(d.singular)} removed` });
  });
  return { ok: true };
}

/**
 * 8 Dec (point 1): Customers / Vendors to Excel or CSV — exactly the rows the page shows with its filters and search (all
 * pages), under the same access rules (a Salesman gets only their own customers). One row per record.
 */
export async function exportMaster(actor: Actor, key: string, p: Record<string, string>, format: string) {
  if (key !== 'customers' && key !== 'vendors') throw bad('Only customers and vendors can be exported');
  const d = def(key);
  const list = await listMaster(actor, key, { ...p, page: '1', page_size: '20000' }, 20000);
  const ids = list.rows.map((r: any) => r.id);
  // who handles each customer / where each vendor works — the people and coverage, as text
  const extra = new Map<string, string>(
    key === 'customers' ? (await q(`select s.customer_id id, string_agg(u.full_name || case when s.is_main then ' (main)' else '' end, ', ' order by s.is_main desc, u.full_name) t
        from customer_salesmen s join users u on u.id = s.user_id where s.removed_at is null and s.customer_id = any($1) group by s.customer_id`, [ids])).map((r: any) => [r.id, r.t])
    : (await q(`select a.vendor_id id, string_agg(distinct coalesce(a.country_code, a.port_code, rg.name, '') || case when cardinality(a.modes) > 0 then ' (' || array_to_string(a.modes, '/') || ')' else '' end
          || case when a.priority = 1 then ' ★' else '' end, ', ') t
        from agent_coverage a left join regions rg on rg.id = a.region_id where a.vendor_id = any($1) group by a.vendor_id`, [ids])).map((r: any) => [r.id, r.t]));
  await (await import('./ports')).ensurePortsLoaded();                     // the country names (loaded once)
  const countries = new Map<string, string>((await q('select code, name from countries')).map((r: any) => [r.code, r.name]));
  const fields = d.fields.filter((f) => !['longtext'].includes(f.type) || ['address', 'remarks'].includes(f.key));
  const head = [...fields.map((f) => f.label), key === 'customers' ? 'Salesman' : 'Covers (★ preferred)'];
  const cell = (f: any, v: any) => v === null || v === undefined ? '' : f.type === 'bool' ? (v ? 'Active' : 'Inactive') : f.type === 'country' ? countries.get(v) ?? v
    : f.options ? (f.options.find((o: any) => o.value === v)?.label ?? v) : Array.isArray(v) ? v.join(', ') : String(v);
  const rows = list.rows.map((r: any) => [...fields.map((f) => cell(f, r[f.key])), extra.get(r.id) ?? '']);
  const base = `${d.title} ${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })}`;
  if (format === 'csv') {
    const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const text = [head, ...rows].map((r) => r.map((v) => esc(String(v))).join(',')).join('\r\n');
    return { body: Buffer.from('\ufeff' + text, 'utf8'), type: 'text/csv; charset=utf-8', name: `${base}.csv`, count: rows.length };
  }
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook(); wb.creator = 'RFS CRM';
  const ws = wb.addWorksheet(d.title, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.addRow(head).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  for (const r of rows) ws.addRow(r);
  ws.columns.forEach((c, i) => { c.width = Math.min(60, Math.max(12, head[i].length + 2, ...rows.slice(0, 500).map((r) => String(r[i] ?? '').length + 2))); });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: head.length } };
  return { body: Buffer.from(await wb.xlsx.writeBuffer()), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: `${base}.xlsx`, count: rows.length };
}
