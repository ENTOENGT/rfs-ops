/**
 * Cargo lines on an enquiry (migration 023): each line is a number of packages of one type and one size.
 * Totals (packages, weight, CBM, chargeable weight) are worked out here, the same way on the screen and on the server.
 */
export const PACKAGE_TYPES = ['Cartons', 'Pallets', 'Crates', 'Wooden boxes', 'Drums', 'Bags', 'Bales', 'Rolls', 'Bundles', 'Pieces', 'Loose', 'Other'];
export const DIM_UNITS: [string, string, number][] = [['cm', 'cm', 0.01], ['in', 'inch', 0.0254], ['m', 'm', 1]];
/** kg per CBM from the divisors: air L×W×H(cm) ÷ 6000 (166.67 kg), road ÷ 3000 (333.33 kg), courier ÷ 5000 (200 kg). 9 Dec: exact, was 167 / 333. */
export const VOLUMETRIC_KG_PER_CBM: Record<string, number> = { air: 1e6 / 6000, road: 1e6 / 3000, courier: 1e6 / 5000 };
/** Full-container enquiries are priced per container and "Others" may not be cargo at all, so their dimensions are optional. */
export const dimsRequired = (mode: string | null | undefined) => !!mode && !['sea_fcl', 'other'].includes(mode);

export type CargoLine = { package_type: string; package_other?: string | null; pieces: number | string; length: number | string; width: number | string;
  height: number | string; dim_unit: string; weight_kg: number | string };

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** CBM of one line: pieces × L × W × H, converted to metres. */
export function lineCbm(l: Partial<CargoLine>) {
  const f = DIM_UNITS.find((u) => u[0] === l.dim_unit)?.[2] ?? 0.01;
  return round(n(l.pieces) * n(l.length) * f * n(l.width) * f * n(l.height) * f, 3);
}

/** 9 Dec: the weight a per-kg charge is billed on — always the HIGHEST of gross, volumetric and any chargeable weight given. Null when none is known. */
export function chargeableKg(mode: string | null | undefined, ...kgs: unknown[]) {
  const [gross, cbm, ...stated] = kgs;
  const per = VOLUMETRIC_KG_PER_CBM[mode ?? ''];
  const all = [n(gross), per ? n(cbm) * per : 0, ...stated.map(n)].filter((v) => v > 0);
  return all.length ? round(Math.max(...all), 2) : null;
}

/** Totals for the whole shipment. `chargeable_kg` for air and road; `wm` (weight or measure, in revenue tons) for sea LCL. */
export function cargoTotals(lines: Partial<CargoLine>[], mode?: string | null) {
  const packages = lines.reduce((s, l) => s + n(l.pieces), 0);
  const weight = round(lines.reduce((s, l) => s + n(l.weight_kg), 0), 2);
  const cbm = round(lines.reduce((s, l) => s + lineCbm(l), 0), 3);
  const per = VOLUMETRIC_KG_PER_CBM[mode ?? ''];
  const types = [...new Set(lines.map((l) => (l.package_type === 'Other' ? l.package_other || 'Other' : l.package_type) ?? '').filter(Boolean))];
  return {
    packages, weight, cbm,
    package_type: types.length === 1 ? types[0] : types.length > 1 ? 'Mixed' : null,
    volumetric_kg: per ? round(cbm * per, 2) : null,
    chargeable_kg: per ? round(Math.max(weight, cbm * per), 2) : null,
    wm: mode === 'sea_lcl' ? round(Math.max(cbm, weight / 1000), 3) : null,
  };
}

/** What is wrong with one line, or null. */
export function lineProblem(l: Partial<CargoLine>): string | null {
  if (!PACKAGE_TYPES.includes(String(l.package_type ?? ''))) return 'Choose the package type';
  if (l.package_type === 'Other' && !String(l.package_other ?? '').trim()) return 'Type the package type';
  if (!Number.isInteger(Number(l.pieces)) || Number(l.pieces) < 1) return 'Number of packages must be a whole number of 1 or more';
  for (const k of ['length', 'width', 'height'] as const) if (!(Number(l[k]) > 0)) return 'Length, width and height must be more than 0';
  if (!DIM_UNITS.some((u) => u[0] === l.dim_unit)) return 'Choose cm, inch or m';
  if (!(Number(l.weight_kg) > 0)) return 'Weight must be more than 0';
  return null;
}

export const blankLine = (copy?: Partial<CargoLine>): CargoLine => ({ package_type: copy?.package_type ?? 'Cartons', package_other: copy?.package_other ?? '', pieces: '', length: '', width: '', height: '', dim_unit: copy?.dim_unit ?? 'cm', weight_kg: '' });
/** Lines with nothing typed in are dropped before saving (so an untouched blank line is not an error). */
export const typedLines = (lines: Partial<CargoLine>[] | undefined) =>
  (lines ?? []).filter((l) => ['pieces', 'length', 'width', 'height', 'weight_kg'].some((k) => String((l as any)[k] ?? '').trim() !== ''));

/**
 * 27 Nov: total packages written in words — "40 pallets (20 pallets per container)" → 40; "20 pallets per container, 2x40HC" → 40.
 * null when the text does not say. Used when no cargo lines (with sizes) were given.
 */
export function packagesFrom(text: unknown): number | null {
  const s = String(text ?? '');
  const unit = '(?:pallets?|pkgs?|packages?|cartons?|ctns?|boxes|crates?|drums?|bags?|bales?|rolls?|pieces|pcs|skids?)';
  for (const m of s.matchAll(new RegExp(`(\\d{1,5})\\s*${unit}\\b(?!\\s*(?:per|each|\\/|in each))`, 'gi'))) return Number(m[1]);
  const per = s.match(new RegExp(`(\\d{1,5})\\s*${unit}\\s*(?:per|each|\\/|in each)\\s*(?:container|cntr|ctnr|box)`, 'i'));
  if (!per) return null;
  const boxes = [...s.matchAll(/(\d{1,3})\s*(?:x|×|\*)\s*(?:20|40|45)/gi)].reduce((t, m) => t + Number(m[1]), 0);
  return boxes ? Number(per[1]) * boxes : null;
}
