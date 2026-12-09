/**
 * Point 13 (1 Dec; 9 Dec: whole number, not 10): the customer sees each total rounded to the nearest whole number (no decimals), with no rounding line.
 * The difference goes into the biggest line it fits into exactly (quantity a whole number that divides it), so the lines still
 * add up to the total. Our own lines, cost and margin stay exactly as entered; the difference is shown inside the CRM.
 */
type Line = { quantity: string | number; sell_rate: string | number; optional?: boolean | null; route_id?: string | null; sell_amount?: any };

const fils = (v: unknown) => Math.round(Number(v ?? 0) * 100);
export const roundWhole = (f: number) => Math.round(f / 100) * 100;   // fils → nearest 1.00 (3125.40 → 3125)

export function customerRounded<T extends Line>(lines: T[]): { lines: T[]; round_off: number; by_route: Record<string, number> } {
  const out = lines.map((l) => ({ ...l }));
  const groups = new Map<string, number[]>();
  out.forEach((l, i) => { if (!l.optional) groups.set(String(l.route_id ?? ''), [...(groups.get(String(l.route_id ?? '')) ?? []), i]); });
  const by_route: Record<string, number> = {};
  let all = 0;
  for (const [k, idx] of groups) {
    const amt = (i: number) => Math.round(Number(out[i].quantity) * fils(out[i].sell_rate));
    const total = idx.reduce((t, i) => t + amt(i), 0);
    const diff = roundWhole(total) - total;
    if (!diff) continue;
    const fits = idx.filter((i) => { const q = Number(out[i].quantity); return Number.isInteger(q) && q > 0 && diff % q === 0 && fils(out[i].sell_rate) + diff / q > 0; })
      .sort((a, b) => amt(b) - amt(a));
    if (!fits.length) continue;                                       // nothing it fits into exactly: the total stays as it is
    const i = fits[0], q = Number(out[i].quantity);
    out[i].sell_rate = ((fils(out[i].sell_rate) + diff / q) / 100).toFixed(2);
    if ('sell_amount' in out[i]) (out[i] as any).sell_amount = ((amt(i)) / 100).toFixed(2);
    by_route[k] = diff / 100; all += diff;
  }
  return { lines: out, round_off: all / 100, by_route };
}
