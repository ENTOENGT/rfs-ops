/**
 * 7 Dec (point 3): sizes that look wrong or do not fit — checked against the cargo limits (Settings → Cargo size limits).
 * The check only warns: the customer's sizes are never changed by the CRM; a person corrects them if needed.
 *  - any mode: a size that looks like the wrong unit (2 cm, 3,000 cm), weight that does not match the size (too heavy / too light)
 *  - FCL: a piece that does not pass the door of any standard container (needs open top / flat rack), or needs a high cube
 *  - LCL: a piece over the shared-container limits (the CFS must confirm)
 *  - AIR: a piece over the lower deck of a passenger aircraft (freighter only), or over a freighter's main deck
 */
export type CargoLimit = { kind: string; code: string; name: string; inner_length_cm: any; inner_width_cm: any; inner_height_cm: any;
  door_width_cm?: any; door_height_cm?: any; max_piece_kg?: any; airline?: string | null; is_active?: boolean; verified_on?: string | null };
export type DimWarning = { line: number; text: string };

const CM: Record<string, number> = { cm: 1, in: 2.54, m: 100 };
const n = (v: unknown) => Number(v);
const fmt = (v: number) => Math.round(v).toLocaleString('en-US');

export function checkCargo(lines: any[], mode: string | null | undefined, limits: CargoLimit[], carrier?: string | null): DimWarning[] {
  const out: DimWarning[] = [];
  const live = limits.filter((x) => x.is_active !== false);
  lines.forEach((l, i) => {
    const f = CM[l?.dim_unit] ?? 1;
    const [L, W, H] = [n(l?.length) * f, n(l?.width) * f, n(l?.height) * f];
    const pcs = Math.max(1, Math.round(n(l?.pieces) || 1));
    if (![L, W, H].every((x) => x > 0)) return;
    const say = (text: string) => { if (out.filter((w) => w.line === i).length < 3) out.push({ line: i, text }); };
    const size = `${fmt(L)} × ${fmt(W)} × ${fmt(H)} cm`;
    if (Math.min(L, W, H) < 2) say(`${size}: a side under 2 cm — were metres typed as cm?`);
    if (Math.max(L, W, H) > 2000) say(`${size}: a side over 20 m — were millimetres typed as cm?`);
    const kg = n(l?.weight_kg) / pcs, cbm = (L * W * H) / 1e6;
    if (kg > 0 && cbm > 0) {
      const density = kg / cbm;
      if (density > 3000) say(`${fmt(kg)} kg per piece for ${cbm.toFixed(3)} CBM is very heavy for its size — check the weight and sizes`);
      else if (density < 10) say(`${fmt(kg)} kg per piece for ${cbm.toFixed(3)} CBM is very light for its size — check the weight and sizes`);
    }
    const long = Math.max(L, W), wide = Math.min(L, W);           // a piece may turn on the floor; it stays the right way up
    const fits = (x: CargoLimit, door = false) => long <= n(x.inner_length_cm || Infinity) && wide <= n((door ? x.door_width_cm : x.inner_width_cm) || x.inner_width_cm || Infinity)
      && H <= n((door ? x.door_height_cm : x.inner_height_cm) || x.inner_height_cm || Infinity);
    if (mode === 'sea_fcl') {
      const boxes = live.filter((x) => x.kind === 'container' && !/OT$/.test(x.code));
      if (boxes.length && !boxes.some((x) => fits(x, true)))
        say(`${size} does not pass the door of any standard container (largest: ${boxes.map((x) => `${x.code} door ${fmt(n(x.door_width_cm))} × ${fmt(n(x.door_height_cm))} cm, ${fmt(n(x.inner_length_cm))} cm long`).slice(-1)[0]}) — out of gauge: open top or flat rack`);
      else if (boxes.some((x) => /GP$/.test(x.code)) && !boxes.filter((x) => /GP$/.test(x.code)).some((x) => fits(x, true)) && boxes.some((x) => fits(x, true)))
        say(`${size} is taller than a standard container door — it needs a high cube (${boxes.filter((x) => fits(x, true)).map((x) => x.code).join(' / ')})`);
    }
    if (mode === 'sea_lcl') {
      const c = live.find((x) => x.kind === 'lcl');
      if (c && (!fits(c) || (n(c.max_piece_kg) > 0 && kg > n(c.max_piece_kg))))
        say(`${size}${kg ? `, ${fmt(kg)} kg a piece` : ''} is over the shared-container limits (${fmt(n(c.inner_length_cm))} × ${fmt(n(c.inner_width_cm))} × ${fmt(n(c.inner_height_cm))} cm${n(c.max_piece_kg) ? `, ${fmt(n(c.max_piece_kg))} kg` : ''}) — the CFS must confirm (special handling)`);
    }
    if (mode === 'air') {
      // an airline's own limits when the carrier is known and your team has added them; else the general ones
      const own = carrier ? live.filter((x) => x.kind === 'air' && x.airline && String(carrier).toLowerCase().includes(String(x.airline).toLowerCase())) : [];
      const air = own.length ? own : live.filter((x) => x.kind === 'air' && !x.airline);
      const over = (x: CargoLimit) => !fits(x) || (n(x.max_piece_kg) > 0 && kg > n(x.max_piece_kg));
      const lower = air.find((x) => /LOWER/.test(x.code)), main = air.find((x) => /MAIN/.test(x.code));
      if (own.length && own.every(over)) say(`${size}${kg ? `, ${fmt(kg)} kg a piece` : ''} is over ${own[0].airline}'s limits you saved — check with the airline`);
      else if (!own.length && main && over(main)) say(`${size}${kg ? `, ${fmt(kg)} kg a piece` : ''} is over a freighter's main deck (general limit ${fmt(n(main.inner_height_cm))} cm high) — check with the airline before quoting`);
      else if (!own.length && lower && over(lower)) say(`${size}${kg ? `, ${fmt(kg)} kg a piece` : ''} is too big for the lower deck of a passenger aircraft (general limit ${fmt(n(lower.inner_height_cm))} cm high) — freighter only; check with the airline`);
    }
  });
  return out;
}
