/**
 * 9 Dec: the agent rate library — every agent rate received is kept (vendor_requests + vendor_rate_charges, and each earlier
 * version in vendor_rate_versions) and shown here by port (POL → POD), across all enquiries.
 * Only for the users the Super Admin gives "rates.library" (no role has it by default).
 */
import { Actor } from './auth';
import { bad, forbidden, q } from './db';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const canSeeRateLibrary = (a: Actor) => a.isSuperAdmin || a.has('rates.library');

export async function rateLibrary(actor: Actor, p: Record<string, string>) {
  if (!canSeeRateLibrary(actor)) throw forbidden('Only users given the agent rate library can see it');
  const params: unknown[] = [];
  const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
  let w = '';
  if (p.pol?.trim()) w += ` and x.pol ilike ${add('%' + p.pol.trim() + '%')}`;
  if (p.pod?.trim()) w += ` and x.pod ilike ${add('%' + p.pod.trim() + '%')}`;
  if (p.mode) w += ` and x.mode = ${add(p.mode)}`;
  if (p.direction) w += ` and x.direction = ${add(p.direction)}`;
  if (p.vendor_id) { if (!isUuid(p.vendor_id)) throw bad('Invalid filter'); w += ` and x.vendor_id = ${add(p.vendor_id)}`; }
  if (p.q?.trim()) { const v = add('%' + p.q.trim().toLowerCase() + '%');
    w += ` and (lower(x.vendor_name) like ${v} or lower(coalesce(x.carrier, '')) like ${v} or lower(coalesce(x.routing, '')) like ${v} or lower(x.request_no) like ${v} or lower(coalesce(x.enquiry, '')) like ${v})`; }
  const show = ['valid', 'all', 'history'].includes(p.show) ? p.show : 'valid';
  if (show === 'valid') w += ` and not x.earlier and (x.rate_valid_until is null or x.rate_valid_until >= (now() at time zone 'Asia/Dubai')::date)`;
  if (show === 'all') w += ' and not x.earlier';
  const rows = await q(`with base as (
      select r.id request_id, r.request_no, r.vendor_id, v.name vendor_name, r.job_file_id, coalesce(f.enquiry_ref, f.job_no) enquiry,
        upper(trim(coalesce(nullif(er.pol, ''), f.port_of_loading, '—'))) pol, upper(trim(coalesce(nullif(er.pod, ''), f.port_of_discharge, '—'))) pod,
        f.mode, f.direction, r.rate_source, r.status, r.rate_version, coalesce(r.received_at, r.updated_at) received_at
      from vendor_requests r join vendors v on v.id = r.vendor_id left join job_files f on f.id = r.job_file_id left join enquiry_routes er on er.id = r.route_id
      where r.service = 'rate' and r.quoted_cost is not null and r.status <> 'cancelled'),
    x as (
      select b.*, false earlier, r.quoted_cost, r.currency, r.carrier, r.routing, r.transit_days, r.free_days, r.rate_valid_until, r.inclusions, r.exclusions,
        (select coalesce(jsonb_agg(jsonb_build_object('section', c.section, 'description', c.description, 'basis', c.basis, 'quantity', c.quantity, 'amount', c.amount, 'currency', c.currency) order by c.sort_order), '[]')
          from vendor_rate_charges c where c.request_id = b.request_id and c.rate_version = b.rate_version) charges
      from base b join vendor_requests r on r.id = b.request_id
      union all
      select b.request_id, b.request_no, b.vendor_id, b.vendor_name, b.job_file_id, b.enquiry, b.pol, b.pod, b.mode, b.direction, b.rate_source, b.status,
        h.rate_version, h.at, true, (h.snapshot->>'quoted_cost')::numeric, h.snapshot->>'currency', h.snapshot->>'carrier', h.snapshot->>'routing',
        (h.snapshot->>'transit_days')::int, (h.snapshot->>'free_days')::int, (h.snapshot->>'rate_valid_until')::date, h.snapshot->>'inclusions', h.snapshot->>'exclusions',
        coalesce(h.snapshot->'charges', '[]')
      from base b join vendor_rate_versions h on h.request_id = b.request_id where h.snapshot->>'quoted_cost' is not null)
    select x.* from x where true ${w}
    order by x.pol, x.pod, x.mode, x.earlier, x.currency, x.quoted_cost limit 1000`, params);
  // the port pairs, each with its cheapest rate per currency (current, valid rates only)
  const today = new Date().toISOString().slice(0, 10);
  const ports: Record<string, any> = {};
  for (const r of rows) {
    const k = `${r.pol}|${r.pod}|${r.mode ?? ''}`;
    const g = (ports[k] ??= { pol: r.pol, pod: r.pod, mode: r.mode, rates: 0, agents: new Set<string>(), cheapest: {} as Record<string, number> });
    g.rates++; g.agents.add(r.vendor_name);
    const valid = !r.earlier && (!r.rate_valid_until || new Date(r.rate_valid_until).toISOString().slice(0, 10) >= today);
    if (valid && r.currency) g.cheapest[r.currency] = Math.min(g.cheapest[r.currency] ?? Infinity, Number(r.quoted_cost));
  }
  return { show, rows, ports: Object.values(ports).map((g: any) => ({ ...g, agents: g.agents.size })) };
}
