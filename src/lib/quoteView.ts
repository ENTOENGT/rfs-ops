import { customerRounded } from './quoteRound';

/**
 * 4 Dec (point 9): the quotation as the customer sees it — each line in its own currency (local charges in AED, freight in
 * USD), a total per currency (each rounded to the nearest whole number), and one total in the quotation's currency at the stated rate.
 * Used by the email, the PDF, the print page and the answer page, so they all show the same figures.
 */
export type ViewLine = { description: string; charge_unit?: string; quantity: string | number; sell_rate: string | number; sell_currency?: string | null;
  sell_original?: string | number | null; sell_fx?: string | number | null; route_id?: string | null; section?: string | null; optional?: boolean | null; note?: string | null };
export type Shown<T> = T & { currency: string; rate: string; amount: string };
export type Totals = { by_currency: { currency: string; amount: string }[]; consolidated: { currency: string; amount: string; rates: { currency: string; fx: string }[] } | null; total: string };

const f2 = (n: number) => (n / 100).toFixed(2);

export function customerView<T extends ViewLine>(lines: T[], base: string) {
  const cur = (l: T) => (l.sell_currency && l.sell_currency !== base ? l.sell_currency : base);
  // round each currency of each option on its own: the key joins the option and the currency
  const keyed = lines.map((l) => ({ ...l, sell_rate: cur(l) === base ? l.sell_rate : (l.sell_original ?? '0'), route_id: `${l.route_id ?? ''}|${cur(l)}`, _route: l.route_id ?? null }));
  const rounded = customerRounded(keyed).lines;
  const shown: Shown<T>[] = rounded.map((r, i) => ({ ...lines[i], currency: cur(lines[i]), rate: Number(r.sell_rate).toFixed(2),
    amount: f2(Math.round(Number(r.quantity) * Math.round(Number(r.sell_rate) * 100))) }));
  const totals = (route: string | null | undefined): Totals => {
    const mine = shown.filter((l) => !l.optional && (route === undefined || (l.route_id ?? null) === route));
    const by = new Map<string, number>(), fx = new Map<string, number>();
    for (const l of mine) {
      by.set(l.currency, (by.get(l.currency) ?? 0) + Math.round(Number(l.amount) * 100));
      if (l.currency !== base && Number(l.sell_fx) > 0 && !fx.has(l.currency)) fx.set(l.currency, Number(l.sell_fx));
    }
    const by_currency = [...by].sort(([a], [b]) => (a === base ? -1 : b === base ? 1 : a.localeCompare(b))).map(([currency, v]) => ({ currency, amount: f2(v) }));
    const sum = [...by].reduce((t, [c, v]) => t + Math.round(v * (c === base ? 1 : fx.get(c) ?? 0)), 0);
    const consolidated = by_currency.length > 1 || (by_currency[0] && by_currency[0].currency !== base)
      ? { currency: base, amount: f2(sum), rates: [...fx].map(([currency, r]) => ({ currency, fx: String(r) })) } : null;
    return { by_currency, consolidated, total: consolidated ? consolidated.amount : by_currency[0]?.amount ?? '0.00' };
  };
  return { lines: shown, totals };
}

/** "USD 1,200.00 + AED 850.00" */
export const totalsText = (t: Totals) => t.by_currency.map((x) => `${x.currency} ${Number(x.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}`).join(' + ') || '0.00';
/** "1 AED = 0.2723 USD" lines for the consolidated total */
export const ratesText = (t: Totals) => (t.consolidated?.rates ?? []).map((r) => Number(r.fx) < 1
  ? `1 ${t.consolidated!.currency} = ${Number((1 / Number(r.fx)).toFixed(4))} ${r.currency}` : `1 ${r.currency} = ${Number(r.fx)} ${t.consolidated!.currency}`).join(', ');

/**
 * 4 Dec: the charges in blocks, like an agent's quotation — origin charges (in the agent's currency), freight, then our local
 * charges (in AED) — each with its own subtotal per currency. "If applicable" lines are not in any block (listed after the total).
 */
export const SECTIONS: [string, string][] = [['origin', 'Origin charges'], ['freight', 'Freight'], ['local', 'Local charges']];
export function sectionsOf<T extends { section?: string | null; optional?: boolean | null; currency: string; amount: string }>(ls: T[]) {
  return SECTIONS.map(([key, name]) => {
    const lines = ls.filter((l) => !l.optional && (l.section ?? 'freight') === key);
    const by = new Map<string, number>();
    for (const l of lines) by.set(l.currency, (by.get(l.currency) ?? 0) + Math.round(Number(l.amount) * 100));
    const subtotal = [...by].map(([currency, v]) => ({ currency, amount: f2(v) }));
    return { key, title: subtotal.length === 1 ? `${name} (${subtotal[0].currency})` : name, lines, subtotal };
  }).filter((s) => s.lines.length);
}

const r2s = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
/**
 * 6 Dec: a charge whose amounts are in its own currency (local charges: AED). Cost and selling keep that currency's figures;
 * the quotation's currency figures are worked out from them — never the other way round, so nothing is converted twice.
 */
export function nativeLine<T extends object>(l: T, c: string, costOrig: string, sellOrig: string, cur: string, rate: string, sellRate: string = rate) {
  if (c === cur) return { ...l, cost_currency: c, cost_original: costOrig, cost_fx: '1', cost_rate: costOrig, sell_currency: null, sell_original: null, sell_fx: null, sell_rate: sellOrig };
  // 6 Dec: the cost at the BUYING rate, the selling at the SELLING rate (Settings, by import / export)
  return { ...l, cost_currency: c, cost_original: costOrig, cost_fx: rate, cost_rate: r2s(Number(costOrig) * Number(rate)),
    sell_currency: c, sell_original: sellOrig, sell_fx: sellRate, sell_rate: r2s(Number(sellOrig) * Number(sellRate)) };
}
