/**
 * 4 Dec (point 8): "Previous vendor rate available" — before asking the agents again, the rates we already received for a
 * similar shipment (any enquiry, anyone's).
 *  - Similar = same mode and the same ports (or the same countries), then compared on what matters for the price: containers,
 *    weight and volume, DG, direction and the services in the scope. Every difference is shown.
 *  - A rate past its validity is marked "Expired" and can only be looked at, never reused.
 *  - "Use this rate" (a valid one, after you confirm) adds it to this enquiry as a vendor rate — the same vendor, amount,
 *    currency, validity and charge lines — with where it came from. Nothing is used by itself; "Ask for a fresh rate" stays.
 * Only people who see costs see this.
 */
import { Actor } from './auth';
import { ApiError, bad, forbidden, notFound, one, q } from './db';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });

type Shp = { mode: string | null; direction: string | null; pol: string | null; pod: string | null; pol_code: string | null; pod_code: string | null;
  origin_country: string | null; destination_country: string | null; containers: string | null; weight: number | null; volume: number | null; dg: boolean; incoterm: string | null;
  needs_clearance: boolean | null; needs_transport: boolean | null; cargo: string | null };

async function shipment(id: string): Promise<Shp | null> {
  const f = await one(`select f.mode, f.direction, f.port_of_loading pol, f.port_of_discharge pod, f.pol_code, f.pod_code, f.origin_country, f.destination_country,
      (select string_agg(n || 'x' || size_type, ', ' order by size_type) from (select size_type, count(*) n from job_file_containers where job_file_id = f.id and deleted_at is null group by size_type) c) containers,
      coalesce(f.gross_weight_kg, (select sum(weight_kg) from job_file_cargo_lines where job_file_id = f.id))::float weight,
      coalesce(f.volume_cbm, (select sum(cbm) from job_file_cargo_lines where job_file_id = f.id))::float volume,
      f.incoterm, f.needs_clearance, f.needs_transport, f.cargo_description cargo
     from job_files f where f.id = $1`, [id]);
  if (!f) return null;
  const { dgFromText } = await import('../lib/opsRules');
  return { ...f, containers: f.containers ?? containersIn(f.cargo), cargo: f.cargo ? String(f.cargo).slice(0, 120) : null,
    dg: dgFromText(f.cargo).dg === 'check' };   // DG words in the cargo description
}

