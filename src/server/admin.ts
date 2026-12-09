import bcrypt from 'bcryptjs';
import { Actor, hashPassword, requirePerm, validatePassword } from './auth';
import { ApiError, audit, bad, getSetting, notFound, one, q, tx } from './db';

// User, role and department management lives in team.ts (Super Admin + department managers).
export { listUsers, createUser, updateUser, resetPassword, listRoles, createRole, setRolePermissions, listDepartments, saveDepartment, listDesignations, saveDesignation, setAssignableRoles } from './team';

export async function changeOwnPassword(actor: Actor, b: any) {
  const u = await one('select password_hash from users where id = $1', [actor.id]);
  if (!u || !(await bcrypt.compare(String(b.current_password ?? ''), u.password_hash)))
    throw new ApiError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
  const pw = validatePassword(b.new_password);
  if (pw === b.current_password) throw bad('Choose a different password from the current one');
  const r = await one(`update users set password_hash = $2, must_change_password = false, token_version = token_version + 1
      where id = $1 returning token_version`, [actor.id, await hashPassword(pw)]);
  await audit((await import('./db')).pool(), actor, { entity_type: 'user', entity_id: actor.id, action: 'Password changed', sensitivity: 'admin' });
  return r!.token_version as number;
}

// ---------------------------------------------------------------- lookups
export async function lookups(actor: Actor) {
  // Phone-app people get only what their screens use — not the customer, staff and fleet lists.
  if (actor.app_only) return {
    customers: [], locations: [], vehicle_types: [], drivers: [], vehicles: [], users: [],
    job_statuses: await q('select code, name, color, stage from job_statuses where is_active order by sort_order'),
    pod_statuses: await q('select code, name from pod_statuses where is_active order by sort_order'),
    departments: [], my_department: actor.department_id ? { id: actor.department_id, name: actor.department_name, side: actor.department_side } : null,
    document_types: await q(`select code, name from document_types where is_active and code = 'pod'`),
    expiry_warning_days: 30, currency: await getSetting('currency', 'AED'), timezone: await getSetting('timezone', 'Asia/Dubai'),
  };
  const { customerScopeSql } = await import('./commercial');
  const cp: unknown[] = [];
  const cscope = customerScopeSql(actor, cp);
  const out: Record<string, unknown> = {
    // Part E: Salesmen see their own customers (and unowned ones), Coordinators their Salesmen's
    customers: await q(`select c.id, c.name from customers c where c.is_active and c.deleted_at is null${cscope} order by c.name`, cp),
    locations: await q('select id, name, address, emirate, contact_person, contact_number from locations where is_active and deleted_at is null order by name'),
    vehicle_types: await q('select id, name from vehicle_types where is_active order by sort_order'),
    job_statuses: await q('select code, name, color, stage from job_statuses where is_active order by sort_order'),
    pod_statuses: await q('select code, name from pod_statuses where is_active order by sort_order'),
    departments: await q('select id, code, name, side from departments where is_active order by side, name'),
    my_department: actor.department_id ? { id: actor.department_id, name: actor.department_name, side: actor.department_side } : null,
    drivers: await q(`select id, full_name name, mobile from drivers where deleted_at is null and status <> 'inactive' and subcontractor_id is null order by full_name`),
    rental_companies: await q(`select id, name, contact_number from subcontractors where deleted_at is null and is_active order by name`),
    vehicles: await q(`select v.id, v.vehicle_number name, vt.name vehicle_type from vehicles v left join vehicle_types vt on vt.id = v.vehicle_type_id
      where v.deleted_at is null and v.status <> 'inactive' and v.subcontractor_id is null order by v.vehicle_number`),
    expiry_warning_days: await getSetting('expiry_warning_days', 30),
    users: await q(`select u.id, u.full_name name, d.code department from users u left join departments d on d.id = u.department_id
      where u.deleted_at is null order by u.full_name`),
    document_types: await q('select code, name from document_types where is_active and ($1 or not is_commercial) order by name',
      [actor.fin.sellingView && actor.has('documents.view_commercial')]),
    currency: await getSetting('currency', 'AED'),
    extra_currencies: await getSetting('extra_currencies', []),   // 8 Dec: added in Settings
    // multi-currency: AED value of 1 USD / EUR / INR / CNY / GBP (Settings)
    fx: Object.fromEntries((await q(`select key, value from settings where key like 'fx\\_%'`)).map((r) => [String(r.key).slice(3), r.value === null ? null : Number(r.value)])),
    timezone: await getSetting('timezone', 'Asia/Dubai'),
    // Commercials (Part E): who can be Salesman / Coordinator on an enquiry
    salesmen: await q(`select u.id, u.full_name name, u.division, u.coordinator_id,
      array(select sc.coordinator_id from salesman_coordinators sc where sc.salesman_id = u.id) coordinator_ids from users u join roles r on r.id = u.role_id
      where r.code = 'sales' and u.is_active and u.deleted_at is null order by u.full_name`),
    coordinators: await q(`select u.id, u.full_name name, u.division from users u join roles r on r.id = u.role_id
      where r.code = 'coordinator' and u.is_active and u.deleted_at is null order by u.full_name`),
    agent_coordinators: await q(`select u.id, u.full_name name from users u join roles r on r.id = u.role_id
      where r.code = 'agent_coordinator' and u.is_active and u.deleted_at is null order by u.full_name`),
    me_coordinator_id: (await one('select coordinator_id from users where id = $1', [actor.id]))?.coordinator_id ?? null,
    me_coordinator_ids: (await q('select coordinator_id from salesman_coordinators where salesman_id = $1', [actor.id])).map((r) => r.coordinator_id),
    money_screens: (await getSetting('money_screens', true)) !== false,
    vendors: await q(`select id, name, vendor_type from vendors where deleted_at is null and is_active order by name`),
  };
  if (actor.fin.buyingView || actor.has('rentals.approve') || actor.has('vehicles.manage'))
    out.rental_rates = await q(`select r.id, r.subcontractor_id, r.vehicle_type_id, r.from_place, r.to_place, r.standard_cost
      from rental_rates r join subcontractors s on s.id = r.subcontractor_id
      where r.deleted_at is null and r.is_active and s.deleted_at is null order by r.from_place, r.to_place`);
  if (actor.fin.buyingView) out.expense_types = await q('select code, name from expense_types where is_active order by sort_order');
  if (actor.fin.sellingView) {
    out.revenue_types = await q('select code, name from revenue_types where is_active order by sort_order');
    out.vat_rate = await getSetting('vat_rate', 5);
  }
  return out;
}

