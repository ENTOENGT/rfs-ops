'use client';
import { useMe } from './Shell';
import { useState } from 'react';
import { nativeLine, customerView } from '@/lib/quoteView';
import { CURRENCIES, fxRate, fxFor } from '@/lib/currency';
import { routeLabel } from '@/lib/routingRules';
import { api, fmtMoney } from './api';
import { SERVICE_TYPES, DIRECTIONS, CHARGE_UNITS } from '@/lib/jobfileRules';
import { LocalChargesBox } from './LocalCharges';

const Err = ({ m }: { m?: string }) => (m ? <small className="ferr">{m}</small> : null);
export const emptyLine = () => ({ description: '', charge_unit: 'shipment', quantity: '1', cost_rate: '', sell_rate: '', margin_type: '', margin_value: '' });

/** Same rule as the server: % → selling = cost ÷ (1 − %), so the margin is that % of the selling price; amount → cost + amount. */
export function sellFromMargin(cost: string, type: string, value: string): string {
  const c = Math.round(Number(cost || 0) * 100);
  const v = Number(value || 0);
  if (type === 'amount') return ((c + Math.round(v * 100)) / 100).toFixed(2);
  if (type === 'percent' && v < 100) return (Math.round(c / (1 - v / 100)) / 100).toFixed(2);
  return '';
}

