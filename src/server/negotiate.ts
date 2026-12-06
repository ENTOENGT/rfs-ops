/**
 * Points 11 and 12 (1 Dec): the customer wants a lower price. Worked out here, never guessed:
 *  - Match it ourselves (point 12): the selling becomes the target, our margin takes the cut. The approval rules still apply.
 *  - Ask the vendor (point 11): what we ask the vendor is worked out from THEIR rate — never the customer's target, which has our
 *    margin in it. Enough off their rate that we still keep the minimum margin (Settings) at the customer's target.
 *  - Other vendors already quoted on the same enquiry who would fit at the target.
 * Only people who see cost AND selling see this.
 */
import { Actor } from './auth';
import { ApiError, audit, bad, forbidden, getSetting, notFound, one, q, tx } from './db';
import { fxRate, fxFor } from '../lib/currency';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (m: number, s: number) => (s > 0 ? r2((m / s) * 100) : null);

async function fxTable() {
  return Object.fromEntries((await q(`select key, value from settings where key like 'fx\\_%'`)).map((r: any) => [String(r.key).slice(3), r.value === null ? null : Number(r.value)]));
}

/** Which approvals a selling total would need (the same cap as "Send for approval": margin below 5% or above AED 100,000). */
export async function approvalsFor(x: { salesman_id: string | null; currency: string; direction?: string | null }, actor: Actor, sell: number, marginPct: number | null) {
  const sMin = Number(await getSetting('quote_salesman_margin_pct', 5)), sMax = Number(await getSetting('quote_salesman_value_aed', 100000));
  const toAed = fxRate(x.currency, 'AED', fxFor(await fxTable(), x.direction, 'sell'));
  const why = [(marginPct === null || marginPct < sMin) && `margin below ${sMin}%`, (toAed === null || sell * toAed > sMax) && `above AED ${sMax.toLocaleString('en-US')}`].filter(Boolean).join(', ');
  if (!why) return [] as string[];
  const out: string[] = [];
  if (x.salesman_id && x.salesman_id !== actor.id) out.push(`the Salesman (${why})`);
  if (!actor.has('quotes.approve')) out.push(`a manager (${why})`);
  return out;
}

