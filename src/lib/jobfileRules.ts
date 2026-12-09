// Labels and lists for Job Files and quotations — shared by the screens and the server.

export const DIRECTIONS: [string, string][] = [['import', 'Import'], ['export', 'Export'], ['cross_trade', 'Cross-trade'], ['domestic', 'Domestic']];
export const MODES: [string, string][] = [['sea_fcl', 'Sea FCL'], ['sea_lcl', 'Sea LCL'], ['air', 'Air'], ['road', 'Road / land'], ['courier', 'Courier'], ['other', 'Others']];
/** Modes with no vessel / flight, booking legs or BL draft (migration 024 added courier and others). */
export const noVessel = (m: string | null | undefined) => ['road', 'courier', 'other'].includes(String(m));
/** Modes with no ports or airports of their own: courier goes door to door, "others" is whatever the job is. */
export const noPorts = (m: string | null | undefined) => ['courier', 'other'].includes(String(m));
export const JF_STATUSES: [string, string, string][] = [
  // code, name, colour
  ['enquiry', 'Enquiry / quoting', '#8A94A6'], ['open', 'Open', '#5B6B82'], ['booked', 'Booked', '#2B6CB0'], ['in_transit', 'In transit', '#553C9A'],
  ['arrived', 'Arrived', '#2C7A7B'], ['delivering', 'Clearance / delivery', '#B7791F'],
  ['closed', 'Closed', '#22543D'], ['cancelled', 'Cancelled', '#9B2C2C'],
];
export const jfStatusName = (c: string) => JF_STATUSES.find((s) => s[0] === c)?.[1] ?? c;
export const jfStatusColor = (c: string) => JF_STATUSES.find((s) => s[0] === c)?.[2] ?? '#6B7280';
export const label = (list: [string, string, ...unknown[]][], code: string | null | undefined) => (code ? list.find((x) => x[0] === code)?.[1] ?? code : '—');

export const CONTAINER_TYPES = ['20GP', '40GP', '40HC', '45HC', '20RF', '40RF', '20OT', '40OT', '20FR', '40FR', 'Other'];
export const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];

export const SERVICE_TYPES: [string, string][] = [
  ['sea_fcl', 'Sea freight FCL'], ['sea_lcl', 'Sea freight LCL'], ['air', 'Air freight'], ['road', 'Land / cross-border'],
  ['customs', 'Customs clearance'], ['transport', 'Pickup and delivery'], ['warehousing', 'Warehousing / 3PL'], ['door_to_door', 'Door-to-door package'],
];
export const CHARGE_UNITS: [string, string][] = [
  ['shipment', 'per shipment'], ['container', 'per container'], ['cbm', 'per CBM'], ['kg', 'per kg'], ['trip', 'per trip'],
  ['pallet', 'per pallet'], ['carton', 'per carton'], ['day', 'per day'], ['lump_sum', 'lump sum'],
  ['bl', 'per BL / AWB'], ['document', 'per document'],   // migration 044
];
export const Q_STATUSES: [string, string, string][] = [
  ['draft', 'Draft', '#8A94A6'], ['pending_approval', 'Waiting for approval', '#B7791F'], ['approved', 'Approved — ready to send', '#2B6CB0'],
  ['sent', 'Sent to customer', '#553C9A'], ['accepted', 'Accepted', '#22543D'], ['rejected', 'Not accepted', '#9B2C2C'],
  ['expired', 'Expired', '#6B7280'], ['cancelled', 'Cancelled', '#6B7280'],
];
export const qStatusName = (c: string) => Q_STATUSES.find((s) => s[0] === c)?.[1] ?? c;
export const qStatusColor = (c: string) => Q_STATUSES.find((s) => s[0] === c)?.[2] ?? '#6B7280';

/**
 * The milestone plan a new Job File starts with. Planned and actual dates are filled in by hand.
 * Steps that a service does not need are simply left out (e.g. no customs step without clearance).
 */
