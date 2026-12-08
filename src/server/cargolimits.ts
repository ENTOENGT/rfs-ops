/**
 * 7 Dec (point 3): the container / shared-container / aircraft sizes the CRM checks cargo against (migration 060), and the
 * check itself on an enquiry. Everyone signed in can read the limits (the enquiry form checks as you type); only people with
 * Settings rights change them. The check only warns — the customer's sizes are never changed.
 */
import { Actor, requirePerm } from './auth';
import { bad, notFound, one, q } from './db';
import type { Db } from './db';
import { checkCargo, type CargoLimit } from '../lib/dimRules';

const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
export const cargoLimits = (db?: Db): Promise<CargoLimit[]> => q(`select * from cargo_limits order by kind, airline nulls first, code`, [], db);

export async function listCargoLimits(_actor: Actor) { return { limits: await cargoLimits() }; }

const NUMS = ['inner_length_cm', 'inner_width_cm', 'inner_height_cm', 'door_width_cm', 'door_height_cm', 'capacity_cbm', 'max_piece_kg', 'max_payload_kg'] as const;
export async function saveCargoLimit(actor: Actor, b: any) {
  requirePerm(actor, 'settings.manage');
  const kind = String(b?.kind ?? '');
  if (!['container', 'lcl', 'air'].includes(kind)) throw bad('Choose container, LCL or air');
  const code = String(b?.code ?? '').trim().toUpperCase().slice(0, 30), name = String(b?.name ?? '').trim().slice(0, 120);
  if (!code || !name) throw bad('Enter a code and a name');
  const v: Record<string, number | null> = {};
  for (const k of NUMS) {
    const x = b?.[k] === '' || b?.[k] === null || b?.[k] === undefined ? null : Number(b[k]);
    if (x !== null && !(x > 0 && x < 100000)) throw bad(`${k.replace(/_/g, ' ')}: enter a number above 0`);
    v[k] = x;
  }
  if (!v.inner_length_cm || !v.inner_width_cm || !v.inner_height_cm) throw bad('Enter the length, width and height (cm)');
  const verified = b?.verified_on ? String(b.verified_on).slice(0, 10) : null;
  if (verified && !/^\d{4}-\d{2}-\d{2}$/.test(verified)) throw bad('Verified on: use a date');
  const airline = kind === 'air' && String(b?.airline ?? '').trim() ? String(b.airline).trim().slice(0, 80) : null;
  const vals = [kind, code, name, ...NUMS.map((k) => v[k]), airline, String(b?.source ?? '').trim().slice(0, 300) || null, verified,
    String(b?.note ?? '').trim().slice(0, 300) || null, b?.is_active !== false, actor.full_name];
  if (b?.id) {
    if (!isUuid(b.id)) throw notFound('Size limit');
    const r = await one(`update cargo_limits set kind = $2, code = $3, name = $4, ${NUMS.map((k, i) => `${k} = $${i + 5}`).join(', ')}, airline = $13, source = $14,
      verified_on = $15, note = $16, is_active = $17, updated_by = $18, updated_at = now() where id = $1 returning id`, [b.id, ...vals]);
    if (!r) throw notFound('Size limit');
    return { ok: true, id: r.id };
  }
  const dup = await one(`select 1 from cargo_limits where kind = $1 and code = $2 and coalesce(airline, '') = coalesce($3, '')`, [kind, code, airline]);
  if (dup) throw bad(`${code}${airline ? ` for ${airline}` : ''} is already in the list — change that row instead`);
  const r = await one(`insert into cargo_limits (kind, code, name, ${NUMS.join(', ')}, airline, source, verified_on, note, is_active, updated_by)
    values (${vals.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, vals);
  return { ok: true, id: r.id };
}

/** The warnings for a shipment's cargo lines (shown on the enquiry; the AI reader adds them to its notes). */
export async function cargoWarnings(lines: any[], mode: string | null | undefined, carrier?: string | null, db?: Db) {
  return lines.length ? checkCargo(lines, mode, await cargoLimits(db), carrier) : [];
}
