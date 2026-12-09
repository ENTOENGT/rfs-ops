'use client';
import { useEffect, useState } from 'react';
import { api, fmtMoney } from '@/components/api';
import { EmailButton } from '@/components/EmailButton';
import { routeLabel } from '@/lib/routingRules';

/**
 * Points 11 / 12 (1 Dec): the customer wants a lower price. The numbers side by side, then one of two separate ways:
 * match it from our margin (a new version, approvals as usual), or ask the vendor for a rate worked out from THEIR rate.
 */
export function NegotiatePanel({ d, act }: { d: any; act: (b: any, done: string) => Promise<void> }) {
  const asked = (d.answers ?? []).find((a: any) => a.answer === 'negotiate' && a.target_rate && !a.handled_at);
  const opts: any[] = d.options ?? [];
  const [open, setOpen] = useState(!!asked);
  const [target, setTarget] = useState(asked?.target_rate ?? '');
  const [route, setRoute] = useState(asked?.route_id ?? (opts.length > 1 ? opts[0].id : ''));
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState('');
  const [saved, setSaved] = useState<any>(null);
  const cur = d.currency;

  const work = async () => {
    setErr(''); setSaved(null);
    try { const r = await api(`/api/quotations/${d.id}/negotiate?${new URLSearchParams({ target: String(target), route_id: route, target_currency: asked?.target_currency ?? cur })}`);
      setP(r); setAsk(r.vendor?.ask ? String(r.vendor.ask) : ''); } catch (e: any) { setErr(e.message); setP(null); }
  };
  useEffect(() => { if (asked && target) work(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const match = async () => {
    if (!window.confirm(`Change the selling to ${fmtMoney(String(p.match.sell), cur)}?\n\nMargin: ${fmtMoney(String(p.match.margin), cur)} (${p.match.margin_pct ?? '—'}%)${p.match.loss ? ' — LOSS' : ''}\n${p.match.approvals.length ? `It then goes to ${p.match.approvals.join(' and ')} for approval.` : 'No approval needed.'}`)) return;
    setBusy(true);
    try { await act({ action: 'match_target', target: p.match.sell, route_id: route || null }, 'Target matched — new version made');
      await act({ action: 'submit' }, p.match.approvals.length ? `Target matched — sent to ${p.match.approvals.join(' and ')} for approval` : 'Target matched and approved — send it to the customer'); }
    finally { setBusy(false); }
  };
  const keepAsk = async () => {
    setErr('');
    try { setSaved(await api(`/api/quotations/${d.id}/negotiate`, { body: { vendor_request_id: p.vendor.vendor_request_id, amount: ask } })); } catch (e: any) { setErr(e.message); }
  };

  if (!open) return <p className="small"><button className="btn small" onClick={() => setOpen(true)}>Customer wants a lower price…</button></p>;
  const n = (v: any) => fmtMoney(String(v), cur);
  return (
    <div className="panel" role="region" aria-label="Negotiation"><h2 style={{ marginTop: 0 }}>Customer's target price</h2>
      {err && <div className="msg err small">{err}</div>}
      <div className="grid g4" style={{ alignItems: 'end' }}>
        <label className="f"><span>Target ({cur}) *</span><input type="number" value={target} onChange={(e) => setTarget(e.target.value)} /></label>
        {opts.length > 1 && <label className="f"><span>Option</span><select value={route} onChange={(e) => setRoute(e.target.value)}>
          {opts.map((o) => <option key={o.id} value={o.id}>{routeLabel(o)}</option>)}</select></label>}
        <div><button className="btn primary" onClick={work} disabled={!target}>Work it out</button></div>
      </div>
      {p && <>
        <table className="t compact" style={{ marginTop: 8 }}><tbody>
          <tr><td>Our selling now</td><td className="num">{n(p.now.sell)}</td><td className="muted small">margin {n(p.now.margin)} ({p.now.margin_pct ?? '—'}%)</td></tr>
          <tr><td>Our cost (agents)</td><td className="num">{n(p.now.cost)}</td><td /></tr>
          <tr><td><b>Customer's target</b></td><td className="num"><b>{n(p.target)}</b></td><td className="muted small">{p.match.cut >= 0 ? `${n(p.match.cut)} below our price` : `${n(-p.match.cut)} ABOVE our price — quote their target, not lower`}</td></tr>
        </tbody></table>
        <p className="small"><b>{p.advice}</b></p>
        {p.now.sell > p.target && <div className="grid g2" style={{ alignItems: 'start' }}>
          <div className="panel" style={{ margin: 0 }}><h3 style={{ marginTop: 0 }}>1. Match it from our margin</h3>
            <div className="small">New selling {n(p.match.sell)} · margin <b style={{ color: p.match.loss ? '#9B2C2C' : undefined }}>{n(p.match.margin)} ({p.match.margin_pct ?? '—'}%){p.match.loss && ' — LOSS'}</b></div>
            <div className="small muted">{p.match.approvals.length ? `Needs approval by ${p.match.approvals.join(' and ')}.` : 'No approval needed.'} A new version is made; the customer sees totals to the nearest whole number.</div>
            {d.can.revise && <button className="btn small primary" style={{ marginTop: 6 }} disabled={busy} onClick={match}>Match the target</button>}
          </div>
          <div className="panel" style={{ margin: 0 }}><h3 style={{ marginTop: 0 }}>2. Ask the agent</h3>
            {!p.vendor ? <p className="muted small">No agent rate on this option.</p> : <>
              <div className="small">{p.vendor.vendor_name} ({p.vendor.request_no}) quoted <b>{fmtMoney(String(p.vendor.quoted), p.vendor.currency)}</b></div>
              {p.vendor.ask !== null ? <div className="small">To keep {p.min_margin_pct}% at the target, ask for <b>{fmtMoney(String(p.vendor.ask), p.vendor.currency)}</b> ({fmtMoney(String(p.vendor.off), p.vendor.currency)} off, {p.vendor.off_pct}%).
                If they agree: cost {n(p.vendor.expected_cost)}, margin <b>{n(p.vendor.expected_margin)} ({p.vendor.expected_margin_pct}%)</b>.</div>
                : <div className="small muted">Not needed — the margin can take it.</div>}
              {p.vendor.charges?.length > 0 && <table className="t compact small" style={{ marginTop: 4 }}><thead><tr><th>Their charge</th><th className="num">Amount</th><th>Can it come down?</th></tr></thead>
                <tbody>{p.vendor.charges.map((c: any, i: number) => <tr key={i}><td>{c.description}</td><td className="num">{fmtMoney(String(c.amount * c.quantity), c.currency)}</td><td>{c.negotiable}</td></tr>)}</tbody></table>}
              <div style={{ display: 'flex', gap: 6, alignItems: 'end', marginTop: 6, flexWrap: 'wrap' }}>
                <label className="f" style={{ margin: 0 }}><span>Ask for ({p.vendor.currency})</span><input type="number" value={ask} onChange={(e) => { setAsk(e.target.value); setSaved(null); }} /></label>
                <button className="btn small" onClick={keepAsk} disabled={!ask}>Use this figure</button>
                {(saved || p.vendor.asked) && <EmailButton kind="vendor_request" id={p.vendor.vendor_request_id} update="target_rate_request" className="btn small primary" label="Email the agent" />}
              </div>
              {p.vendor.others?.length > 0 && <><div className="small" style={{ marginTop: 8 }}><b>Other agents on this enquiry</b></div>
                <ul className="small" style={{ margin: '2px 0', paddingLeft: 18 }}>{p.vendor.others.map((o: any) => <li key={o.vendor_request_id}>
                  {o.vendor_name} ({o.request_no}) {fmtMoney(String(o.quoted), o.currency)} → margin at the target {n(o.margin)} ({o.margin_pct}%) {o.fits ? <b style={{ color: '#22543D' }}>fits</b> : <span className="muted">too low</span>}</li>)}</ul></>}
            </>}
          </div>
        </div>}
      </>}
    </div>
  );
}
