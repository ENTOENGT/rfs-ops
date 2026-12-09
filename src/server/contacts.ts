/**
 * Several contacts per customer (operations, accounts, escalation…) — migration 013; and, 9 Dec (migration 064), per agent too.
 * The fields follow the old system's Party Maintenance contacts: Salute, Name, Office phone, Mobile, Email, Designation (no fax).
 * A customer contact also has "main contact" and how it gets our emails (To / CC / not by default).
 */
import { Actor } from './auth';
import { audit, bad, forbidden, notFound, one, q, tx } from './db';
import { phoneProblem } from '../lib/requestRules';

const UUID = /^[0-9a-f-]{36}$/i;
export const SALUTES = ['Mr', 'Ms', 'Mrs', 'Miss', 'Dr'];
const canViewCust = (a: Actor) => a.has('customers.manage') || a.has('jobs.view') || a.has('jobfiles.view_all') || a.has('jobfiles.view_department') || a.has('quotes.view');
const canViewAgent = (a: Actor) => a.has('vendors.manage') || a.has('vendors.view') || a.has('jobfiles.view_all') || a.has('jobfiles.view_department') || a.has('quotes.view');

type Kind = 'customer' | 'agent';
const K = {
  customer: { table: 'customer_contacts', parent: 'customers', key: 'customer_id', perm: ['customers.manage'], entity: 'customer', name: 'Customer', view: canViewCust },
  agent: { table: 'vendor_contacts', parent: 'vendors', key: 'vendor_id', perm: ['vendors.manage', 'vendors.edit'], entity: 'vendor', name: 'Agent', view: canViewAgent },
} as const;

const canEdit = (a: Actor, kind: Kind) => (K[kind].perm as readonly string[]).some((p) => a.has(p as any));

/** "mr." → "Mr"; empty → null; anything else is refused. */
export function salute(v: unknown): string | null {
  const s = String(v ?? '').trim().replace(/\.$/, '');
  if (!s) return null;
  const hit = SALUTES.find((x) => x.toLowerCase() === s.toLowerCase());
  if (!hit) throw bad(`Salute: ${SALUTES.join(', ')}`);
  return hit;
}

async function list(actor: Actor, kind: Kind, id: string) {
  const k = K[kind];
  if (!k.view(actor)) throw forbidden();
  if (!UUID.test(id)) throw notFound(k.name);
  const p = await one(`select id, name${kind === 'customer' ? ', service_instructions' : ''} from ${k.parent} where id = $1 and deleted_at is null`, [id]);
  if (!p) throw notFound(k.name);
  const rows = await q(`select id, salutation, full_name, role, phone, mobile, email, remarks${kind === 'customer' ? ', is_primary, email_as' : ''} from ${k.table}
    where ${k.key} = $1 and deleted_at is null order by ${kind === 'customer' ? 'is_primary desc, ' : ''}full_name`, [id]);
  return { [kind === 'customer' ? 'customer' : 'agent']: p, contacts: rows, can_edit: canEdit(actor, kind) };
}

async function save(actor: Actor, kind: Kind, id: string, b: any) {
  const k = K[kind];
  if (!canEdit(actor, kind)) throw forbidden();
  if (!UUID.test(id)) throw notFound(k.name);
  await tx(async (c) => {
    if (!(await one(`select 1 from ${k.parent} where id = $1 and deleted_at is null`, [id], c))) throw notFound(k.name);
    if (b.remove) {
      if (!UUID.test(String(b.id ?? ''))) throw bad('Choose the contact');
      const r = await one(`update ${k.table} set deleted_at = now() where id = $1 and ${k.key} = $2 and deleted_at is null returning full_name`, [b.id, id], c);
      if (!r) throw notFound('Contact');
      await audit(c, actor, { entity_type: k.entity, entity_id: id, action: 'Contact removed', old_value: r.full_name });
      return;
    }
    const name = String(b.full_name ?? '').trim();
    if (!name || name.length > 120) throw bad('Enter the contact name');
    const phone = (v: unknown) => { const x = String(v ?? '').trim() || null; if (x) { const p = phoneProblem(x); if (p) throw bad(p); } return x; };
    const mobile = phone(b.mobile), office = phone(b.phone);
    const email = String(b.email ?? '').trim() || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Email address is not valid');
    if (!mobile && !office && !email) throw bad('Enter a phone number or an email');
    const vals = { salutation: salute(b.salutation), full_name: name, role: String(b.role ?? '').trim().slice(0, 60) || null, phone: office, mobile, email,
      remarks: String(b.remarks ?? '').trim().slice(0, 500) || null,
      ...(kind === 'customer' ? { is_primary: !!b.is_primary,
        // migration 033: how this contact gets emails by default (empty = main contact in To, others offered)
        email_as: ['to', 'cc', 'none'].includes(String(b.email_as)) ? String(b.email_as) : null } : {}) };
    if (kind === 'customer' && vals.is_primary) await c.query('update customer_contacts set is_primary = false where customer_id = $1', [id]);
    const ks = Object.keys(vals), vs = Object.values(vals);
    if (b.id) {
      if (!UUID.test(String(b.id))) throw bad('Choose the contact');
      const r = await one(`update ${k.table} set ${ks.map((x, i) => `${x} = $${i + 3}`).join(', ')} where id = $1 and ${k.key} = $2 and deleted_at is null returning id`, [b.id, id, ...vs], c);
      if (!r) throw notFound('Contact');
      await audit(c, actor, { entity_type: k.entity, entity_id: id, action: 'Contact changed', new_value: name });
    } else {
      await c.query(`insert into ${k.table} (${k.key}, ${ks.join(', ')}) values ($1, ${ks.map((_, i) => `$${i + 2}`).join(', ')})`, [id, ...vs]);
      await audit(c, actor, { entity_type: k.entity, entity_id: id, action: 'Contact added', new_value: name });
    }
  });
  return list(actor, kind, id);
}

export const listContacts = (actor: Actor, customerId: string) => list(actor, 'customer', customerId);
export const saveContact = (actor: Actor, customerId: string, b: any) => save(actor, 'customer', customerId, b);
export const listAgentContacts = (actor: Actor, vendorId: string) => list(actor, 'agent', vendorId);
export const saveAgentContact = (actor: Actor, vendorId: string, b: any) => save(actor, 'agent', vendorId, b);
