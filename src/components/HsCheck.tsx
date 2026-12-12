'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from './api';

/**
 * Migration 036: checks the HS codes typed (or read by the AI) against our HS code list — duty %, Active / In Active,
 * prohibited / restricted with the authority — or "Not in our record".
 */
export function HsCheck({ codes, compact, origin }: { codes: string | null | undefined; compact?: boolean; origin?: string | null }) {
  const [r, setR] = useState<any>(null);
  const t = useRef<any>(null);
  useEffect(() => {
    clearTimeout(t.current);
    const v = String(codes ?? '').trim();
    if (!v) { setR(null); return; }
    t.current = setTimeout(() => api(`/api/hs-codes?codes=${encodeURIComponent(v)}`).then(setR).catch(() => setR(null)), 400);
    return () => clearTimeout(t.current);
  }, [codes]);
  if (!r?.results?.length) return null;
  // 12 Dec: without the Dubai Customs list, the trade agreement rates still show
  if (!r.loaded && !r.results.some((x: any) => x.agreements?.length)) return <div className="muted small" style={{ marginTop: 4 }}>The HS code list is not loaded yet (Commercials → HS codes).</div>;
  return <div className="hs-check">{!r.loaded && <div className="muted small">The Dubai Customs HS code list is not loaded yet (Commercials → HS codes) — normal duty not checked.</div>}{r.results.map((x: any) => {
    const bad = !x.found || x.level === 'invalid' || x.controls.some((c: any) => c.action_type === 'P');
    const warn = x.controls.length > 0 || !x.codes.some((c: any) => c.status === 'Active');   // restricted, or not an active code
    return <div key={x.code || x.input} className={`hs-line ${bad ? 'hs-bad' : warn ? 'hs-warn' : 'hs-ok'}`}>
      <b>{x.input}</b> — {x.message}
      {!compact && x.level === 'code' && x.codes[0]?.description && <div className="muted">{x.codes[0].description}</div>}
      {!compact && x.level === 'heading' && x.codes.length > 0 && <div className="muted">{x.codes.slice(0, 4).map((c: any) => `${c.code} ${c.description ?? ''}${c.status !== 'Active' ? ' (in active)' : ` · ${c.duty_pct}%`}`).join(' · ')}{x.more > 0 ? ` · +${x.more} more` : ''}</div>}
      {x.controls.slice(0, compact ? 1 : 3).map((c: any, i: number) => <div key={i}>{c.action_type === 'P' ? (c.fully_prohibited ? '⛔ Prohibited' : '⛔ Prohibited (conditions)') : '⚠ Restricted'}
        {c.authority ? ` — ${c.authority}` : ''}{c.remarks ? ` · ${c.remarks}` : ''}{x.level === 'heading' ? ` (${c.code})` : ''}</div>)}
      {/* 12 Dec: trade agreements (CEPA) — the rate today; on an enquiry only the agreement with the origin country */}
      {(x.agreements ?? []).filter((a: any) => !origin || a.partner_country === origin).map((a: any) => <Agreement key={a.agreement} a={a} mine={!!origin} heading={x.level === 'heading'} />)}
    </div>;
  })}</div>;
}

const pct = (v: string) => (/^\d/.test(String(v)) ? `${v}%` : v);
function Agreement({ a, mine, heading }: { a: any; mine: boolean; heading: boolean }) {
  const from = a.direction === 'from_uae' ? `UAE goods into ${a.partner_name ?? a.partner_country}` : `goods from ${a.partner_name ?? a.partner_country}`;
  const now = heading && a.codes > 1 ? (a.low === a.high ? pct(a.low) : `${pct(a.low)}–${pct(a.high)}`) : pct(a.rate);
  const open = /^\d/.test(String(a.rate)) && a.category !== 'F';
  return <div className={mine ? 'hs-cepa hs-cepa-mine' : 'hs-cepa'}>
    🤝 <b>{a.agreement}</b> ({from}): <b>{now}</b>{heading && a.codes > 1 ? ` across ${a.codes} codes` : ''} now
    {!heading && a.base && /^\d/.test(String(a.base)) && a.base !== a.rate ? ` instead of ${pct(a.base)}` : ''}
    {!heading && a.next ? ` · ${a.next}` : ''}
    {!heading && <span className="muted"> · category {a.category}{a.meaning ? ` — ${a.meaning}` : ''}</span>}
    {open && <span className="muted"> · needs a CEPA certificate of origin</span>}
  </div>;
}

/**
 * 4 Dec (point 6): find the HS code from the product description. The closest codes with how sure the AI is; nothing is
 * chosen by itself — "Use" adds the code (a code can still be typed by hand).
 */
export function HsFind({ onPick, initial = '' }: { onPick?: (code: string) => void; initial?: string }) {
  const [text, setText] = useState(initial);
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const find = async () => {
    setBusy(true); setErr('');
    try { setR(await api(`/api/hs-codes?find=${encodeURIComponent(text)}`)); } catch (e: any) { setErr(e.message); setR(null); }
    setBusy(false);
  };
  const COL: Record<string, string> = { high: '#22543D', medium: '#B7791F', low: '#9B2C2C' };
  return <div className="hs-find" style={{ marginTop: 6 }}>
    <div style={{ display: 'flex', gap: 6 }}>
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Or describe the product, e.g. epoxy grout in pails"
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (text.trim().length >= 3) find(); } }} aria-label="Product description for the HS code" />
      <button type="button" className={`btn small${busy ? ' is-busy' : ''}`} disabled={text.trim().length < 3 || busy} onClick={find}>Find HS code</button></div>
    {err && <div className="msg err small">{err}</div>}
    {r && !r.loaded && <div className="muted small">The HS code list is not loaded yet (Commercials → HS codes).</div>}
    {r?.loaded && (r.results.length === 0 ? <div className="muted small">No match in our HS code list — type the code by hand.</div> : <>
      {r.ambiguous && <div className="small flag" style={{ display: 'block', margin: '4px 0' }}>Not certain — check the codes{r.unclear ? `: ${r.unclear}` : ''}. Nothing is filled in until you choose.</div>}
      <table className="t compact small" style={{ marginTop: 4 }}><tbody>{r.results.map((x: any) => <tr key={x.code}>
        <td><b>{x.code}</b></td><td>{x.description}{x.why && <div className="muted">{x.why}</div>}{x.status !== 'Active' && <div className="flag">In active code</div>}</td>
        <td className="num">{x.duty_pct ?? '—'}%</td>
        <td><span className="badge" style={{ background: COL[x.confidence] }} title="How sure the AI is">{x.confidence === 'high' ? 'Likely' : x.confidence === 'medium' ? 'Possible' : 'Unsure'}</span></td>
        <td>{onPick && <button type="button" className="btn small" onClick={() => onPick(x.code)}>Use</button>}</td></tr>)}</tbody></table></>)}
  </div>;
}
