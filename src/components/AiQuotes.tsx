'use client';
import { CURRENCY_CODES } from '@/lib/currency';
import { useEffect, useRef, useState } from 'react';
import { flashField, api, fmtDate, fmtDateTime, fmtMoney } from './api';

/**
 * AI agent part B, under "Rates and quotation": an agent's / carrier's reply to a rate request is read by the AI by itself
 * (once) and the rate it found waits here. Check / correct it and press "Save rate" — nothing is saved on the request before.
 */
export function AiQuotes({ fileId, onSaved }: { fileId: string; onSaved: () => void }) {
  const [d, setD] = useState<any>(null);
  const [reading, setReading] = useState<any>(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [edit, setEdit] = useState<Record<string, any>>({});
  const [lines, setLines] = useState<Record<string, boolean>>({});
  // 24 Nov: the vendor gave several options — which one is saved on this request (main), which others go on the quotation too
  const [pick, setPick] = useState<Record<string, { main: number; extra: number[] }>>({});
  const tried = useRef<Set<string>>(new Set());
  const load = () => api(`/api/job-files/${fileId}/ai-quotes`).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, [fileId]);

  const read = async (m: any) => {
    tried.current.add(m.id); setReading(m); setErr('');
    try {
      const r = await api('/api/ai/quotes', { body: { email_id: m.id } });
      if (r.suggestion?.status === 'nothing') setOk(`${m.vendor_name}'s email "${String(m.subject ?? '').slice(0, 60)}" (${m.request_no}) has no rate in it.`);
    } catch (e: any) { setErr(e.message); }
    setReading(null); load();
  };
  // each vendor reply not read yet is read by itself, one after the other, once
  useEffect(() => {
    const m = d?.unread?.find((x: any) => !tried.current.has(x.id));
    if (d?.allowed && d.configured && m && !reading) read(m);
  }, [d, reading]);

  if (!d?.allowed || !d.configured || (!d.open.length && !d.no_rate.length && !(d.left ?? []).length && !reading && !err && !ok && !d.unread.length)) return null;
  // 7 Dec: an option the vendor gave that was not ticked when the rate was saved — add it now
  const addLeft = async (s: any, o: any) => {
    setErr(''); setOk('');
    try { const r = await api(`/api/ai/quotes/${s.id}`, { body: { action: 'add_option', option: o.i } }); setOk(`Added for the quotation: ${r.added}.`); load(); onSaved(); flashField(['Rates and quotation']); }
    catch (e: any) { setErr(e.message); }
  };
  const val = (s: any, k: string) => edit[s.id]?.[k] ?? s.rate?.[k] ?? '';
  const put = (s: any, k: string) => (e: any) => setEdit({ ...edit, [s.id]: { ...(edit[s.id] ?? {}), [k]: e.target.value } });
  const save = async (s: any) => {
    setErr(''); setOk('');
    const rate: any = {};
    for (const k of ['quoted_cost', 'currency', 'transit_days', 'free_days', 'etd', 'routing', 'carrier', 'rate_valid_until', 'vendor_reference', 'exclusions']) rate[k] = val(s, k) === '' ? null : val(s, k);
    const p = opts(s).length ? (pick[s.id] ?? { main: 0, extra: [] }) : null;
    // 27 Nov: the vendor gave a split-up but the tick is off — say so before saving only the total
    const seen = (mainOf(s)?.charges_seen ?? []).length;
    // 9 Dec: money must be right — a ticked option whose lines don't add up to its total is never saved without a second look
    const off = (p ? [p.main, ...p.extra].map((i) => opts(s)[i]) : [mainOf(s)]).filter((o: any) => o?.note);
    if (off.length && !window.confirm(`Check the amounts before saving:\n\n${off.map((o: any) => `${o.label ? `${o.label}: ` : ''}${o.note}`).join('\n')}\n\nSave anyway?`)) return;
    if (seen && lines[s.id] === false && !window.confirm(`The agent's split-up (${seen} charge line${seen > 1 ? 's' : ''}) is not ticked — only the total will be saved.\n\nSave without the split-up? (You can add it later from the rate request.)`)) return;
    try {
      const r = await api(`/api/ai/quotes/${s.id}`, { body: { action: 'apply', rate, use_charges: lines[s.id] ?? true, ...(p ? { main: p.main, extra: p.extra } : {}) } });
      setOk(`Rate saved on ${s.request_no} (${s.vendor_name}).${r.added?.length ? ` Also added as options for the quotation: ${r.added.join(', ')}.` : ''}`); load(); onSaved(); flashField(['Rates and quotation']);
    } catch (e: any) { setErr(e.message); }
  };
  const dismiss = async (s: any) => { try { await api(`/api/ai/quotes/${s.id}`, { body: { action: 'dismiss' } }); load(); } catch (e: any) { setErr(e.message); } };
  const opts = (s: any): any[] => s.rate?.options ?? [];
  const mainOf = (s: any) => (opts(s).length ? opts(s)[(pick[s.id] ?? { main: 0 }).main] : s.rate);
  // 25 Nov: one question — which options go to the customer? The first ticked one is saved on this request, the others become their own options
  const tick = (s: any, i: number, on: boolean) => {
    const p = pick[s.id] ?? { main: 0, extra: [] };
    const list = [...new Set([p.main, ...p.extra].filter((x) => on || x !== i).concat(on ? [i] : []))].sort((a, b) => a - b);
    if (!list.length) return;                                    // at least one option is kept
    setPick({ ...pick, [s.id]: { main: list[0], extra: list.slice(1) } });
    if (list[0] !== p.main) {                                    // the form shows the option saved on the request
      const o = opts(s)[list[0]], e: any = {};
      for (const k of ['quoted_cost', 'currency', 'transit_days', 'free_days', 'etd', 'routing', 'carrier', 'rate_valid_until']) e[k] = o[k] ?? '';
      setEdit({ ...edit, [s.id]: { ...(edit[s.id] ?? {}), ...e } });
    }
  };
  const field = (s: any, k: string, label: string, type = 'text', w = 1) => <label className="f" style={{ gridColumn: `span ${w}` }}><span>{label}</span>
    <input type={type} value={val(s, k) ?? ''} onChange={put(s, k)} /></label>;
  return (
    <div className="ai-box" role="region" aria-label="AI rates from agents' emails">
      <div className="ai-head"><span className="ai-tag">AI</span><b>Rates from agents' emails</b>
        <span className="muted small">— read by AI. Check them, then Save rate.</span></div>
      {reading && <p className="small" style={{ margin: '6px 0' }}>Reading {reading.vendor_name}'s reply ({reading.request_no})…</p>}
      {err && <div className="msg err small">{err}</div>}
      {ok && !d.open.some((s: any) => ok.includes(`(${s.request_no})`)) && <div className="msg ok small">{ok}</div>}
      {d.open.map((s: any) => {
        const m = mainOf(s), p = pick[s.id] ?? { main: 0, extra: [] };
        const shown: { o: any; i: number }[] = opts(s).length ? [p.main, ...p.extra].sort((a, b) => a - b).map((i) => ({ o: opts(s)[i], i })) : [{ o: s.rate, i: -1 }];
        return <div key={s.id} className="ai-item">
          <p className="small" style={{ margin: '4px 0 6px' }}><b>{s.vendor_name}</b> · {s.request_no} · {fmtDateTime(s.sent_at)}{s.summary && <> — {s.summary}</>}
            {s.request_status === 'quoted' && s.current_cost && <span className="muted"> (a rate is already in: {fmtMoney(s.current_cost, s.current_currency)} — saving makes this a new version)</span>}</p>
          {s.rate?.quote && <span className="ai-quote" style={{ marginBottom: 6 }}>“{s.rate.quote}”</span>}
          {(m?.pol || s.rate?.origin) && <p className="small" style={{ margin: '0 0 6px' }}>From the agent: {[s.rate?.origin && `origin ${s.rate.origin}`, m?.pol && `port of loading ${m.pol}`].filter(Boolean).join(' · ')}
            <span className="muted"> — goes on the enquiry when it is empty there</span></p>}
          {opts(s).length > 0 && <div className="small" style={{ margin: '4px 0 8px' }}>
            <b>The agent gave {opts(s).length} options. Which do you want to offer the customer?</b> Each ticked option is its own option on the quotation, with its own total.
            <div className="table-wrap"><table className="t compact" style={{ marginTop: 4 }}>
              <thead><tr><th>Offer</th><th>Option</th><th>Line / routing</th><th className="num">Transit</th><th className="num">Total</th></tr></thead>
              <tbody>{opts(s).map((o: any, i: number) => { const on = p.main === i || p.extra.includes(i); return <tr key={i}>
                <td><input type="checkbox" style={{ width: 'auto' }} checked={on} onChange={(e) => tick(s, i, e.target.checked)} aria-label={`Offer ${o.label}`} /></td>
                <td><b>{o.label}</b>{p.main === i && <span className="muted"> · saved on {s.request_no}</span>}{(o.pol || o.pod) && <div className="muted">{[o.pol, o.pod].filter(Boolean).join(' → ')}</div>}{o.note && <div style={{ color: '#B7791F' }}>{o.note}</div>}</td>
                <td>{[o.carrier, o.routing].filter(Boolean).join(' · ') || '—'}</td><td className="num">{o.transit_days ? `${o.transit_days} days` : '—'}</td>
                <td className="num">{fmtMoney(o.quoted_cost, o.currency)}</td></tr>; })}</tbody></table></div>
            {p.extra.length > 0 && <p className="muted" style={{ margin: '4px 0 0' }}>The enquiry will then have options: every new rate request asks which option it is for, and the customer chooses one when confirming.</p>}
          </div>}
          <div className="grid g4">
            {field(s, 'quoted_cost', 'Rate (total) *', 'number')}
            <label className="f"><span>Currency *</span><select value={val(s, 'currency')} onChange={put(s, 'currency')}>
              {!CURRENCY_CODES.includes(val(s, 'currency')) && <option value={val(s, 'currency')}>{val(s, 'currency') || 'Choose'} (not in RFS CRM — add it in Settings)</option>}
              {CURRENCY_CODES.map((c) => <option key={c}>{c}</option>)}</select></label>
            {field(s, 'transit_days', 'Transit (days)', 'number')}
            {field(s, 'free_days', 'Free days', 'number')}
            {field(s, 'etd', 'ETD', 'date')}
            {field(s, 'rate_valid_until', 'Valid until', 'date')}
            {field(s, 'carrier', 'Line / airline')}
            {field(s, 'vendor_reference', 'Their reference')}
            {field(s, 'routing', 'Routing', 'text', 2)}
            {field(s, 'exclusions', 'Not included', 'text', 2)}
          </div>
          {/* 8 Dec: every ticked option shows its own split-up (the vendor's lines for that option) */}
          {shown.filter((x) => (x.o?.charges_seen ?? []).length > 0).map(({ o, i }) => { const keep = (o.charges ?? []).length > 0, cur = i === p.main || i < 0 ? val(s, 'currency') : o.currency;
            return <div key={i} className="small" style={{ marginTop: 6 }}>
            {i >= 0 && <p style={{ margin: '6px 0 2px' }}><b>{o.label}</b> — split-up · total {fmtMoney(o.quoted_cost, o.currency)}</p>}
            {/* point 10: every line in its own currency; another currency shows the exchange rate used for the total */}
            <table className="t compact"><thead><tr><th>Charge</th><th>Basis</th><th className="num">Qty</th><th className="num">Amount</th><th className="num">Line total</th></tr></thead>
              <tbody>{(keep ? o.charges : o.charges_seen).map((l: any, k: number) => { const t = Number(l.quantity) * Number(l.amount); return <tr key={k}><td>{l.description} <span className="muted">({l.section})</span></td><td>{l.basis ?? '—'}</td>
                <td className="num">{l.quantity}</td><td className="num">{l.currency} {Number(l.amount).toLocaleString()}</td>
                <td className="num">{l.exchange_rate && Number(l.exchange_rate) !== 1 ? <span title={`1 ${l.currency} = ${l.exchange_rate} ${cur}`}>{cur} {(t * Number(l.exchange_rate)).toLocaleString(undefined, { maximumFractionDigits: 2 })} <span className="muted">@ {l.exchange_rate}</span></span> : `${l.currency} ${t.toLocaleString(undefined, { maximumFractionDigits: 2 })}`}</td></tr>; })}</tbody></table>
            {o.note && <p className="small" style={{ margin: '4px 0', color: '#B7791F' }}>{o.note}</p>}
            {!keep && <p className="muted small" style={{ margin: '4px 0' }}>These lines could not be kept (see above) — only the total is saved; add the lines on the request if needed.</p>}
          </div>; })}
          {shown.some((x) => (x.o?.charges ?? []).length > 0) && <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 4 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={lines[s.id] ?? true} onChange={(e) => setLines({ ...lines, [s.id]: e.target.checked })} />
            Save the split-up too (each line in its own currency) — on the quotation you choose split-up lines or one all-in line</label>}
          {s.unclear?.length > 0 && <p className="muted small" style={{ margin: '4px 0' }}>{s.unclear.map((u: any) => u.note).join(' · ')}</p>}
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <button className="btn small primary" onClick={() => save(s)}>{p.extra.length ? `Save rate + ${p.extra.length} option${p.extra.length === 1 ? '' : 's'}` : 'Save rate'}</button>
            <button className="btn small" onClick={() => dismiss(s)}>Dismiss</button></div>
        </div>;
      })}
      {(d.left ?? []).map((s: any) => <div key={s.id} className="ai-item">
        <p className="small" style={{ margin: '4px 0' }}><b>{s.vendor_name}</b> ({s.request_no}) also offered — not on the enquiry yet:</p>
        <div className="table-wrap"><table className="t compact"><tbody>{s.options.map((o: any) => <tr key={o.i}>
          <td><b>{o.label}</b>{o.pol && <div className="muted">from {o.pol}</div>}</td><td>{[o.carrier, o.routing].filter(Boolean).join(' · ') || '—'}</td>
          <td className="num">{o.transit_days ? `${o.transit_days} days` : '—'}</td><td className="num">{fmtMoney(o.quoted_cost, o.currency)}</td>
          <td><button className="btn small" onClick={() => addLeft(s, o)}>Add as option</button></td></tr>)}</tbody></table></div>
      </div>)}
      {d.no_rate.map((s: any) => <p key={s.id} className="small" style={{ margin: '6px 0' }}>
        <b>{s.vendor_name}</b> ({s.request_no}) replied {fmtDate(s.sent_at)} without a rate: <i>{s.unclear?.[0]?.note ?? s.summary}</i> — still waiting.
        {' '}<button className="linkish" onClick={() => dismiss(s)}>OK</button></p>)}
      {!reading && d.unread.filter((m: any) => tried.current.has(m.id)).map((m: any) => <p key={m.id} className="small" style={{ margin: '4px 0' }}>
        {m.vendor_name}'s reply ({m.request_no}) not read yet. <button className="linkish" onClick={() => read(m)}>Read with AI</button></p>)}
    </div>
  );
}