/** An enquiry keeps the containers asked for in its cargo text ("Rice · 2x40HC") until the real ones are added. */
export function containersIn(text: unknown) {
  const n = new Map<string, number>();
  for (const m of String(text ?? '').matchAll(/(\d+)\s*[x×*]\s*(20|40|45)\s*'?\s*(GP|DV|ST|HC|HQ|RF|RH|OT|FR)?\b/gi)) {
    const t = `${m[2]}${(m[3] ?? 'GP').toUpperCase().replace(/HQ/, 'HC').replace(/DV|ST/, 'GP').replace(/RH/, 'RF')}`;
    n.set(t, (n.get(t) ?? 0) + Number(m[1]));
  }
  return n.size ? [...n].sort().map(([t, c]) => `${c}x${t}`).join(', ') : null;
}

/** How alike two shipments are (0–100) and what differs; null when the route or mode is not the same. */
export function compareShipments(a: Shp, b: Shp) {
  if (!a.mode || a.mode !== b.mode) return null;
  const port = (x: string | null, xc: string | null, y: string | null, yc: string | null) => (xc && yc ? xc === yc : !!x && !!y && norm(x) === norm(y));
  const samePorts = port(a.pol, a.pol_code, b.pol, b.pol_code) && port(a.pod, a.pod_code, b.pod, b.pod_code);
  const sameCountries = !!a.origin_country && a.origin_country === b.origin_country && !!a.destination_country && a.destination_country === b.destination_country;
  if (!samePorts && !sameCountries) return null;
  let score = samePorts ? 60 : 35;
  const diffs: string[] = [];
  if (!samePorts) diffs.push(`Other ports: ${b.pol ?? '?'} → ${b.pod ?? '?'}`);
  const near = (x: number | null, y: number | null, tol: number) => (x && y ? Math.abs(x - y) / Math.max(x, y) <= tol : null);
  if (a.mode === 'sea_fcl') {
    if (a.containers && b.containers) { if (norm(a.containers) === norm(b.containers)) score += 20; else diffs.push(`Containers ${b.containers} (this one ${a.containers})`); }
  } else {
    const w = near(a.weight, b.weight, 0.3), v = near(a.volume, b.volume, 0.3);
    if (w === true) score += 10; else if (w === false) diffs.push(`Weight ${b.weight} kg (this one ${a.weight} kg)`);
    if (v === true) score += 10; else if (v === false) diffs.push(`Volume ${b.volume} CBM (this one ${a.volume} CBM)`);
  }
  if (a.dg === b.dg) score += 10; else diffs.push(b.dg ? 'That cargo was DG' : 'That cargo was not DG');
  if (a.direction === b.direction) score += 5;
  if ((a.incoterm ?? '') === (b.incoterm ?? '')) score += 5; else if (a.incoterm && b.incoterm) diffs.push(`Incoterm ${b.incoterm} (this one ${a.incoterm})`);
  if (!!a.needs_clearance !== !!b.needs_clearance || !!a.needs_transport !== !!b.needs_transport) diffs.push('Different services in the scope (clearance / transport)');
  return { score: Math.min(100, score), diffs };
}

export async function similarRates(actor: Actor, fileId: string) {
  if (!actor.fin.buyingView) throw forbidden('Only people who see costs see earlier vendor rates');
  const { loadFile } = await import('./jobfiles');
  await loadFile(actor, fileId);
  const me = await shipment(fileId);
  if (!me?.mode) return { rates: [] };
  const rows = await q<any>(`select r.id, r.request_no, r.quoted_cost::float quoted_cost, r.currency, r.rate_valid_until, coalesce(r.received_at, r.updated_at) received_at, r.transit_days, r.carrier,
       v.name vendor_name, f.id file_id, coalesce(f.job_no, f.enquiry_ref) file_ref,
       (select quote_no from quotations x where x.job_file_id = f.id and x.deleted_at is null order by x.updated_at desc limit 1) quote_no
     from vendor_requests r join vendors v on v.id = r.vendor_id join job_files f on f.id = r.job_file_id
     where r.service = 'rate' and r.quoted_cost is not null and r.status in ('quoted', 'confirmed', 'completed') and f.id <> $1 and f.deleted_at is null and f.mode = $2
       and coalesce(r.received_at, r.updated_at) > now() - interval '18 months'
     order by coalesce(r.received_at, r.updated_at) desc limit 200`, [fileId, me.mode]);
  const out: any[] = [];
  const cache = new Map<string, Shp | null>();
  for (const r of rows) {
    if (!cache.has(r.file_id)) cache.set(r.file_id, await shipment(r.file_id));
    const other = cache.get(r.file_id)!;
    const c = other && compareShipments(me, other);
    if (!c || c.score < 60) continue;
    const vu = r.rate_valid_until ? String(r.rate_valid_until instanceof Date ? r.rate_valid_until.toISOString() : r.rate_valid_until).slice(0, 10) : null;
    out.push({ ...r, rate_valid_until: vu, valid: vu ? vu >= today() : null, score: c.score, differences: c.diffs,
      pol: other!.pol, pod: other!.pod, mode: other!.mode, containers: other!.containers, weight: other!.weight, volume: other!.volume, cargo: other!.cargo });
  }
  // valid ones first, then the closest, then the newest
  out.sort((a, b) => Number(b.valid === true) - Number(a.valid === true) || b.score - a.score || String(b.received_at).localeCompare(String(a.received_at)));
  return { rates: out.slice(0, 8) };
}

/** "Use this rate": after the person confirms, the earlier rate becomes a vendor rate on this enquiry (never an expired one). */
export async function reuseRate(actor: Actor, fileId: string, b: any) {
  if (!actor.fin.buyingView || !(actor.isSuperAdmin || actor.has('vendors.requests'))) throw forbidden();
  if (b.confirm !== true) throw bad('Confirm that you use this earlier rate');
  if (!isUuid(b.vendor_request_id)) throw notFound('Rate');
  const { rates } = await similarRates(actor, fileId);
  const r = rates.find((x) => x.id === b.vendor_request_id);
  if (!r) throw new ApiError(409, 'NOT_SIMILAR', 'That rate is not one of the earlier rates for a similar shipment');
  if (r.valid === false) throw new ApiError(409, 'RATE_EXPIRED', `That rate expired on ${r.rate_valid_until} — ask for a fresh rate`);
  const src = await one('select vendor_id, rate_version, inclusions, exclusions, transit_days, free_days, routing, carrier from vendor_requests where id = $1', [r.id]);
  const charges = await q(`select section, description, basis, quantity, amount, currency, exchange_rate from vendor_rate_charges where request_id = $1 and rate_version = $2 order by sort_order`, [r.id, src.rate_version]);
  const vr = await import('./vendorreqs');
  const made: any = await vr.createVendorRequest(actor, { vendor_id: src.vendor_id, service: 'rate', job_file_id: fileId, route_id: b.route_id || undefined,
    description: `Earlier rate reused: ${r.request_no} (${r.file_ref}${r.quote_no ? `, quotation ${r.quote_no}` : ''}), received ${String(r.received_at).slice(0, 10)}${r.rate_valid_until ? `, valid until ${r.rate_valid_until}` : ''}` });
  const id = made.id as string;
  await vr.vendorRequestAction(actor, id, { status: 'quoted', quoted_cost: String(r.quoted_cost), currency: r.currency, rate_valid_until: r.rate_valid_until || undefined,
    ...(charges.length ? { charges: charges.map((c: any) => ({ ...c, quantity: String(c.quantity), amount: String(c.amount), exchange_rate: String(c.exchange_rate ?? 1) })) } : {}) });
  return { ok: true, vendor_request_id: id };
}