export function milestonePlan(direction: string, mode: string, needs: { clearance: boolean; transport: boolean; warehouse: boolean }): [string, string][] {
  const out: [string, string][] = [];
  const air = mode === 'air', road = mode === 'road';
  if (mode === 'courier' || mode === 'other') {
    const fin: [string, string] = needs.warehouse ? ['warehouse_received', 'Received in warehouse'] : ['delivered', 'Delivered to consignee'];
    return [['collected', mode === 'courier' ? 'Picked up by the courier' : 'Started'], ...(needs.clearance ? [['customs_cleared', 'Customs cleared'] as [string, string]] : []), fin];
  }
  const finalStep: [string, string] = needs.warehouse ? ['warehouse_received', 'Received in warehouse'] : ['delivered', 'Delivered to consignee'];
  if (direction === 'domestic' || (road && direction !== 'export' && direction !== 'import')) {
    out.push(['collected', 'Cargo collected']);
    if (needs.clearance) out.push(['customs_cleared', 'Customs cleared']);
    out.push(finalStep);
    return out;
  }
  if (direction === 'export') {
    out.push(['booking_confirmed', 'Booking confirmed'], ['cargo_collected', 'Cargo collected']);
    if (needs.clearance) out.push(['customs_cleared', 'Export customs cleared']);
    out.push(['departed', air ? 'Flight departed' : road ? 'Truck departed' : 'Vessel departed'],
      ['documents_released', air ? 'AWB released' : 'BL released'], ['arrived', 'Arrived at destination']);
    return out;
  }
  // import and cross-trade
  out.push(['pre_alert', 'Pre-alert / documents received'], ['departed', air ? 'Flight departed origin' : road ? 'Truck departed origin' : 'Vessel departed origin'],
    ['arrived', air ? 'Flight arrived' : road ? 'Truck arrived at border' : 'Vessel arrived']);
  if (!road && direction === 'import') out.push(['delivery_order', 'Delivery order collected']);
  if (needs.clearance) out.push(['customs_cleared', 'Customs cleared']);
  if (direction === 'import') out.push(finalStep);
  return out;
}

/** 7 Dec: the transhipment port from the routing ("Via Colombo", "via Singapore and Colombo" → the port names); null when direct. */
export function viaOf(routing: unknown): string | null {
  const s = String(routing ?? '').trim();
  const m = /\bvia\s+(.+)$/i.exec(s);
  if (m) return m[1].replace(/[.;]+$/, '').trim().slice(0, 80) || null;
  // 9 Dec: a chain of stops — "MAD – AUH (EY102, air) – DXB (road feeder)", "Madrid to Abu Dhabi to Dubai", "MAD-AUH-DXB":
  // the stops between the first and the last (flight numbers and notes in brackets left out)
  const plain = s.replace(/\([^)]*\)/g, ' ');
  const parts = (/^\s*[A-Z]{3}(\s*-\s*[A-Z]{3})+\s*$/.test(plain) ? plain.split('-') : plain.split(/\s[–—-]\s|→|>|\s+to\s+/i))
    .map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return parts.length > 2 ? parts.slice(1, -1).join(' and ').slice(0, 80) : null;
}
/** 26 Nov: one line of an option's shipment details for the customer (PDF, print, Excel, email). Empty values are left out. */
export function detailText(d: any): string {
  return detailRows(d).map(([k, v]) => `${k}: ${v}`).join(' · ');
}
/** 9 Dec: the same details as label / value pairs, for the table on the PDF and in the email ("Line" is now "Carrier"). */
export function detailRows(d: any): [string, string][] {
  if (!d) return [];
  const day = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : s);
  const has = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== '';
  const days = (n: unknown) => `${n} day${Number(n) === 1 ? '' : 's'}`;
  return ([['POL', d.pol], ['POD', d.pod], ['Carrier', d.line], ['Routing', d.routing], ['Transit', has(d.transit_days) ? days(d.transit_days) : null],
    ['Free days', d.free_days], ['ETD', has(d.etd) ? day(d.etd) : null], ['ETA', has(d.eta) ? day(d.eta) : null], ['Valid until', has(d.valid_until) ? day(d.valid_until) : null]] as [string, unknown][])
    .filter(([, v]) => has(v)).map(([k, v]) => [k, String(v)]);
}
