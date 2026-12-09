'use client';
import { useEffect, useState } from 'react';
import { api, fmtMoney } from './api';
import { sellFromMargin, nativeLine } from './QuoteForm';

const r2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const TAG: Record<string, string> = { receipt: 'as per receipt' };

/**
 * 25 Nov (migration 044) — on the quotation, for people who see cost: our local charges (clearance, transport, handling)
 * worked out from the rate card that fits the enquiry (containers 20 / 40 ft, BLs, documents, weight, DG). Shows what was
 * used and what may be missing; nothing is added until "Add to the quotation". Separate lines (section "Local charges"),
 * or inside the all-in price (the breakup kept in the line's staff note). "If applicable" lines stay separate, not in the total.
 */
export function LocalChargesBox({ f, setF, routes, cur }: { f: any; setF: (v: any) => void; routes: any[]; cur: string }) {
  const [d, setD] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);                     // 9 Dec: the card's lines, with the quantities / costs changed here
  const [own, setOwn] = useState({ description: '', quantity: '1', cost: '' });
  const [p, setP] = useState<any>({});
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [how, setHow] = useState<'lines' | 'all_in'>(() => ((f.lines ?? []).some((l: any) => l.rate_mode === 'all_in') ? 'all_in' : 'lines'));
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const lines: any[] = f.lines ?? [];
  const allIn = lines.filter((l) => l.rate_mode === 'all_in');
  const calc = async (extra: any = {}) => {
    setErr('');
    try {
      const r = await api('/api/local-charges/calc', { body: { file_id: f.job_file_id || undefined, currency: cur, mode: f.job_file_id ? undefined : f.service_type, direction: f.job_file_id ? undefined : f.direction,
        port: f.job_file_id ? undefined : f.destination, kg: f.job_file_id ? undefined : f.chargeable_weight_kg || f.gross_weight_kg || undefined, ...(extra.fresh ? {} : p), ...extra, fresh: undefined,
        // 9 Dec: without an enquiry, the quotation's service / direction as they are now (changed after the box was opened)
        ...(f.job_file_id ? {} : { mode: f.service_type || undefined, direction: f.direction || undefined }) } });
      setD(r); setRows(r.lines); setP({ ...r.params, card_id: r.card?.id ?? '' }); setOn(Object.fromEntries(r.lines.map((l: any) => [l.key, l.include])));
    } catch (e: any) { setErr(e.message); }
  };
  // worked out by itself once, when there are no local charges yet
  useEffect(() => { if (open && (f.job_file_id || f.service_type)) calc({ fresh: true }); }, [open, f.job_file_id]);   // again when the enquiry has loaded
  useEffect(() => { if (!lines.some((l) => l.section === 'local')) setOpen(true); }, []);
  if (!open) return <button type="button" className="btn small" onClick={() => setOpen(true)}>Local charges (clearance / transport)…</button>;

  const picked = rows.filter((l: any) => on[l.key]);
  // 9 Dec: a quantity or cost changed here (cost in the card's currency) — the quotation figures follow at the card's exchange rate
  const fx = Number(d?.fx ?? 1) || 1, fxs = Number(d?.fx_sell ?? d?.fx ?? 1) || 1;
  const priced = (l: any, qty: string, cost: string, how: string) => {
    const c = Number(cost) || 0, sellO = l.sell_only ? Number(l.sell_original) : c;
    return { ...l, quantity: qty, cost_original: (l.sell_only ? 0 : c).toFixed(2), sell_original: sellO.toFixed(2), cost_rate: r2(l.sell_only ? 0 : c * fx), sell_rate: r2(sellO * fxs),
      amount: r2((Number(qty) || 0) * sellO * fxs), how };
  };
  const change = (key: string, k: 'quantity' | 'cost', v: string) => setRows(rows.map((l) => (l.key !== key ? l
    : priced(l, k === 'quantity' ? v : l.quantity, k === 'cost' ? v : l.cost_original, l.how.endsWith(' · changed here') ? l.how : `${l.how} · changed here`))));
  const addOwn = () => {
    if (!own.description.trim() || !(Number(own.cost) >= 0) || own.cost === '' || !(Number(own.quantity) > 0)) return setErr('Give the charge a name, a quantity and a cost');
    const key = `own:${Date.now()}`;
    setRows([...rows, priced({ key, description: own.description.trim(), charge_unit: 'shipment', optional: false, note: null }, own.quantity, own.cost, 'added here')]);
    setOn({ ...on, [key]: true }); setOwn({ description: '', quantity: '1', cost: '' }); setErr('');
  };
  const note = d?.card ? `From the card "${d.card.name}" (version ${d.card.version})` : '';
  const add = () => {
    if (!picked.length) return setErr('Tick at least one charge');
    // 6 Dec: never guess 1:1 — without an exchange rate the card's AED amounts can't go on a quotation in another currency
    if (d.no_rate) return setErr(`No exchange rate from ${d.card?.currency} to ${cur} in Settings. Add it there first.`);
    const toLine = (l: any, route_id: string) => ({ description: l.description, charge_unit: l.charge_unit, quantity: l.quantity, cost_rate: l.cost_rate,
      sell_rate: l.sell_rate, margin_type: '', margin_value: '', route_id, section: 'local', optional: !!l.optional, note: l.note ?? '', internal_note: `${note}: ${l.how}` });
    // 6 Dec: local charges keep the card's own amounts (AED) for cost AND selling; the quotation figure is worked out from them
    const toLineAed = (l: any, rid: string) => nativeLine(toLine(l, rid), d.card?.currency ?? 'AED', l.cost_original ?? l.cost_rate, l.sell_original ?? l.sell_rate, cur, d.fx ?? '1', d.fx_sell ?? d.fx ?? '1');
    const targets = routes.length > 1 ? routes.map((r: any) => r.id) : [''];
    let out = [...lines];
    if (how === 'all_in' && !allIn.length) {
      // 9 Dec: no all-in line yet — each option's charges (agent's and these local ones) become ONE all-in line for the customer;
      // "if applicable" lines stay separate (shown, not in the total); the breakup stays in the staff note
      const inside = picked.filter((l: any) => !l.optional), sep = picked.filter((l: any) => l.optional);
      for (const rid of targets) {
        const mine = (l: any) => routes.length <= 1 || l.route_id === rid;
        const keep = out.filter((l) => mine(l) && !l.optional && (l.description || Number(l.cost_rate) || Number(l.sell_rate)));
        const sellOf = (l: any) => Number(l.margin_type && String(l.margin_value ?? '') !== '' ? sellFromMargin(l.cost_rate, l.margin_type, l.margin_value) : l.sell_rate || 0) || Number(l.cost_rate || 0);
        const cost = keep.reduce((t, l) => t + Number(l.quantity || 1) * Number(l.cost_rate || 0), 0) + inside.reduce((t: number, l: any) => t + Number(l.quantity) * Number(l.cost_rate), 0);
        const sell = keep.reduce((t, l) => t + Number(l.quantity || 1) * sellOf(l), 0) + inside.reduce((t: number, l: any) => t + Number(l.quantity) * Number(l.sell_rate), 0);
        const first = keep.find((l) => l.vendor_request_id) ?? keep[0];
        const breakup = [...keep.map((l) => `${l.description}: ${Number(l.quantity || 1)} × ${l.cost_rate}`), ...inside.map((l: any) => `${l.description}: ${l.how}`)].join('; ');
        const one = { ...(first ?? {}), description: keep.length ? 'Freight and charges, clearance and delivery (all-in)' : 'Clearance and delivery (all-in)', charge_unit: 'shipment', quantity: '1',
          cost_rate: r2(cost), cost_original: null, cost_currency: null, cost_fx: null, sell_original: null, sell_currency: null, sell_fx: null,
          margin_type: 'amount', margin_value: r2(sell - cost), sell_rate: r2(sell), route_id: rid, section: keep.length ? 'freight' : 'local', optional: false, rate_mode: 'all_in', note: '',
          internal_note: `All-in. Includes ${breakup}${note ? ` (local charges ${note})` : ''}` };
        out = [...out.filter((l) => !keep.includes(l)), one, ...sep.map((l: any) => toLineAed(l, rid))];
      }
    } else if (how === 'all_in' && allIn.length) {
      // the passed-on costs (and our own selling charges) go into each all-in line; "if applicable" lines stay separate
      const inside = picked.filter((l: any) => !l.optional), sep = picked.filter((l: any) => l.optional);
      const cost = inside.reduce((t: number, l: any) => t + Number(l.quantity) * Number(l.cost_rate), 0);
      const sell = inside.reduce((t: number, l: any) => t + Number(l.quantity) * Number(l.sell_rate), 0);
      const breakup = inside.map((l: any) => `${l.description}: ${l.how}${l.sell_only ? ' (our selling charge)' : ''}`).join('; ');
      out = out.map((l) => {
        if (l.rate_mode !== 'all_in' || (routes.length > 1 && !targets.includes(l.route_id))) return l;
        const qn = Number(l.quantity || 1);
        const oldSell = Number(l.margin_type && String(l.margin_value ?? '') !== '' ? sellFromMargin(l.cost_rate, l.margin_type, l.margin_value) : l.sell_rate || 0) || Number(l.cost_rate || 0);
        const nc = Number(l.cost_rate || 0) + cost / qn, ns = oldSell + sell / qn;
        return { ...l, description: /clearance|local/i.test(l.description) ? l.description : `${l.description.replace(/\s*\(all-in\)\s*$/i, '')}, clearance and delivery (all-in)`,
          cost_rate: r2(nc), cost_original: null, cost_currency: null, cost_fx: null,
          margin_type: 'amount', margin_value: r2(ns - nc), sell_rate: r2(ns),
          internal_note: [l.internal_note, `Includes local charges ${note}: ${breakup}`].filter(Boolean).join('\n') };
      });
      for (const rid of targets) out.push(...sep.map((l: any) => toLineAed(l, rid)));
    } else {
      for (const rid of targets) out.push(...picked.map((l: any) => toLineAed(l, rid)));
    }
    const blank = out.length > 1 && !out[0].description && !out[0].cost_rate && !out[0].sell_rate;
    setF({ ...f, lines: blank ? out.slice(1) : out }); setOpen(false);
  };
  const num = (k: string, label: string, w = 70) => <label className="f" style={{ maxWidth: w + 60 }}><span>{label}</span>
    <input value={p[k] ?? ''} inputMode="decimal" style={{ width: w }} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></label>;
  return (
    <div className="conv-box" style={{ marginTop: 10 }} role="region" aria-label="Local charges">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><b className="small">Local charges — clearance, transport and handling (our cost)</b><span className="spacer" />
        <button type="button" className="linkish small" onClick={() => setOpen(false)}>Close</button></div>
      {err && <div className="msg err small">{err}</div>}
      {!d && !err && <p className="small muted">Working out…</p>}
      {d && <>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', margin: '6px 0' }}>
          <label className="f" style={{ flex: '1 1 240px', maxWidth: 380 }}><span>Rate card</span><select value={p.card_id ?? ''} onChange={(e) => calc({ card_id: e.target.value || undefined })}>
            <option value="">{d.choices.length ? 'Choose a card' : 'No card for this mode'}</option>
            {d.choices.map((c: any) => <option key={c.id} value={c.id}>{c.name}{c.fits ? '' : ' (does not match)'}</option>)}</select></label>
          {f.service_type !== 'air' && d.params.mode !== 'air' ? <>{num('n20', '20 ft')}{num('n40', '40 ft')}</> : num('kg', 'Weight (kg)', 90)}
          {num('bls', 'BLs / AWBs')}{num('docs', 'Documents')}
          <label className="f" style={{ maxWidth: 120 }}><span>DG</span><select value={p.dg === true ? 'yes' : p.dg === false ? 'no' : ''} onChange={(e) => setP({ ...p, dg: e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null })}>
            <option value="">Not known</option><option value="no">No</option><option value="yes">Yes</option></select></label>
          <button type="button" className="btn small" onClick={() => calc({ card_id: p.card_id || undefined })}>Work out again</button>
        </div>
        {d.card && <p className="small muted" style={{ margin: '2px 0 6px' }}>{note}{d.card.notes ? ` — ${d.card.notes}` : ''}</p>}
        {(rows.length > 0 || d.card) && <div className="table-wrap"><table className="t compact">
          <thead><tr><th>Add</th><th>Charge</th><th>How it is worked out</th><th className="num">Qty</th><th className="num">Cost{d.card ? ` (${d.card.currency})` : ''}</th><th className="num">Amount</th></tr></thead>
          <tbody>{rows.map((l: any) => <tr key={l.key} style={{ opacity: on[l.key] ? 1 : 0.6 }}>
            <td><input type="checkbox" style={{ width: 'auto' }} checked={!!on[l.key]} onChange={(e) => setOn({ ...on, [l.key]: e.target.checked })} aria-label={`Add ${l.description}`} /></td>
            <td>{l.description}{l.optional && <span className="badge" style={{ marginLeft: 6, background: '#6B7280' }}>If applicable</span>}
              {l.sell_only && <span className="badge" style={{ marginLeft: 6, background: '#2B6CB0' }}>Our selling charge</span>}
              {l.note && <div className="muted small">{l.note}</div>}</td>
            <td className="small muted">{l.how}</td>
            <td className="num"><input value={l.quantity} inputMode="decimal" style={{ width: 70, textAlign: 'right' }} aria-label={`Quantity of ${l.description}`} onChange={(e) => change(l.key, 'quantity', e.target.value)} /></td>
            <td className="num">{l.sell_only ? '—' : <input value={l.cost_original} inputMode="decimal" style={{ width: 86, textAlign: 'right' }} aria-label={`Cost of ${l.description}`} onChange={(e) => change(l.key, 'cost', e.target.value)} />}</td>
            <td className="num">{fmtMoney(l.amount, d.currency)}</td></tr>)}
            {d.card && <tr><td /><td><input value={own.description} placeholder="Add a charge of your own…" aria-label="New charge" onChange={(e) => setOwn({ ...own, description: e.target.value })} /></td>
              <td className="small muted">for this quotation only</td>
              <td className="num"><input value={own.quantity} inputMode="decimal" style={{ width: 70, textAlign: 'right' }} aria-label="New charge quantity" onChange={(e) => setOwn({ ...own, quantity: e.target.value })} /></td>
              <td className="num"><input value={own.cost} inputMode="decimal" style={{ width: 86, textAlign: 'right' }} placeholder={d.card.currency} aria-label="New charge cost" onChange={(e) => setOwn({ ...own, cost: e.target.value })} /></td>
              <td className="num"><button type="button" className="btn small" aria-label="Add this charge" onClick={addOwn}>+ Add</button></td></tr>}</tbody></table></div>}
        {d.missing.length > 0 && <div className="small" style={{ margin: '8px 0', color: '#B7791F' }}><b>Check:</b><ul style={{ margin: '2px 0 0 18px', padding: 0 }}>{d.missing.map((m: string, i: number) => <li key={i}>{m}</li>)}</ul></div>}
        {rows.length > 0 && <>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', margin: '6px 0' }}>
            <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={how === 'lines'} onChange={() => setHow('lines')} />
              As separate lines (under "Local charges"){routes.length > 1 ? ' — on every option' : ''}</label>
            <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="radio" style={{ width: 'auto' }} checked={how === 'all_in'} onChange={() => setHow('all_in')} />
              Inside the all-in price (one figure for the customer){!allIn.length && ' — each option\'s charges become one all-in line'}</label>
          </div>
          <p className="muted small" style={{ margin: '2px 0 6px' }}>Selling = cost (passed on); put your margin on the lines after. "If applicable" lines are shown to the customer but not counted in the total. What was added stays in each line's staff note.</p>
          <button type="button" className="btn small primary" onClick={add}>Add to the quotation</button>
        </>}
      </>}
    </div>
  );
}
