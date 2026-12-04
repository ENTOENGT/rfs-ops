/**
 * Operations rules (21 Nov 2026, batch 1) — how an experienced freight forwarding executive reads an enquiry. One place, used
 * by the AI reading a new enquiry email, by the AI reading the customer's replies, by "what is still missing" and by the
 * "ask the customer" email, so they all agree:
 *
 *  - Services from the Incoterm AND what the customer actually asked for. The Incoterm gives the default; the customer's own
 *    words win; a clash between the two is flagged, never silently decided.
 *  - "General cargo" (or non-DG / non-hazardous) = Non-DG: no DG question. DG words (UN number, class, MSDS, lithium…) = check.
 *  - FCL: never ask stackable.
 *  - "Ready for collection" with no date = ready today; a date given wins.
 *  - CIF / CIP import: the seller insures — no insurance question.
 *
 * Import = our customer is the UAE buyer. Export and cross trade = our customer is the seller (as in incotermRules).
 */
export type Svc = 'origin_pickup' | 'export_clearance' | 'freight' | 'import_clearance' | 'delivery';
export type YesNo = 'yes' | 'no' | 'unknown';
export type Asked = Partial<Record<Svc | 'insurance', YesNo>>;

const ALL: Svc[] = ['origin_pickup', 'export_clearance', 'freight', 'import_clearance', 'delivery'];
export const SVC_LABEL: Record<Svc, string> = {
  origin_pickup: 'pickup at origin', export_clearance: 'export clearance', freight: 'freight', import_clearance: 'import clearance', delivery: 'delivery',
};
/** What the BUYER arranges and pays under each Incoterm (the seller does the rest). */
const BUYER: Record<string, Svc[]> = {
  EXW: ['origin_pickup', 'export_clearance', 'freight', 'import_clearance', 'delivery'],
  FCA: ['freight', 'import_clearance', 'delivery'], FAS: ['freight', 'import_clearance', 'delivery'], FOB: ['freight', 'import_clearance', 'delivery'],
  CFR: ['import_clearance', 'delivery'], CPT: ['import_clearance', 'delivery'], CIF: ['import_clearance', 'delivery'], CIP: ['import_clearance', 'delivery'],
  DAP: ['import_clearance'], DPU: ['import_clearance'], DDP: [],
};
const SELLER_INSURES = ['CIF', 'CIP'];

/** The services that are our customer's side of the deal under this term, or null when the term is not known. */
export function customerScope(term: string | null | undefined, direction: string | null | undefined): Set<Svc> | null {
  const t = String(term ?? '').toUpperCase();
  if (!BUYER[t]) return null;
  return direction === 'import' ? new Set(BUYER[t]) : new Set(ALL.filter((s) => !BUYER[t].includes(s)));
}

export type ServiceDecision = { needs_clearance: boolean | null; needs_transport: boolean | null; insurance: 'yes' | 'no' | null;
  freight: boolean | null; job_type: string | null; reasons: string[]; flags: string[] };

/**
 * 4 Dec (point 5): which services to tick — the Incoterm and what the customer asked, together.
 *  - The freight is ticked when our customer pays it under the term (FOB import, CIF export…). "FOB" alone = Port-to-Port: Freight only.
 *  - Clearance and delivery / pickup are NOT ticked just because the term makes them our customer's side: only when the customer
 *    asks for them (or gives the address to collect from / deliver to). The person can tick them later.
 *  - EXW import: we collect at the supplier's door (part of the freight). Anything asked that is the other party's side is flagged.
 *  - No term, or nothing we can do under it (DDP import, EXW export…): nothing ticked, and a question to ask.
 * Job type: Port-to-Port / Door-to-Port / Port-to-Door / Door-to-Door, from who collects and who delivers.
 */
