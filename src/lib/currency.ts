/**
 * Currencies on the freight side (quotations, agent rates and their charge lines, cargo value).
 * Exchange rates are kept in Settings as "1 unit = x AED" (fx_USD, fx_EUR, fx_INR, fx_CNY); AED is always 1.
 * Transport, PRO, messenger and warehouse stay in the company currency (AED) — they are billed in the UAE.
 */
export const CURRENCIES: [string, string][] = [['AED', 'UAE dirham'], ['USD', 'US dollar'], ['EUR', 'Euro'], ['INR', 'Indian rupee'], ['CNY', 'Chinese yuan']];
export const CURRENCY_CODES = CURRENCIES.map(([c]) => c);
export const isCurrency = (v: unknown) => CURRENCY_CODES.includes(String(v ?? '').toUpperCase());
export const FX_KEYS = CURRENCY_CODES.filter((c) => c !== 'AED').map((c) => `fx_${c}`);

/** "1 <from> = ? <to>", from the AED rates in Settings; null when a rate is missing. */
export function fxRate(from: string, to: string, aed: Record<string, number | string | null | undefined>) {
  if (!from || !to || from === to) return 1;
  const r = (c: string) => (c === 'AED' ? 1 : Number(aed[c] ?? aed[`fx_${c}`]) || null);
  const a = r(from), b = r(to);
  return a && b ? Math.round((a / b) * 1e6) / 1e6 : null;
}

/**
 * 6 Dec: separate BUYING and SELLING rates, for imports and for exports (Settings: fx_import_buy_USD, fx_export_sell_EUR, …).
 * Buying converts what we pay (vendor and local-charge costs); selling converts what the customer pays (a charge shown to
 * the customer in another currency, the all-in total, the customer's target). Cross trade uses the export rates; anything
 * else the import rates. A currency without its own buying/selling rate uses the general rate (fx_USD …).
 */
export type FxSide = 'buy' | 'sell';
export const fxDir = (direction?: string | null): 'import' | 'export' => (direction === 'export' || direction === 'cross_trade' ? 'export' : 'import');
export const FX_SIDE_KEYS = (['import', 'export'] as const).flatMap((d) => (['buy', 'sell'] as const).flatMap((s) => CURRENCY_CODES.filter((c) => c !== 'AED').map((c) => `fx_${d}_${s}_${c}`)));
export function fxFor(all: Record<string, number | string | null | undefined>, direction: string | null | undefined, side: FxSide) {
  const d = fxDir(direction), out: Record<string, number | null> = {};
  for (const c of CURRENCY_CODES) {
    if (c === 'AED') continue;
    const own = all[`${d}_${side}_${c}`] ?? all[`fx_${d}_${side}_${c}`];
    const gen = all[c] ?? all[`fx_${c}`];
    out[c] = own !== null && own !== undefined && own !== '' && Number(own) > 0 ? Number(own) : gen !== null && gen !== undefined && gen !== '' ? Number(gen) : null;
  }
  return out;
}