export async function negotiationPlan(actor: Actor, id: string, p: { route_id?: string | null; target?: unknown; target_currency?: string | null }) {
  if (!(actor.fin.buyingView && actor.fin.sellingView)) throw forbidden('You need to see cost and selling for this');
  if (!isUuid(id)) throw notFound('Quotation');
  const { getQuotation } = await import('./quotations');
  const d: any = await getQuotation(actor, id);
  const routeId = isUuid(p.route_id) ? p.route_id : null;
  const all = await fxTable();
  const fx = fxFor(all, d.direction, 'sell'), fxB = fxFor(all, d.direction, 'buy');      // 6 Dec: the customer's money / ours
  let target = Number(String(p.target ?? '').replace(/,/g, ''));
  if (!Number.isFinite(target) || target <= 0) throw bad('Enter the customer\'s target price');
  const tCur = String(p.target_currency || d.currency).toUpperCase();
  if (tCur !== d.currency) {
    const k = fxRate(tCur, d.currency, fx);
    if (!k) throw bad(`No exchange rate from ${tCur} to ${d.currency} in Settings`);
    target = r2(target * k);
  }
  const ls = d.lines.filter((l: any) => !l.optional && (!routeId || l.route_id === routeId));
  if (!ls.length) throw bad('This option has no charges');
  const cost = r2(ls.reduce((t: number, l: any) => t + Number(l.cost_amount ?? 0), 0));
  const sell = r2(ls.reduce((t: number, l: any) => t + Number(l.sell_amount ?? 0), 0));
  // what the customer was sent for this option: the same figure as the email / PDF (per currency, rounded; all in the quotation's currency)
  const { customerView } = await import('../lib/quoteView');
  const shown = Number(customerView(ls, d.currency).totals(undefined).total);
  const min = Number(await getSetting('quote_min_margin_pct', 10));
  const x = await one('select salesman_id, currency, direction, job_file_id from quotations where id = $1', [id]);

  // point 12: match it ourselves
  const mMargin = r2(target - cost);
  const match = { sell: target, margin: mMargin, margin_pct: pct(mMargin, target), loss: mMargin < 0, cut: r2(shown - target),
    approvals: await approvalsFor(x, actor, target, pct(mMargin, target)) };

  // point 11: the vendor behind the biggest cost of this option
  const byVr = new Map<string, number>();
  for (const l of ls) if (l.vendor_request_id) byVr.set(l.vendor_request_id, (byVr.get(l.vendor_request_id) ?? 0) + Number(l.cost_amount ?? 0));
  const mainId = [...byVr.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  let vendor: any = null;
  const keepCost = r2(target * (1 - min / 100));                    // the most we can pay and still keep the minimum margin
  const reduction = r2(cost - keepCost);                            // what has to come off our cost (quotation currency)
  if (mainId) {
    const vr = await one(`select r.id, r.request_no, r.quoted_cost, r.currency, r.rate_version, r.route_id, r.target_cost, r.target_currency, v.name vendor_name, r.vendor_id
       from vendor_requests r join vendors v on v.id = r.vendor_id where r.id = $1`, [mainId]);
    const ourCost = r2(byVr.get(mainId)!);                          // this vendor's cost on the quotation (quotation currency)
    const k = Number(vr.quoted_cost) > 0 ? ourCost / Number(vr.quoted_cost) : fxRate(vr.currency, d.currency, fxB) ?? 1;
    const charges = await q(`select section, description, quantity::float quantity, amount::float amount, currency from vendor_rate_charges
       where request_id = $1 and rate_version = $2 order by sort_order`, [vr.id, vr.rate_version]);
    const ask = reduction > 0 ? Math.max(0, Math.floor(Number(vr.quoted_cost) - reduction / k)) : null;   // whole units, a little under rather than over
    const newCost = ask === null ? cost : r2(cost - (Number(vr.quoted_cost) - ask) * k);
    vendor = { vendor_request_id: vr.id, request_no: vr.request_no, vendor_name: vr.vendor_name, quoted: Number(vr.quoted_cost), currency: vr.currency,
      ask, off: ask === null ? 0 : r2(Number(vr.quoted_cost) - ask), off_pct: ask === null ? 0 : pct(Number(vr.quoted_cost) - ask, Number(vr.quoted_cost)),
      expected_cost: newCost, expected_margin: r2(target - newCost), expected_margin_pct: pct(target - newCost, target),
      asked: vr.target_cost ? { amount: Number(vr.target_cost), currency: vr.target_currency } : null,
      // freight is where agents usually move; fixed local charges (THC, documents, customs) rarely
      charges: charges.map((c: any) => ({ ...c, negotiable: c.section === 'freight' ? 'Most likely' : c.section === 'other' ? 'Maybe' : 'Rarely (fixed local charge)' })) };

    // other vendors already quoted for the same shipment / option
    const others = await q(`select r.id, r.request_no, r.quoted_cost::float quoted_cost, r.currency, v.name vendor_name from vendor_requests r join vendors v on v.id = r.vendor_id
       where r.job_file_id = $1 and r.id <> $2 and r.service = 'rate' and r.status in ('quoted', 'confirmed') and r.quoted_cost is not null
         and r.vendor_id <> $3 and ($4::uuid is null or r.route_id is null or r.route_id = $4) and coalesce(r.rate_valid_until, current_date) >= current_date`,
      [x.job_file_id, vr.id, vr.vendor_id, routeId]);
    vendor.others = others.map((o: any) => {
      const kk = fxRate(o.currency, d.currency, fxB);
      if (!kk) return null;
      const c2 = r2(cost - ourCost + o.quoted_cost * kk);
      return { vendor_request_id: o.id, request_no: o.request_no, vendor_name: o.vendor_name, quoted: o.quoted_cost, currency: o.currency,
        cost: c2, margin: r2(target - c2), margin_pct: pct(target - c2, target), fits: pct(target - c2, target)! >= min };
    }).filter(Boolean).sort((a: any, b: any) => a.cost - b.cost);
  }
  return { currency: d.currency, route_id: routeId, target, now: { sell: shown, cost, margin: r2(shown - cost), margin_pct: pct(shown - cost, shown) },
    min_margin_pct: min, keep_cost: keepCost, reduction, match, vendor,
    advice: shown < target ? `Our price is ${d.currency} ${r2(target - shown).toLocaleString('en-US')} BELOW the customer's own target — quote their target, not lower (the better rate is our margin). Use "Raise to the customer's target".`
      : shown === target ? 'We are at the customer\'s target.'
      : reduction <= 0 ? `You can match the target from our margin and still keep ${min}% — no need to ask the vendor.`
      : !vendor ? 'Matching the target goes below the minimum margin, and there is no vendor rate on this option to negotiate.'
      : `To match ${d.currency} ${target.toLocaleString('en-US')} and keep ${min}%, our cost must come down by ${d.currency} ${reduction.toLocaleString('en-US')}: ask ${vendor.vendor_name} for ${vendor.currency} ${vendor.ask?.toLocaleString('en-US')} (now ${vendor.currency} ${vendor.quoted.toLocaleString('en-US')}).` };
}

/**
 * 6 Dec: what each customer asked for (their latest "negotiate" answer with a target, per option) and where the option is
 * now — so a better vendor rate never takes the selling BELOW the customer's own target (that difference is our margin).
 */
export async function customerTargets(x: { id: string; currency: string; version_no?: number; direction?: string | null }, lines: any[], db?: any) {
  const asks = await q(`select distinct on (coalesce(a.route_id::text, '')) a.route_id, a.target_rate, coalesce(a.target_currency, $2) target_currency, a.version_no, a.answered_at, r.option_no
    from quote_answers a left join enquiry_routes r on r.id = a.route_id
    where a.quotation_id = $1 and a.answer = 'negotiate' and a.target_rate is not null order by coalesce(a.route_id::text, ''), a.answered_at desc`, [x.id, x.currency], db);
  if (!asks.length) return [];
  const fx = fxFor(await fxTable(), x.direction, 'sell');
  const { customerView } = await import('../lib/quoteView');
  return asks.map((a: any) => {
    const k = a.target_currency === x.currency ? 1 : fxRate(a.target_currency, x.currency, fx);
    const target = k ? r2(Number(a.target_rate) * k) : null;
    const mine = lines.filter((l) => !l.optional && (!a.route_id || l.route_id === a.route_id));
    const now = mine.length ? Number(customerView(mine, x.currency).totals(undefined).total) : null;
    return { route_id: a.route_id, option_no: a.option_no, target, target_text: `${a.target_currency} ${Number(a.target_rate).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
      now, below: target !== null && now !== null && now < target - 0.005, gap: target !== null && now !== null ? r2(target - now) : null };
  });
}

/** 6 Dec: a better vendor rate came in on a shipment whose customer gave a target — tell the team to quote the target, not lower. */
export async function targetReminder(c: any, actor: Actor, fileId: string, requestId: string, detail: string) {
  const t = await one(`select a.target_rate, coalesce(a.target_currency, x.currency) cur, x.id, x.quote_no, r.option_no from quote_answers a join quotations x on x.id = a.quotation_id
    left join enquiry_routes r on r.id = a.route_id
    where x.job_file_id = $1 and a.answer = 'negotiate' and a.target_rate is not null and x.status in ('draft','pending_approval','approved','sent')
    order by a.answered_at desc limit 1`, [fileId], c);
  if (!t) return;
  const { notifyGroup } = await import('./notify');
  await notifyGroup(c, actor, fileId, 'quote_target', `${detail}. ${t.quote_no}${t.option_no ? ` option ${t.option_no}` : ''}: the customer asked for ${t.cur} ${Number(t.target_rate).toLocaleString('en-US')} — quote that, not lower; the better rate is our margin`,
    { quotationId: t.id, vendorRequestId: requestId });
}

/** Point 11: keep the figure we ask the vendor for — the "target rate" email to the vendor uses it (never the customer's selling target). */
export async function setVendorAsk(actor: Actor, b: any) {
  if (!actor.fin.buyingView || !(actor.isSuperAdmin || actor.has('vendors.requests'))) throw forbidden();
  if (!isUuid(b.vendor_request_id)) throw notFound('Rate request');
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw bad('Enter the rate to ask the vendor for');
  return tx(async (c) => {
    const r = await one('select id, currency, request_no, target_cost from vendor_requests where id = $1', [b.vendor_request_id], c);
    if (!r) throw notFound('Rate request');
    await c.query('update vendor_requests set target_cost = $2, target_currency = $3 where id = $1', [r.id, r2(amount), r.currency]);
    await audit(c, actor, { entity_type: 'vendor_request', entity_id: r.id, action: 'Rate to ask the vendor for', field: 'target_cost',
      old_value: r.target_cost === null ? null : String(r.target_cost), new_value: `${r.currency} ${r2(amount)}`, sensitivity: 'cost' });
    return { ok: true, amount: r2(amount), currency: r.currency };
  });
}

/** Point 12: the selling of one option becomes the customer's target — a new version, back to draft (then "Send for approval" as usual). */
export async function matchTarget(c: any, actor: Actor, x: any, lines: any[], b: any) {
  if (!(actor.fin.buyingView && actor.fin.sellingView)) throw forbidden('You need to see cost and selling to change the margin');
  const target = Math.round(Number(b.target) * 100);
  if (!Number.isFinite(target) || target <= 0) throw bad('Enter the target price');
  const routeId = isUuid(b.route_id) ? b.route_id : null;
  const fils = (v: unknown) => Math.round(Number(v ?? 0) * 100);
  const mine = lines.filter((l) => !l.optional && (!routeId || l.route_id === routeId));
  const amt = (l: any) => Math.round(Number(l.quantity) * fils(l.sell_rate));
  // 5 Dec: measured against what the customer SAW for this option (rounded, per currency, all in the quotation's currency) —
  // not the unrounded lines — so the new total they get is their target. The cut goes into a line in the quotation's currency.
  const { customerView } = await import('../lib/quoteView');
  const shown = fils(customerView(mine, x.currency).totals(undefined).total);
  if (shown === target) throw bad('This option is already at the customer\'s target');
  // 6 Dec: either way — down to the target, or UP to it when a better vendor rate took the selling below what the customer asked
  if (shown < target && !b.raise) throw bad('The target is not below the current selling');
  const own = mine.filter((l) => !l.sell_currency || l.sell_currency === x.currency);
  const others = shown - fils(customerView(own, x.currency).totals(undefined).total);      // the other currencies, in ours
  const gap = own.reduce((t, l) => t + amt(l), 0) - (target - others);                     // > 0 cut, < 0 raise
  if (gap === 0) throw bad('This option is already at the customer\'s target');
  const g = Math.abs(gap);
  // the whole change goes into the biggest line it fits into exactly (so the lines still add up to the target)
  const l = own.filter((l) => { const n = Number(l.quantity); return Number.isInteger(n) && n > 0 && g % n === 0 && (gap < 0 || amt(l) > gap); }).sort((a, z) => amt(z) - amt(a))[0];
  if (!l) throw new ApiError(409, 'NO_LINE', 'No single line can take this change — change the selling rates by hand');
  const rate = ((fils(l.sell_rate) - gap / Number(l.quantity)) / 100).toFixed(2);
  await c.query('update quotation_lines set sell_rate = $2, margin_type = null, margin_value = null where id = $1', [l.id, rate]);   // a fixed price now
  return { line: l.description, from: l.sell_rate, to: rate, cut: gap / 100 };
}