export function decideServices(x: { incoterm?: string | null; direction?: string | null; asked?: Asked; pickup_address?: string | null; delivery_address?: string | null }): ServiceDecision {
  const t = String(x.incoterm ?? '').toUpperCase();
  const a = x.asked ?? {};
  const scope = customerScope(t, x.direction);
  const out: ServiceDecision = { needs_clearance: null, needs_transport: null, insurance: null, freight: null, job_type: null, reasons: [], flags: [] };
  const has = (v: unknown) => String(v ?? '').trim() !== '';
  const imp = x.direction === 'import', exp = x.direction === 'export';
  if (scope) for (const s of ALL) if (a[s] === 'yes' && !scope.has(s)) {
    out.flags.push(`The customer asks for ${SVC_LABEL[s]}, but under ${t} that is the ${imp ? 'seller' : 'buyer'}'s side — confirm who pays it before quoting.`);
  }
  if (!imp && !exp) {
    if (a.insurance === 'yes' || a.insurance === 'no') out.insurance = a.insurance;
    return out;
  }
  // 1. freight: ours when our customer pays it under the term (or they ask for it)
  out.freight = a.freight === 'no' ? false : a.freight === 'yes' || !scope || scope.has('freight');
  out.reasons.push(out.freight ? (scope?.has('freight') ? `Freight: under ${t} our customer pays the freight.` : 'Freight: asked by the customer.')
    : `No freight: under ${t} the ${imp ? 'seller' : 'buyer'} pays the freight.`);
  // 2. UAE customs clearance: only when asked
  const clrKey = imp ? 'import_clearance' : 'export_clearance';
  out.needs_clearance = a[clrKey] === 'yes';
  out.reasons.push(out.needs_clearance ? 'Customs clearance: asked by the customer.'
    : a[clrKey] === 'no' ? 'No customs clearance: the customer clears it themselves.'
    : `Customs clearance not ticked: not asked${scope?.has(clrKey) ? ` (under ${t} it is our customer's side — tick it if they want us to clear)` : ''}.`);
  // 3. UAE transport: delivery (import) / pickup (export) — only when asked or the address is given
  const trKey = imp ? 'delivery' : 'origin_pickup';
  const addr = imp ? x.delivery_address : x.pickup_address;
  out.needs_transport = a[trKey] === 'no' ? false : a[trKey] === 'yes' || has(addr);
  out.reasons.push(out.needs_transport ? `${imp ? 'Delivery' : 'Pickup'}: the customer ${a[trKey] === 'yes' ? 'asks for it' : `gave the ${imp ? 'delivery' : 'pickup'} address`}.`
    : `${imp ? 'Delivery' : 'Pickup'} not ticked: not asked.`);
  if (out.needs_transport && scope && !scope.has(trKey)) out.flags.push(`${imp ? 'Delivery' : 'Pickup'} is asked, but under ${t} it is the ${imp ? 'seller' : 'buyer'}'s — confirm it is not paid twice.`);
  // 4. nothing for us under the term → ask
  if (!out.freight && !out.needs_clearance && !out.needs_transport)
    out.flags.push(scope ? `Under ${t} ${imp ? 'import' : 'export'} the ${imp ? 'seller' : 'buyer'} arranges the freight — ask the customer which services they want from us (clearance, ${imp ? 'delivery' : 'pickup'}).`
      : 'No Incoterm — ask the customer which services they need.');
  if (imp && t === 'DDP') out.flags.push('DDP import: the seller pays the duty and the delivery. Check who our customer is (the seller or the buyer) before quoting.');
  if (exp && t === 'DDP') out.flags.push('DDP export: duty and taxes at destination are on our customer — get the agent\'s duty estimate.');
  // 5. insurance: under CIF / CIP the seller insures
  if (SELLER_INSURES.includes(t)) {
    if (imp) { if (a.insurance === 'yes') out.flags.push(`The customer asks for insurance, but under ${t} the seller already insures — confirm they want extra cover.`); else { out.insurance = 'no'; out.reasons.push(`No insurance from us: under ${t} the seller insures the cargo.`); } }
    else { if (a.insurance === 'no') out.flags.push(`Under ${t} the seller must insure, but the customer says no insurance — confirm.`); else { out.insurance = 'yes'; out.reasons.push(`Insurance: under ${t} the seller insures the cargo.`); } }
  } else if (a.insurance === 'yes' || a.insurance === 'no') out.insurance = a.insurance;
  // 6. job type: is there a door at each end?
  out.job_type = jobTypeLabel({ incoterm: t, direction: x.direction, freight: out.freight, needs_clearance: out.needs_clearance, needs_transport: out.needs_transport,
    origin_pickup: a.origin_pickup === 'yes', door_delivery: a.delivery === 'yes' });
  if (out.job_type) out.reasons.unshift(`Job type: ${out.job_type}.`);
  return out;
}

/** 4 Dec: Port-to-Port / Door-to-Port / Port-to-Door / Door-to-Door (freight jobs), or Clearance & Delivery. Also shown on the enquiry form. */
export function jobTypeLabel(f: { incoterm?: string | null; direction?: string | null; freight?: boolean | null; needs_clearance?: boolean | null; needs_transport?: boolean | null;
  origin_pickup?: boolean; door_delivery?: boolean }) {
  const t = String(f.incoterm ?? '').toUpperCase(), imp = f.direction === 'import';
  if (!f.freight) return f.needs_clearance || f.needs_transport ? 'Clearance & Delivery' : null;
  const originDoor = imp ? t === 'EXW' || !!f.origin_pickup : !!f.needs_transport;
  const destDoor = imp ? !!f.needs_transport : ['DAP', 'DPU', 'DDP'].includes(t) || !!f.door_delivery;
  return `${originDoor ? 'Door' : 'Port'}-to-${destDoor ? 'Door' : 'Port'}`;
}

// ------------------------------------------------------------------ DG / general cargo
const NON_DG = /\b(non[-\s]?(dg|dangerous|hazardous|haz|hazmat)|not\s+(dg|dangerous|hazardous)|general\s+cargo|gen(\.|eral)?\s+cargo)\b/i;
const DG = /\b(dg|dangerous\s+goods?|hazardous|hazmat|imdg|imo\s*class|un\s?\d{4}|class\s?[1-9](\.\d)?|msds|sds|chemicals?|flammable|corrosive|toxic|lithium|batter(y|ies)|aerosols?|perfumes?|paints?|explosives?|radioactive|oxidi[sz]ing|gas\s+cylinders?|compressed\s+gas)\b/i;

/** "General cargo" / non-DG with no DG words → 'no'. DG words (outside "non-DG") → 'check' with the words. Otherwise null. */
export function dgFromText(text: unknown): { dg: 'no' | 'check' | null; words: string[] } {
  const s = String(text ?? '');
  const rest = s.replace(new RegExp(NON_DG.source, 'gi'), ' ');
  const words = [...new Set((rest.match(new RegExp(DG.source, 'gi')) ?? []).map((w) => w.trim()))];
  if (words.length) return { dg: 'check', words };
  return { dg: NON_DG.test(s) ? 'no' : null, words: [] };
}

// ------------------------------------------------------------------ cargo ready
const READY = /\b(ready\s+(for|to)\s+(collection|collect|pick[\s-]?up|dispatch|ship(ment)?|load(ing)?)|(cargo|goods|shipment|material|consignment)\s+(is\s+|are\s+)?(now\s+)?ready|available\s+for\s+(collection|pick[\s-]?up)|ready\s+at\s+(our|the)\s+(warehouse|factory|premises))\b/i;
export const READY_REMARK = 'Customer confirmed that the cargo is ready for collection.';
/** Does the text say the cargo is ready now? */
export const saysReady = (text: unknown) => READY.test(String(text ?? ''));

// ------------------------------------------------------------------ the sender's own words
/** A reply quotes our email (our questions say "hazardous (DG)", "ready for pickup"…): the rules read only what is above it. */
export function ownWords(text: unknown): string {
  const s = String(text ?? '');
  const cut = s.search(/\n\s*(-{2,}\s*Original Message|_{5,}|From:\s.+|On .{4,120} wrote:|Sent from my )/i);
  return cut > 0 ? s.slice(0, cut) : s;
}

// ------------------------------------------------------------------ which checklist questions are NOT asked
/** A checklist question the rules answer or make unnecessary for this enquiry (with the reason). */
export function notNeeded(label: string, f: Record<string, any>): string | null {
  if (/stack/i.test(label) && f.mode === 'sea_fcl') return 'FCL: stackable is not asked';
  if (/hazard|\bdg\b/i.test(label) && dgFromText(f.cargo_description).dg === 'no') return 'Non-DG (the customer said general cargo)';
  if (/insur/i.test(label) && f.direction === 'import' && SELLER_INSURES.includes(String(f.incoterm ?? '').toUpperCase())) return `${String(f.incoterm).toUpperCase()}: the seller insures`;
  if (/ready/i.test(label) && f.cargo_ready_confirmed) return 'Cargo ready for collection';
  return null;
}

/**
 * 26 Nov: what the file asks us to do that the Incoterm says is the other party's job (shown on the quotation and the local
 * charges). Only flags; nothing is changed. `quoted` = services the quotation charges for.
 */
export function scopeConflicts(x: { incoterm?: string | null; direction?: string | null; needs_clearance?: boolean | null; needs_transport?: boolean | null },
  quoted: Partial<Record<Svc, boolean>> = {}): string[] {
  const t = String(x.incoterm ?? '').toUpperCase();
  const scope = customerScope(t, x.direction);
  if (!scope || (x.direction !== 'import' && x.direction !== 'export')) return [];
  const imp = x.direction === 'import';
  const other = imp ? 'seller' : 'buyer';
  const want: Partial<Record<Svc, boolean>> = { ...quoted };
  if (x.needs_clearance) want[imp ? 'import_clearance' : 'export_clearance'] = true;
  if (x.needs_transport) want[imp ? 'delivery' : 'origin_pickup'] = true;
  return (Object.keys(want) as Svc[]).filter((s) => want[s] && !scope.has(s))
    .map((s) => `${SVC_LABEL[s].charAt(0).toUpperCase()}${SVC_LABEL[s].slice(1)} is in the scope, but under ${t} ${imp ? 'import' : 'export'} it is the ${other}'s side — confirm who pays it.`);
}