const r2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
/** 4 Dec (point 9): a line the customer sees in another currency — the selling in the quotation's currency follows amount × rate. */
export function showIn(l: any, sc: string, cur: string, fx: Record<string, any>) {
  if (!sc || sc === cur) return { ...l, sell_currency: null, sell_original: null, sell_fx: null };
  const rate = String(l.sell_currency === sc && Number(l.sell_fx) > 0 ? l.sell_fx : fxRate(sc, cur, fx) ?? '');
  const orig = l.sell_currency === sc && l.sell_original ? String(l.sell_original) : Number(rate) > 0 && l.sell_rate ? r2(Number(l.sell_rate) / Number(rate)) : '';
  return withSell({ ...l, sell_currency: sc, sell_fx: rate, sell_original: orig });
}
/** Keep the two figures in step: with a margin the amount shown follows the selling; typed by hand the selling follows the amount. */
function withSell(n: any) {
  if (!n.sell_currency || !(Number(n.sell_fx) > 0)) return n;
  if (n.margin_type) return { ...n, sell_original: n.sell_rate ? r2(Number(n.sell_rate) / Number(n.sell_fx)) : '' };
  return { ...n, sell_rate: n.sell_original !== '' && n.sell_original != null ? r2(Number(n.sell_original) * Number(n.sell_fx)) : '' };
}
export { nativeLine } from '@/lib/quoteView';
/** Local charges are always shown to the customer in AED (point 9). */
export function localInAed(l: any, cur: string, fxB: Record<string, any>, fxS: Record<string, any> = fxB) {
  if (l.section !== 'local' || (l.cost_currency === 'AED' && (cur === 'AED' || l.sell_currency === 'AED'))) return l;   // already AED
  const rate = cur === 'AED' ? 1 : Number(fxRate('AED', cur, fxB) ?? 0), srate = cur === 'AED' ? 1 : Number(fxRate('AED', cur, fxS) ?? 0);
  if (!(rate > 0) || !(srate > 0)) return l;
  // 6 Dec: moved into "Local charges": the same value, now kept in AED (cost at the buying rate, selling at the selling rate)
  const n = nativeLine(l, 'AED', r2(Number(l.cost_rate || 0) / rate), r2(Number(l.sell_rate || 0) / srate), cur, String(Math.round(rate * 1e6) / 1e6), String(Math.round(srate * 1e6) / 1e6));
  return l.margin_type ? withSell({ ...n, sell_rate: sellFromMargin(n.cost_rate, l.margin_type, l.margin_value) }) : n;
}
/** The quotation unit for a vendor's basis ("per 40HC" → per container…). */
export function unitOf(basis: unknown): string {
  const b = String(basis ?? '').toLowerCase();
  if (/cont|cntr|\b(20|40|45)\s*('|ft|hc|gp|dv|rf)?\b|teu|feu/.test(b)) return 'container';
  if (/cbm|m3|w\/m/.test(b)) return 'cbm';
  if (/\bkg|kilo/.test(b)) return 'kg';
  if (/pallet|plt/.test(b)) return 'pallet';
  if (/carton|ctn/.test(b)) return 'carton';
  if (/\bb\/?l\b|\bawb\b|\bhbl\b|\bmbl\b/.test(b)) return 'bl';          // migration 044
  if (/\bdoc/.test(b)) return 'document';
  if (/truck|trip/.test(b)) return 'trip';
  if (/day/.test(b)) return 'day';
  return 'shipment';
}

/** Same sums as the server (to the fils), so what you see while typing is what gets saved. */
function totals(lines: any[]) {
  const f = (v: string) => Math.round(Number(v || 0) * 100);
  let cost = 0, sell = 0;
  for (const l of lines) { if (l.optional) continue; const qn = Number(l.quantity || 0); cost += Math.round(qn * f(l.cost_rate)); sell += Math.round(qn * f(l.sell_rate)); }   // migration 044: "if applicable" not in the total
  return { cost: (cost / 100).toFixed(2), sell: (sell / 100).toFixed(2), margin: ((sell - cost) / 100).toFixed(2), pct: sell > 0 ? (((sell - cost) / sell) * 100).toFixed(2) : null };
}

/** What the customer sees per currency (each line in its own currency; "if applicable" not counted). */
function perCurrency(lines: any[], cur: string): [string, string][] {
  const m = new Map<string, number>();
  for (const l of lines) { if (l.optional) continue; const c = l.sell_currency || cur; const r = l.sell_currency ? l.sell_original : l.sell_rate;
    m.set(c, (m.get(c) ?? 0) + Math.round(Number(l.quantity || 0) * Math.round(Number(r || 0) * 100))); }
  return [...m].map(([c, v]) => [c, (v / 100).toFixed(2)]);
}

/**
 * Quotation header + charge lines. Cost columns only for people who see cost, selling only for people who
 * see selling — the server enforces the same and keeps hidden values when lines are saved.
 */
/** The message when a rate is not the lowest valid price for the same request, or null. */
export function cheaperThan(rates: any[], r: any): string | null {
  if (!r?.rate_group || r.lowest) return null;
  const best = rates.find((x) => x.rate_group === r.rate_group && x.lowest);
  if (!best || Number(best.quoted_cost) >= Number(r.quoted_cost)) return null;
  return `${best.vendor_name} quoted less for the same request: ${fmtMoney(best.quoted_cost, best.currency)} (${best.request_no}) against ${r.vendor_name} ${fmtMoney(r.quoted_cost, r.currency)}.`;
}

export function QuoteFields({ f, setF, fe = {}, minMargin, vendorRates = [], jobNo, routes = [], targets = [] }: { f: any; setF: (v: any) => void; fe?: Record<string, string>; minMargin?: number;
  vendorRates?: any[]; jobNo?: string; routes?: any[]; targets?: any[] }) {
  // Part G2: with several route options every charge says which option it belongs to (a vendor rate brings its own)
  const multi = routes.length > 1;
  const { me, lk, can } = useMe();
  const { buyingView, sellingView, profitView } = me.financial_access;
  // 7 Dec (point 17): a local charge changed or added here stays on this quotation; "Save to a card" adds it to a rate card on purpose
  const canCard = can('local_charges.manage') || can('local_charges.edit');
  const [cardFor, setCardFor] = useState<number | null>(null);
  const [cards, setCards] = useState<any[] | null>(null);
  const [cardPick, setCardPick] = useState('');
  const [cardMsg, setCardMsg] = useState('');
  const openCard = (i: number) => { setCardFor(i); setCardMsg(''); if (!cards) api('/api/local-charges').then((r) => setCards((r.cards ?? r.rows ?? r).filter?.((c: any) => c.is_active !== false) ?? [])).catch((e) => setCardMsg(e.message)); };
  const saveToCard = async (l: any) => {
    if (!cardPick) return;
    const unit = ['container', 'bl', 'document', 'kg'].includes(l.charge_unit) ? l.charge_unit : 'shipment';
    try { await api(`/api/local-charges/${cardPick}`, { body: { description: l.description, unit, amount: l.cost_currency === 'AED' ? l.cost_original : l.cost_rate, note: l.note } });
      setCardMsg(`Saved on the card "${cards?.find((c) => c.id === cardPick)?.name ?? ''}" — next quotations get it from there.`); setCardFor(null); }
    catch (e: any) { setCardMsg(e.message); }
  };
  const newLocal = () => { const r = cur === 'AED' ? null : fxRate('AED', cur, fxB), sr = cur === 'AED' ? null : fxRate('AED', cur, fxS);
    return cur === 'AED' ? { ...emptyLine(), section: 'local' } : nativeLine({ ...emptyLine(), section: 'local' }, 'AED', '0', '0', cur, String(r ?? ''), String(sr ?? r ?? '')); };
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const lines: any[] = f.lines ?? [];
  const canMargin = buyingView && sellingView;
  // when a line uses a margin, its selling rate follows the cost and margin as you type
  const setLine = (i: number, k: string, v: any) => setF({ ...f, lines: lines.map((l, j) => {
    if (j !== i) return l;
    const n = { ...l, [k]: v };
    if (k === 'cost_rate') { n.cost_original = null; n.cost_currency = null; n.cost_fx = null; }      // typed by hand: the person's own figure
    // 6 Dec: a cost in its own currency (AED local charge, vendor's USD): typed in that currency; the quotation figure follows
    if (k === 'cost_original') n.cost_rate = v === '' ? '' : r2(Number(v) * Number(n.cost_fx || 1));
    if (n.margin_type && ['cost_rate', 'cost_original', 'margin_type', 'margin_value'].includes(k)) n.sell_rate = sellFromMargin(n.cost_rate, n.margin_type, n.margin_value);
    if (k === 'sell_currency') return showIn(n, v, cur, fxS);
    if (k === 'sell_rate' && n.sell_currency) return { ...n, sell_original: Number(n.sell_fx) > 0 && v ? r2(Number(v) / Number(n.sell_fx)) : '' };
    return withSell(n);
  }) });
  const t = totals(lines);
  const cur = f.currency || lk.currency || 'AED';
  // 6 Dec: Settings' buying and selling rates for this quotation's direction (import / export)
  const fxB = fxFor(lk.fx ?? {}, f.direction, 'buy'), fxS = fxFor(lk.fx ?? {}, f.direction, 'sell');
  const rates = vendorRates.filter((r) => r.quoted_cost !== null && r.quoted_cost !== undefined && r.status !== 'cancelled');
  // migration 039: "Use" a vendor rate → choose split-ups or all-in, and check the exchange rate, before the lines are added
  const [pick, setPick] = useState<any>(null);
  const [pickErr, setPickErr] = useState('');
  const useRate = (r: any) => {
    const w = cheaperThan(rates, r);
    if (w && !confirm(`${w}\n\nUse ${r.vendor_name}'s rate anyway?`)) return;
    const fx = !r.currency || r.currency === cur ? '1' : String(fxRate(r.currency, cur, fxB) ?? '');      // what we pay: the buying rate
    setPickErr(''); setPick({ r, mode: (r.charges ?? []).length > 1 ? 'split' : 'all_in', fx });
  };
  const addPicked = () => {
    const { r, mode } = pick;
    const fx = Number(pick.fx);
    if (!(fx > 0)) return setPickErr(`Enter how many ${cur} for 1 ${r.currency}`);
    const fxs = String(Math.round(fx * 1e6) / 1e6);
    const base = { ...emptyLine(), margin_type: sellingView ? 'percent' : '', margin_value: '', sell_rate: '', vendor_request_id: r.id, route_id: r.route_id ?? '',
      cost_currency: r.currency || cur, cost_fx: fxs, rate_mode: mode };
    const out = mode === 'split' && (r.charges ?? []).length
      ? r.charges.map((c: any) => { const orig = r2(Number(c.amount) * (c.currency === r.currency ? 1 : Number(c.exchange_rate || 1)));
        const n = { ...base, description: c.description, charge_unit: unitOf(c.basis), quantity: String(c.quantity || 1), cost_original: orig, cost_rate: r2(Number(orig) * fx),
          section: c.section === 'origin' ? 'origin' : 'freight' };
        // 4 Dec: origin charges are shown to the customer in the agent's own currency (EUR, USD…), like the agent's quotation
        return n.section === 'origin' && r.currency && r.currency !== cur ? { ...n, sell_currency: r.currency, sell_fx: fxs } : n; })
      : [{ ...base, description: r.service === 'rate' ? 'Freight and charges (all-in)' : `${r.service} (all-in)`, cost_original: r2(Number(r.quoted_cost)), cost_rate: r2(Number(r.quoted_cost) * fx) }];
    const blank = lines.length === 1 && !lines[0].description && !lines[0].cost_rate && !lines[0].sell_rate;
    // 27 Nov: the quotation is valid no longer than the vendor's rate (the earliest of the rates used)
    const vu = r.rate_valid_until ? String(r.rate_valid_until).slice(0, 10) : '';
    const validUntil = vu && (!f.valid_until || vu < f.valid_until) ? vu : f.valid_until;
    setF({ ...f, valid_until: validUntil, lines: blank ? out : [...lines, ...out] }); setPick(null);
  };
  // changing the quotation currency: offer to convert the amounts (vendor costs from their own amount and currency)
  const [conv, setConv] = useState<any>(null);
  const changeCurrency = (to: string, where: 'top' | 'charges' = 'top') => {
    const from = cur;
    if (to === from || !lines.some((l) => l.cost_rate || l.sell_rate)) return setF({ ...f, currency: to });
    // every currency a line keeps its own figures in (vendor costs; local charges in AED; what the customer sees)
    const vend = [...new Set(lines.flatMap((l) => [l.cost_currency && l.cost_original ? String(l.cost_currency) : '', l.sell_currency ? String(l.sell_currency) : '']).filter((c) => c && c !== from))];
    // 6 Dec: costs at the buying rate, what the customer pays at the selling rate
    setConv({ where, from, to, manual: String(fxRate(from, to, fxS) ?? ''), manualBuy: String(fxRate(from, to, fxB) ?? ''),
      vendor: Object.fromEntries(vend.map((c) => [c, c === to ? '1' : String(fxRate(c, to, fxB) ?? '')])), sell: Object.fromEntries(vend.map((c) => [c, c === to ? '1' : String(fxRate(c, to, fxS) ?? '')])) });
  };
  /**
   * 6 Dec: a line whose own currency is known (a vendor's USD/EUR, local charges in AED) keeps its own figures — they are
   * never re-read as the new currency; only its figures in the quotation's currency are worked out again at the new rate.
   * "Keep the amounts" touches only lines with no currency of their own (typed by hand).
   */
  const applyConv = (convert: boolean) => {
    const m = Number(conv.manual), mb = Number(conv.manualBuy);           // selling / buying: new currency for 1 old
    if (!(m > 0) || !(mb > 0)) return;
    if ([...Object.values(conv.vendor), ...Object.values(conv.sell)].some((v: any) => !(Number(v) > 0))) return;
    // 6 Dec: costs move at the BUYING rate, what the customer pays at the SELLING rate
    const buyTo = (c: string) => (c === conv.to ? 1 : c === conv.from ? mb : Number(conv.vendor[c]));
    const sellTo = (c: string) => (c === conv.to ? 1 : c === conv.from ? m : Number(conv.sell[c]));
    setF({ ...f, currency: conv.to, lines: lines.map((l) => {
      const n = { ...l };
      if (l.cost_currency && l.cost_original) { const r = buyTo(l.cost_currency); n.cost_fx = String(r); n.cost_rate = r2(Number(l.cost_original) * r); }
      else if (convert && l.cost_rate) n.cost_rate = r2(Number(l.cost_rate) * mb);
      // the selling's own currency: what the customer sees, or — for an AED line on an AED quotation — its cost currency
      const sc = l.sell_currency || (l.cost_currency && l.cost_original && l.cost_currency === conv.from ? conv.from : '');
      const sOrig = l.sell_currency ? l.sell_original : l.sell_rate;
      if (l.margin_type === 'amount' && l.margin_value && (convert || sc)) n.margin_value = r2(Number(l.margin_value) * m);
      if (l.margin_type && String(n.margin_value ?? '') !== '') n.sell_rate = sellFromMargin(n.cost_rate, n.margin_type, n.margin_value);
      else if (sc && sOrig !== '' && sOrig != null) n.sell_rate = r2(Number(sOrig) * sellTo(sc));
      else if (convert && l.sell_rate) n.sell_rate = r2(Number(l.sell_rate) * m);
      if (!sc || sc === conv.to) return { ...n, sell_currency: null, sell_original: null, sell_fx: null };
      return withSell({ ...n, sell_currency: sc, sell_fx: String(sellTo(sc)), sell_original: l.margin_type ? '' : sOrig });
    }) });
    setConv(null);
  };
  const convBox = conv ? <div className="span3 conv-box">
        <b className="small">Change the quotation from {conv.from} to {conv.to}: convert the amounts?</b>
        <div className="grid g4" style={{ marginTop: 6 }}>
          {Object.keys(conv.vendor).filter((c) => c !== conv.to).flatMap((c) => [
            <label key={c + 'b'} className="f"><span>{c} costs (buying): {conv.to} for 1 {c}</span>
              <input value={conv.vendor[c]} onChange={(e) => setConv({ ...conv, vendor: { ...conv.vendor, [c]: e.target.value } })} inputMode="decimal" /></label>,
            <label key={c + 's'} className="f"><span>{c} selling: {conv.to} for 1 {c}</span>
              <input value={conv.sell[c]} onChange={(e) => setConv({ ...conv, sell: { ...conv.sell, [c]: e.target.value } })} inputMode="decimal" /></label>])}
          <label className="f"><span>Other costs (buying): {conv.to} for 1 {conv.from}</span><input value={conv.manualBuy} onChange={(e) => setConv({ ...conv, manualBuy: e.target.value })} inputMode="decimal" /></label>
          <label className="f"><span>Other selling: {conv.to} for 1 {conv.from}</span><input value={conv.manual} onChange={(e) => setConv({ ...conv, manual: e.target.value })} inputMode="decimal" /></label>
        </div>
        <p className="muted small" style={{ margin: '4px 0' }}>Charges with their own currency (vendor costs, local charges in AED) always keep their own amounts — only the {conv.to} figure is worked out again. "Keep the amounts" is only for charges typed without a currency. Margins % stay. Rates come from Settings — change them here if needed.</p>
        <div style={{ display: 'flex', gap: 6 }}><button type="button" className="btn small primary" onClick={() => applyConv(true)}>Convert</button>
          <button type="button" className="btn small" onClick={() => applyConv(false)}>Keep the amounts</button>
          <button type="button" className="btn small" onClick={() => setConv(null)}>Cancel</button></div></div> : null;
  return <>
    <div className="panel"><h2>Enquiry</h2><div className="grid g3">
      <label className={`f span2${fe.customer_id ? ' bad' : ''}`}><span>Customer <em>*</em></span>
        <select value={f.customer_id ?? ''} onChange={set('customer_id')} disabled={!!f.job_file_id} title={f.job_file_id ? "The Job File's customer" : ''}><option value="">Choose customer</option>
          {lk.customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><Err m={fe.customer_id} /></label>
      {jobNo && <label className="f"><span>Shipment</span><input value={jobNo} readOnly /></label>}
      <label className="f"><span>Enquiry / customer ref.</span><input value={f.enquiry_reference ?? ''} onChange={set('enquiry_reference')} /></label>
      <label className={`f${fe.service_type ? ' bad' : ''}`}><span>Service <em>*</em></span>
        <select value={f.service_type ?? ''} onChange={set('service_type')}><option value="">Choose</option>
          {SERVICE_TYPES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select><Err m={fe.service_type} /></label>
      <label className="f"><span>Direction</span><select value={f.direction ?? 'import'} onChange={set('direction')}>
        {DIRECTIONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
      <label className="f"><span>Currency</span><select value={cur} onChange={(e) => changeCurrency(e.target.value)}>
        {CURRENCIES.map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select></label>
      {conv?.where === 'top' && convBox}
      <label className="f"><span>Rates valid until</span><input type="date" value={f.valid_until ?? ''} onChange={set('valid_until')} /></label>
      <label className="f"><span>From</span><input value={f.origin ?? ''} onChange={set('origin')} /></label>
      <label className="f"><span>To</span><input value={f.destination ?? ''} onChange={set('destination')} /></label>
      <label className="f"><span>Packages</span><input type="number" min={0} value={f.packages ?? ''} onChange={set('packages')} /></label>
      <label className="f"><span>Gross weight (kg)</span><input type="number" min={0} value={f.gross_weight_kg ?? ''} onChange={set('gross_weight_kg')} /></label>
      <label className="f"><span>Volume (CBM)</span><input type="number" min={0} step="0.001" value={f.volume_cbm ?? ''} onChange={set('volume_cbm')} /></label>
      <label className="f"><span>Chargeable weight (kg)</span><input type="number" min={0} value={f.chargeable_weight_kg ?? ''} onChange={set('chargeable_weight_kg')} /></label>
      <label className="f span2"><span>Cargo</span><input value={f.cargo_description ?? ''} onChange={set('cargo_description')} /></label>
    </div></div>
    {buyingView && rates.length > 0 && <div className="panel"><h2>Rates received for {jobNo}</h2>
      <p className="muted small" style={{ marginTop: 0 }}>Press "Use" to add a vendor's rate as a cost line, then put your margin on it.</p>
      <div className="table-wrap"><table className="t"><thead><tr><th>Request</th><th>Vendor</th><th className="num">Rate</th><th>Valid until</th><th /></tr></thead>
        <tbody>{rates.map((r) => { const used = lines.some((l) => l.vendor_request_id === r.id); return <tr key={r.id} className={r.lowest ? 'is-lowest' : ''}>
          <td>{r.request_no}<div className="muted small">{String(r.description ?? '').slice(0, 50)}</div></td>
          <td>{r.vendor_name}{r.lowest && <span className="lowest">Lowest</span>}{r.ai_recommended && <span className="rec-tag rec-best" style={{ marginLeft: 6 }}>AI recommends</span>}{multi && r.route_id && <div className="muted small">{routeLabel(routes.find((x: any) => x.id === r.route_id))}</div>}</td><td className="num">{fmtMoney(r.quoted_cost, r.currency)}</td><td>{r.rate_valid_until ?? '—'}</td>
          <td style={{ textAlign: 'right' }}>{used ? <span className="muted small">Used</span> : <button className="btn small" type="button" onClick={() => useRate(r)}>Use</button>}</td></tr>; })}</tbody></table></div>
      {pick && <div className="conv-box" style={{ marginTop: 10 }}>
        <b className="small">Use {pick.r.vendor_name}'s rate ({fmtMoney(pick.r.quoted_cost, pick.r.currency)}, {pick.r.request_no})</b>
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', margin: '6px 0' }}>
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} disabled={!(pick.r.charges ?? []).length}
            checked={pick.mode === 'split'} onChange={() => setPick({ ...pick, mode: 'split' })} /> Split-ups — each of the vendor's {(pick.r.charges ?? []).length || ''} charges as its own line (margin on each)</label>
          <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }}
            checked={pick.mode === 'all_in'} onChange={() => setPick({ ...pick, mode: 'all_in' })} /> All-in — one line for the customer</label>
        </div>
        {!(pick.r.charges ?? []).length && <p className="muted small" style={{ margin: '0 0 6px' }}>This rate has no charge lines — only all-in.</p>}
        {pick.r.currency && pick.r.currency !== cur && <label className="f" style={{ maxWidth: 320 }}><span>Exchange rate: {cur} for 1 {pick.r.currency}</span>
          <input value={pick.fx} onChange={(e) => setPick({ ...pick, fx: e.target.value })} inputMode="decimal" /></label>}
        <p className="muted small" style={{ margin: '4px 0' }}>The vendor's breakdown stays on {pick.r.request_no} either way (for cost and profit checks).</p>
        {pickErr && <div className="msg err small">{pickErr}</div>}
        <div style={{ display: 'flex', gap: 6 }}><button type="button" className="btn small primary" onClick={addPicked}>Add to the quotation</button>
          <button type="button" className="btn small" onClick={() => setPick(null)}>Cancel</button></div>
      </div>}
    </div>}
    <div className="panel"><div className="charges-head"><h2>Charges ({cur}, excluding VAT)</h2>
      <label className="small">Quote in <select value={cur} onChange={(e) => changeCurrency(e.target.value, 'charges')} aria-label="Quotation currency">
        {CURRENCIES.map(([c]) => <option key={c} value={c}>{c}</option>)}</select></label></div>
      {conv?.where === 'charges' && <div style={{ marginBottom: 10 }}>{convBox}</div>}
      {/* 6 Dec: local charges saved before this fix have no currency of their own, so they were counted as the quotation's
          currency (AED 1,100 read as USD 1,100). One click puts them back in AED: the typed figures are taken as AED. */}
      {buyingView && sellingView && cur !== 'AED' && (() => { const bad = lines.filter((l) => l.section === 'local' && !(l.cost_currency && l.cost_original));
        const rate = String(Math.round(Number(fxRate('AED', cur, fxB) ?? 0) * 1e6) / 1e6), srate = String(Math.round(Number(fxRate('AED', cur, fxS) ?? 0) * 1e6) / 1e6);
        return bad.length > 0 && <div className="msg warn small" style={{ marginBottom: 10 }}>
          {bad.length} local charge{bad.length === 1 ? '' : 's'} have no currency of their own, so their figures count as {cur}
          (e.g. "{bad[0].description}": cost {cur} {bad[0].cost_rate || '0'}). If these figures are AED, fix them:
          <button type="button" className="btn small" style={{ marginLeft: 8 }} disabled={!(Number(rate) > 0)} onClick={() => setF({ ...f, lines: lines.map((l) => {
            if (!bad.includes(l)) return l;
            const n = nativeLine(l, 'AED', r2(Number(l.cost_rate || 0)), r2(Number(l.sell_rate || 0)), cur, rate, srate);
            return l.margin_type ? withSell({ ...n, sell_rate: sellFromMargin(n.cost_rate, l.margin_type, l.margin_value) }) : n; }) })}>They are AED amounts</button></div>; })()}
      {cur !== 'AED' && <p className="muted small" style={{ margin: '-4px 0 8px' }}>Quoted in {cur}. Reports show it in AED with today's rate (kept with the quotation) and in {cur}.</p>}
      {/* 5 Dec: each charge is a card — description and option on top, the figures in a grid that wraps to the screen width (same
          places on every card, so they line up), then its block, customer currency, "if applicable" and note */}
      <div className="ql-list">{lines.map((l, i) => <div key={i} className={`ql-card${l.optional ? ' ql-optional' : ''}`}>
        <div className="ql-top">
          <label className="ql-f ql-desc"><span>Charge {i + 1}</span><input value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} placeholder="e.g. Ocean freight, THC, DO fee" /></label>
          {multi && <label className="ql-f ql-route"><span>Route option</span><select title={routeLabel(routes.find((r: any) => r.id === l.route_id))} value={l.route_id ?? ''}
            disabled={!!l.vendor_request_id && !!rates.find((x) => x.id === l.vendor_request_id)?.route_id} onChange={(e) => setLine(i, 'route_id', e.target.value)} aria-label="Option">
            <option value="">Option?</option>{routes.map((r: any) => <option key={r.id} value={r.id}>{routeLabel(r)}</option>)}</select></label>}
          <button className="btn small ql-x" type="button" disabled={lines.length === 1} onClick={() => setF({ ...f, lines: lines.filter((_, j) => j !== i) })} aria-label={`Remove charge ${i + 1}`}>✕</button>
        </div>
        {l.vendor_request_id && (() => { const r = rates.find((x) => x.id === l.vendor_request_id); const w = r && cheaperThan(rates, r);
          return r ? <div className="small ql-vendor"><span className="muted">Vendor rate {r.request_no} · {r.vendor_name}
            {l.rate_mode && ` · ${l.rate_mode === 'split' ? 'split-up' : 'all-in'}`}
            {l.cost_currency && l.cost_original && l.cost_currency !== cur && ` · ${l.cost_currency} ${Number(l.cost_original).toLocaleString()} × ${Number(l.cost_fx)}`}</span>
            {w && <div className="flag" style={{ display: 'block', marginTop: 3, whiteSpace: 'normal' }}>{w}</div>}</div> : null; })()}
        <div className="ql-grid">
          <label className="ql-f"><span>Charged</span><select aria-label="Charged" value={l.charge_unit} onChange={(e) => setLine(i, 'charge_unit', e.target.value)}>
            {CHARGE_UNITS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
          <label className="ql-f"><span>Qty</span><input className="num" value={l.quantity} onChange={(e) => setLine(i, 'quantity', e.target.value)} inputMode="decimal" /></label>
          {/* 6 Dec: each figure in the charge's own currency (local charges AED, freight USD…); the quotation figure under it */}
          {buyingView && (() => { const cc = l.cost_currency && l.cost_original != null && l.cost_original !== '' ? l.cost_currency : null;
            return <label className="ql-f"><span>Cost rate ({cc ?? cur})</span>
              <input className="num" value={(cc ? l.cost_original : l.cost_rate) ?? ''} onChange={(e) => setLine(i, cc ? 'cost_original' : 'cost_rate', e.target.value)} inputMode="decimal" />
              {cc && cc !== cur && <small className="muted ql-eq">= {cur} {l.cost_rate || '0.00'}</small>}</label>; })()}
          {canMargin && <div className="ql-f ql-margin"><span>Margin</span><div className="ql-pair">
            <select value={l.margin_type ?? ''} onChange={(e) => setLine(i, 'margin_type', e.target.value)} aria-label="Margin type">
              <option value="">Type rate</option><option value="percent">Margin %</option><option value="amount">Margin {cur}</option></select>
            {l.margin_type && <input className="num" value={l.margin_value ?? ''} onChange={(e) => setLine(i, 'margin_value', e.target.value)} inputMode="decimal"
              placeholder={l.margin_type === 'percent' ? '%' : cur} aria-label="Margin" />}</div></div>}
          {sellingView && (() => { const sc = l.sell_currency || null;
            return <label className="ql-f"><span>Selling rate ({sc ?? cur})</span><input className="num" style={{ background: l.margin_type ? 'var(--line-soft)' : undefined }}
              value={(sc ? l.sell_original : l.sell_rate) ?? ''} readOnly={!!l.margin_type} title={l.margin_type ? 'Worked out from cost + margin' : ''}
              onChange={(e) => setLine(i, sc ? 'sell_original' : 'sell_rate', e.target.value)} inputMode="decimal" />
              {sc && <small className="muted ql-eq">= {cur} {l.sell_rate || '0.00'}</small>}</label>; })()}
          {sellingView && (() => { const sc = l.sell_currency || cur, r = l.sell_currency ? l.sell_original : l.sell_rate;
            return <div className="ql-f ql-amt"><span>Amount ({sc})</span><b>{fmtMoney((Math.round(Number(l.quantity || 0) * Math.round(Number(r || 0) * 100)) / 100).toFixed(2), '')}</b>
              {l.optional && <small className="muted">not in total</small>}</div>; })()}
        </div>
        <div className="ql-opts">
          {/* 4 Dec: which block the customer sees it in — origin charges (agent's currency), freight, local charges (AED) */}
          <label>Block <select value={l.section ?? 'freight'} aria-label="Block on the quotation"
            onChange={(e) => setF({ ...f, lines: lines.map((x, j) => (j !== i ? x : e.target.value === 'local' ? localInAed({ ...x, section: 'local' }, cur, fxB, fxS) : { ...x, section: e.target.value })) })}>
            <option value="origin">Origin charges</option><option value="freight">Freight</option><option value="local">Local charges</option></select></label>
          {/* 4 Dec (point 9): the currency the customer sees this charge in (local charges: AED) */}
          {sellingView && <label>Customer sees <select value={l.sell_currency || cur} onChange={(e) => setLine(i, 'sell_currency', e.target.value)} aria-label="Currency the customer sees">
            {CURRENCIES.map(([c]) => <option key={c} value={c}>{c}</option>)}</select></label>}
          {sellingView && l.sell_currency && <span className="ql-pair">
            <span className="muted">rate</span><input className="ql-num" style={{ width: 84 }} value={l.sell_fx ?? ''} title={`${cur} for 1 ${l.sell_currency}`}
              onChange={(e) => setLine(i, 'sell_fx', e.target.value)} inputMode="decimal" aria-label={`${cur} for 1 ${l.sell_currency}`} /><span className="muted">{cur} / {l.sell_currency}</span></span>}
          <label><input type="checkbox" checked={!!l.optional} onChange={(e) => setLine(i, 'optional', e.target.checked)} />If applicable (not in total)</label>
          <input className="ql-note" value={l.note ?? ''} placeholder="Note the customer sees, e.g. as per receipt" onChange={(e) => setLine(i, 'note', e.target.value)} aria-label="Note for the customer" />
          {canCard && l.section === 'local' && l.description && (cardFor === i
            ? <span className="ql-pair"><select value={cardPick} onChange={(e) => setCardPick(e.target.value)} aria-label="Rate card"><option value="">Which card?</option>
                {(cards ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                <button type="button" className="btn small" disabled={!cardPick} onClick={() => saveToCard(l)}>Save to card</button>
                <button type="button" className="linkish" onClick={() => setCardFor(null)}>Cancel</button></span>
            : <button type="button" className="linkish" title="Only this quotation has it now; save it to a local charges card for the next ones" onClick={() => openCard(i)}>Save to a card…</button>)}
          {buyingView && l.internal_note && <details className="muted"><summary>Staff note</summary><div style={{ whiteSpace: 'pre-wrap' }}>{l.internal_note}</div></details>}
        </div>
      </div>)}</div>
      {(() => { const seen = new Map<string, Set<string>>(); for (const l of lines) if (l.vendor_request_id) seen.set(l.route_id ?? '', new Set([...(seen.get(l.route_id ?? '') ?? []), l.vendor_request_id]));
        return [...seen.values()].some((v) => v.size > 1) && <div className="msg small" style={{ marginTop: 8 }}>One option holds one vendor's freight quote. On save, a second vendor's freight rate here becomes its own option (with the same local charges), so rates from different vendors are never mixed. A transporter's or customs broker's rate can stay beside it.</div>; })()}
      <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}><button className="btn small" type="button" onClick={() => setF({ ...f, lines: [...lines, emptyLine()] })}>+ Add charge</button>
        {buyingView && <button className="btn small" type="button" title="A local charge in AED, for this quotation only" onClick={() => setF({ ...f, lines: [...lines, newLocal()] })}>+ Add local charge (AED)</button>}</div>
      {cardMsg && <div className="msg small" style={{ marginTop: 6 }}>{cardMsg}</div>}
      {buyingView && <div style={{ marginTop: 8 }}><LocalChargesBox f={f} setF={setF} routes={routes} cur={cur} /></div>}
      {canMargin && <p className="muted small" style={{ margin: '8px 0 0' }}>Margin %: the margin is that share of the selling price (cost 1,000 at 20% → selling 1,250). Margin {cur}: added to the cost per unit. The customer copy never shows cost or margin.</p>}
      {/* 6 Dec: the customer gave a target — while editing (e.g. after a better vendor rate), say when an option drops below it */}
      {sellingView && targets.filter((g: any) => g.target !== null).map((g: any) => {
        const mine = lines.filter((l) => !l.optional && (!g.route_id || l.route_id === g.route_id));
        const now = mine.length ? Number(customerView(mine, cur).totals(undefined).total) : 0;
        return now > 0 && now < g.target - 0.005 && <div key={g.route_id ?? 'all'} className="msg warn small" style={{ marginTop: 10 }}>
          {g.option_no ? `Option ${g.option_no}: ` : ''}the customer asked for <b>{g.target_text}</b> — this is now {fmtMoney(now.toFixed(2), cur)}, {fmtMoney((g.target - now).toFixed(2), cur)} below what they asked.
          Quote their target, not lower (the better rate is our margin). After saving, "Raise to the customer's target" sets it.</div>; })}
      <dl className="kv" style={{ marginTop: 12 }}>
        {buyingView && <><dt>Total cost</dt><dd>{fmtMoney(t.cost, cur)}</dd></>}
        {sellingView && <><dt>Total to customer</dt><dd><b>{fmtMoney(t.sell, cur)}</b>
          {(() => { const by = perCurrency(lines, cur); return (by.length > 1 || (by[0] && by[0][0] !== cur)) && <div className="small muted">The customer sees {by.map(([c, v]) => fmtMoney(v, c)).join(' + ')}
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 3 }}><input type="checkbox" style={{ width: 'auto' }} checked={f.show_consolidated !== false}
              onChange={(e) => setF({ ...f, show_consolidated: e.target.checked })} />Also show one total in {cur} (at the exchange rates used)</label></div>; })()}</dd></>}
        {profitView && <><dt>Margin</dt><dd>{fmtMoney(t.margin, cur)}{t.pct !== null && ` (${t.pct}%)`}
          {Number(t.margin) < 0 ? <span className="loss-tag">LOSS — selling below cost</span>
            : minMargin !== undefined && t.pct !== null && Number(t.pct) < minMargin && <span className="flag" style={{ marginLeft: 8 }}>Below {minMargin}% — needs approval</span>}</dd></>}
      </dl>
    </div>
    <div className="panel"><h2>Terms</h2>
      {f.terms_template_name && <p className="muted small" style={{ marginTop: 0 }}>Filled from the template "{f.terms_template_name}". You can change the texts for this quotation only; the template stays as it is.</p>}
      <div className="grid g3">
      <label className="f"><span>Scope of service</span><textarea rows={4} value={f.scope ?? ''} onChange={set('scope')} /></label>
      <label className="f"><span>Exclusions</span><textarea rows={4} value={f.exclusions ?? ''} onChange={set('exclusions')} placeholder="e.g. Duty, VAT, inspection charges, demurrage" /></label>
      <label className="f"><span>Terms and conditions</span><textarea rows={4} value={f.terms ?? ''} onChange={set('terms')} /></label>
      <label className="f"><span>Payment / commercial conditions</span><textarea rows={3} value={f.payment_terms ?? ''} onChange={set('payment_terms')} /></label>
      <label className="f span2"><span>Additional remarks</span><textarea rows={3} value={f.additional_remarks ?? ''} onChange={set('additional_remarks')} /></label>
    </div></div>
  </>;
}