export async function listNotifications(actor: Actor) {
  try { const { runPodReminders } = await import('./documents'); await runPodReminders(); } catch (e) { console.error('POD reminders', e); }
  try { const { maybeRunDocumentCleanup } = await import('./documents'); await maybeRunDocumentCleanup(); } catch (e) { console.error('Document clean-up', e); }
  try { const { runProReminders } = await import('./pro'); await runProReminders(); } catch (e) { console.error('PRO reminders', e); }
  try { const { runCaseEscalations } = await import('./cases'); await runCaseEscalations(); } catch (e) { console.error('Case escalations', e); }
  const rows = await q(`select id, type, event, title, actor_name, job_id, run_id, pro_id, job_file_id, quotation_id, case_id, vendor_request_id, read_at, created_at from notifications
    where user_id = $1 and not exists (select 1 from job_files dl where dl.id = notifications.job_file_id and dl.deleted_at is not null) and not exists (select 1 from quotations dq where dq.id = notifications.quotation_id and dq.deleted_at is not null) order by created_at desc limit 50`, [actor.id]);   // 8 Dec: none for a deleted record
  return { unread: rows.filter((r) => !r.read_at).length, rows };
}
export async function markNotificationsRead(actor: Actor, ids?: string[]) {
  await q(`update notifications set read_at = now() where user_id = $1 and read_at is null
    and ($2::uuid[] is null or id = any($2))`, [actor.id, ids?.length ? ids : null]);
  return { ok: true };
}

export async function createCustomer(actor: Actor, b: any) {
  requirePerm(actor, 'customers.manage');
  const name = String(b.name ?? '').trim();
  if (!name) throw bad('Customer name is required');
  const dup = await one('select id from customers where lower(name) = lower($1) and deleted_at is null', [name]);
  if (dup) throw new ApiError(409, 'CUSTOMER_EXISTS', 'A customer with this name already exists', { id: dup.id });
  const c = await one(`insert into customers (name, contact_person, contact_number, email) values ($1,$2,$3,$4) returning id, name`,
    [name, b.contact_person || null, b.contact_number || null, b.email || null]);
  const { ownNewCustomer } = await import('./commercial');
  await ownNewCustomer((await import('./db')).pool(), actor, c.id);   // a Salesman owns the customer they create
  await audit((await import('./db')).pool(), actor, { entity_type: 'customer', entity_id: c.id, action: 'Customer created', new_value: name });
  return c;
}
