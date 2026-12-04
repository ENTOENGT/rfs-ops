'use client';
import { useMe } from './Shell';
import { useState } from 'react';
import { CURRENCIES, fxRate } from '@/lib/currency';
import { routeLabel } from '@/lib/routingRules';
import { fmtMoney } from './api';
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
/** Local charges are always shown to the customer in AED (point 9). */
export const localInAed = (l: any, cur: string, fx: Record<string, any>) => (l.section === 'local' && cur !== 'AED' ? showIn(l, 'AED', cur, fx) : l);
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

export function QuoteFields({ f, setF, fe = {}, minMargin, vendorRates = [], jobNo, routes = [] }: { f: any; setF: (v: any) => void; fe?: Record<string, string>; minMargin?: number;
  vendorRates?: any[]; jobNo?: string; routes?: any[] }) {
  // Part G2: with several route options every charge says which option it belongs to (a vendor rate brings its own)
  const multi = routes.length > 1;
  const { me, lk } = useMe();
  const { buyingView, sellingView, profitView } = me.financial_access;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const lines: any[] = f.lines ?? [];
  const canMargin = buyingView && sellingView;
  // when a line uses a margin, its selling rate follows the cost and margin as you type
  const setLine = (i: number, k: string, v: any) => setF({ ...f, lines: lines.map((l, j) => {
    if (j !== i) return l;
    const n = { ...l, [k]: v };
    if (k === 'cost_rate') { n.cost_original = null; n.cost_currency = null; n.cost_fx = null; }      // typed by hand: the person's own figure
    if (n.margin_type && ['cost_rate', 'margin_type', 'margin_value'].includes(k)) n.sell_rate = sellFromMargin(n.cost_rate, n.margin_type, n.margin_value);
    if (k === 'sell_currency') return showIn(n, v, cur, lk.fx ?? {});
    if (k === 'sell_rate' && n.sell_currency) return { ...n, sell_original: Number(n.sell_fx) > 0 && v ? r2(Number(v) / Number(n.sell_fx)) : '' };
    return withSell(n);
  }) });
  const t = totals(lines);
  const cur = f.currency || lk.currency || 'AED';
  const rates = vendorRates.filter((r) => r.quoted_cost !== null && r.quoted_cost !== undefined && r.status !== 'cancelled');
  // migration 039: "Use" a vendor rate → choose split-ups or all-in, and check the exchange rate, before the lines are added
  const [pick, setPick] = useState<any>(null);
  const [pickErr, setPickErr] = useState('');
  const useRate = (r: any) => {
    const w = cheaperThan(rates, r);
    if (w && !confirm(`${w}\n\nUse ${r.vendor_name}'s rate anyway?`)) return;
    const fx = !r.currency || r.currency === cur ? '1' : String(fxRate(r.currency, cur, lk.fx ?? {}) ?? '');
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
    const vend = [...new Set(lines.filter((l) => l.cost_currency && l.cost_original).map((l) => String(l.cost_currency)))];
    setConv({ where, from, to, manual: String(fxRate(from, to, lk.fx ?? {}) ?? ''), vendor: Object.fromEntries(vend.map((c) => [c, c === to ? '1' : String(fxRate(c, to, lk.fx ?? {}) ?? '')])) });
  };
  const applyConv = (convert: boolean) => {
    if (!convert) { setF({ ...f, currency: conv.to }); return setConv(null); }
    const m = Number(conv.manual);
    if (!(m > 0) || Object.values(conv.vendor).some((v: any) => !(Number(v) > 0))) return;
    setF({ ...f, currency: conv.to, lines: lines.map((l) => {
      const n = { ...l };
      if (l.cost_currency && l.cost_original && Number(conv.vendor[l.cost_currency]) > 0) { n.cost_fx = String(Number(conv.vendor[l.cost_currency])); n.cost_rate = r2(Number(l.cost_original) * Number(n.cost_fx)); }
      else if (l.cost_rate) n.cost_rate = r2(Number(l.cost_rate) * m);
      if (l.margin_type === 'amount' && l.margin_value) n.margin_value = r2(Number(l.margin_value) * m);
      n.sell_rate = l.margin_type && String(n.margin_value ?? '') !== '' ? sellFromMargin(n.cost_rate, n.margin_type, n.margin_value) : l.sell_rate ? r2(Number(l.sell_rate) * m) : l.sell_rate;
      return l.sell_currency ? showIn({ ...n, sell_currency: null }, l.sell_currency === conv.to ? '' : l.sell_currency, conv.to, lk.fx ?? {}) : n;
    }) });
    setConv(null);
  };
  const convBox = conv ? <div className="span3 conv-box">
        <b className="small">Change the quotation from {conv.from} to {conv.to}: convert the amounts?</b>
        <div className="grid g4" style={{ marginTop: 6 }}>
          {Object.keys(conv.vendor).filter((c) => c !== conv.to).map((c) => <label key={c} className="f"><span>Vendor costs in {c}: {conv.to} for 1 {c}</span>
            <input value={conv.vendor[c]} onChange={(e) => setConv({ ...conv, vendor: { ...conv.vendor, [c]: e.target.value } })} inputMode="decimal" /></label>)}
          <label className="f"><span>Other amounts: {conv.to} for 1 {conv.from}</span><input value={conv.manual} onChange={(e) => setConv({ ...conv, manual: e.target.value })} inputMode="decimal" /></label>
        </div>
        <p className="muted small" style={{ margin: '4px 0' }}>Vendor costs are worked out again from the vendor's own amount; margins % stay, so the profit stays right. Rates come from Settings — change them here if needed.</p>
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
      {cur !== 'AED' && <p className="muted small" style={{ margin: '-4px 0 8px' }}>Quoted in {cur}. Reports show it in AED with today's rate (kept with the quotation) and in {cur}.</p>}
      <div className="table-wrap"><table className="t" style={{ minWidth: 1000 }}>
        <thead><tr><th style={{ width: '30%', minWidth: 220 }}>Charge</th>{multi && <th>Route option</th>}<th>Charged</th><th className="num">Qty</th>
          {buyingView && <th className="num">Cost rate</th>}{canMargin && <th>Margin</th>}{sellingView && <th className="num">Selling rate</th>}
          {sellingView && <th className="num">Amount</th>}<th /></tr></thead>
        <tbody>{lines.map((l, i) => <tr key={i}>
          <td><input value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} placeholder="e.g. Ocean freight, THC, DO fee" />
            {l.vendor_request_id && (() => { const r = rates.find((x) => x.id === l.vendor_request_id); const w = r && cheaperThan(rates, r);
              return r ? <div className="small" style={{ marginTop: 3 }}><span className="muted">Vendor rate {r.request_no} · {r.vendor_name}
                {l.rate_mode && ` · ${l.rate_mode === 'split' ? 'split-up' : 'all-in'}`}
                {l.cost_currency && l.cost_original && l.cost_currency !== cur && ` · ${l.cost_currency} ${Number(l.cost_original).toLocaleString()} × ${Number(l.cost_fx)}`}</span>
                {w && <div className="flag" style={{ display: 'block', marginTop: 3, whiteSpace: 'normal' }}>{w}</div>}</div> : null; })()}
            {/* migration 044: local charges, "if applicable" (not in the total), a note the customer sees, and the staff note */}
            <div className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
              {/* 4 Dec: which block the customer sees it in — origin charges (agent's currency), freight, local charges (AED) */}
              <select style={{ width: 'auto', fontSize: 12, padding: '1px 4px' }} value={l.section ?? 'freight'} aria-label="Block on the quotation"
                onChange={(e) => setF({ ...f, lines: lines.map((x, j) => (j !== i ? x : e.target.value === 'local' ? localInAed({ ...x, section: 'local' }, cur, lk.fx ?? {}) : { ...x, section: e.target.value })) })}>
                <option value="origin">Origin charges</option><option value="freight">Freight</option><option value="local">Local charges</option></select>
              <label style={{ display: 'flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap' }}><input type="checkbox" style={{ width: 'auto' }} checked={!!l.optional}
                onChange={(e) => setLine(i, 'optional', e.target.checked)} />If applicable (not in total)</label>
              <input style={{ flex: 1, minWidth: 120, fontSize: 12, padding: '2px 6px' }} value={l.note ?? ''} placeholder="Note the customer sees, e.g. as per receipt"
                onChange={(e) => setLine(i, 'note', e.target.value)} aria-label="Note for the customer" /></div>
            {buyingView && l.internal_note && <details className="muted small" style={{ marginTop: 3 }}><summary>Staff note</summary><div style={{ whiteSpace: 'pre-wrap' }}>{l.internal_note}</div></details>}</td>
          {multi && <td><select style={{ minWidth: 120 }} value={l.route_id ?? ''} disabled={!!l.vendor_request_id && !!rates.find((x) => x.id === l.vendor_request_id)?.route_id} onChange={(e) => setLine(i, 'route_id', e.target.value)} aria-label="Option">
            <option value="">Option?</option>{routes.map((r: any) => <option key={r.id} value={r.id}>{routeLabel(r)}</option>)}</select></td>}
          <td><select style={{ minWidth: 130 }} aria-label="Charged" value={l.charge_unit} onChange={(e) => setLine(i, 'charge_unit', e.target.value)}>
            {CHARGE_UNITS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></td>
          <td className="num"><input style={{ width: 80, textAlign: 'right' }} value={l.quantity} onChange={(e) => setLine(i, 'quantity', e.target.value)} inputMode="decimal" /></td>
          {buyingView && <td className="num"><input style={{ width: 110, textAlign: 'right' }} value={l.cost_rate ?? ''} onChange={(e) => setLine(i, 'cost_rate', e.target.value)} inputMode="decimal" /></td>}
          {canMargin && <td style={{ whiteSpace: 'nowrap' }}>
            <select style={{ width: 118 }} value={l.margin_type ?? ''} onChange={(e) => setLine(i, 'margin_type', e.target.value)} aria-label="Margin type">
              <option value="">Type rate</option><option value="percent">Margin %</option><option value="amount">Margin {cur}</option></select>
            {l.margin_type && <input style={{ width: 80, textAlign: 'right', marginLeft: 4 }} value={l.margin_value ?? ''}
              onChange={(e) => setLine(i, 'margin_value', e.target.value)} inputMode="decimal" placeholder={l.margin_type === 'percent' ? '%' : cur} aria-label="Margin" />}</td>}
          {sellingView && <td className="num"><input style={{ width: 110, textAlign: 'right', background: l.margin_type || l.sell_currency ? 'var(--line-soft)' : undefined }}
            value={l.sell_rate ?? ''} readOnly={!!l.margin_type || !!l.sell_currency} title={l.margin_type ? 'Worked out from cost + margin' : l.sell_currency ? `Worked out from the ${l.sell_currency} amount` : ''}
            onChange={(e) => setLine(i, 'sell_rate', e.target.value)} inputMode="decimal" />
            {/* 4 Dec (point 9): the currency the customer sees this charge in (local charges: AED) */}
            <div className="small" style={{ marginTop: 3, display: 'flex', gap: 4, justifyContent: 'flex-end', alignItems: 'center', whiteSpace: 'nowrap' }}>
              <span className="muted">Customer sees</span>
              <select style={{ width: 70, fontSize: 12, padding: '1px 4px' }} value={l.sell_currency || cur} onChange={(e) => setLine(i, 'sell_currency', e.target.value)} aria-label="Currency the customer sees">
                {CURRENCIES.map(([c]) => <option key={c} value={c}>{c}</option>)}</select></div>
            {l.sell_currency && <div className="small" style={{ marginTop: 3, display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
              <input style={{ width: 90, textAlign: 'right', fontSize: 12, padding: '2px 6px', background: l.margin_type ? 'var(--line-soft)' : undefined }} value={l.sell_original ?? ''}
                readOnly={!!l.margin_type} onChange={(e) => setLine(i, 'sell_original', e.target.value)} inputMode="decimal" aria-label={`Selling in ${l.sell_currency}`} placeholder={l.sell_currency} />
              <input style={{ width: 70, textAlign: 'right', fontSize: 12, padding: '2px 6px' }} value={l.sell_fx ?? ''} title={`${cur} for 1 ${l.sell_currency}`}
                onChange={(e) => setLine(i, 'sell_fx', e.target.value)} inputMode="decimal" aria-label={`${cur} for 1 ${l.sell_currency}`} /></div>}</td>}
          {sellingView && <td className="num" style={l.optional ? { color: 'var(--muted, #6B7280)' } : undefined}>{fmtMoney((Math.round(Number(l.quantity || 0) * Math.round(Number(l.sell_rate || 0) * 100)) / 100).toFixed(2), '')}{l.optional && <div className="small">not in total</div>}</td>}
          <td><button className="btn small" type="button" disabled={lines.length === 1} onClick={() => setF({ ...f, lines: lines.filter((_, j) => j !== i) })}>✕</button></td>
        </tr>)}</tbody>
      </table></div>
      {(() => { const seen = new Map<string, Set<string>>(); for (const l of lines) if (l.vendor_request_id) seen.set(l.route_id ?? '', new Set([...(seen.get(l.route_id ?? '') ?? []), l.vendor_request_id]));
        return [...seen.values()].some((v) => v.size > 1) && <div className="msg small" style={{ marginTop: 8 }}>One option holds one vendor's freight quote. On save, a second vendor's freight rate here becomes its own option (with the same local charges), so rates from different vendors are never mixed. A transporter's or customs broker's rate can stay beside it.</div>; })()}
      <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}><button className="btn small" type="button" onClick={() => setF({ ...f, lines: [...lines, emptyLine()] })}>+ Add charge</button></div>
      {buyingView && <div style={{ marginTop: 8 }}><LocalChargesBox f={f} setF={setF} routes={routes} cur={cur} /></div>}
      {canMargin && <p className="muted small" style={{ margin: '8px 0 0' }}>Margin %: the margin is that share of the selling price (cost 1,000 at 20% → selling 1,250). Margin {cur}: added to the cost per unit. The customer copy never shows cost or margin.</p>}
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
