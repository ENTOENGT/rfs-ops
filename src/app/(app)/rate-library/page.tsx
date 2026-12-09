'use client';
/** 9 Dec: every agent rate received, by port (POL → POD) — only for users given the agent rate library. */
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { api, fmtDate, fmtMoney } from '@/components/api';
import { useMe } from '@/components/Shell';
import { MODES, label } from '@/lib/jobfileRules';

export default function RateLibrary() {
  const { can, lk } = useMe();
  const [f, setF] = useState<Record<string, string>>({ show: 'valid' });
  const [d, setD] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const allowed = can('rates.library');
  useEffect(() => {
    if (!allowed) return;
    const t = setTimeout(() => api(`/api/rate-library?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`).then((x) => { setD(x); setErr(''); }).catch((e) => setErr(e.message)), 250);
    return () => clearTimeout(t);
  }, [f, allowed]);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  if (!allowed) return <div className="page"><h1>Agent rates by port</h1><p className="msg err">Only users given the agent rate library can open it. Ask the Super Admin.</p></div>;
  const groups: [string, any[]][] = [];
  for (const r of d?.rows ?? []) {
    const k = `${r.pol} → ${r.pod}${r.mode ? ` · ${label(MODES, r.mode)}` : ''}`;
    if (groups[groups.length - 1]?.[0] !== k) groups.push([k, []]);
    groups[groups.length - 1][1].push(r);
  }
  return (
    <div className="page">
      <div className="page-head"><h1>Agent rates by port</h1></div>
      <p className="muted small" style={{ marginTop: -6 }}>Every agent rate received on any enquiry is kept here by itself, grouped by port of loading and discharge. Cheapest first.</p>
      {err && <div className="msg err">{err}</div>}
      <div className="panel" style={{ marginBottom: 12 }}><div className="grid g4">
        <label className="f"><span>POL</span><input value={f.pol ?? ''} onChange={set('pol')} placeholder="e.g. Shanghai, CNSHA" /></label>
        <label className="f"><span>POD</span><input value={f.pod ?? ''} onChange={set('pod')} placeholder="e.g. Jebel Ali, AEJEA" /></label>
        <label className="f"><span>Mode</span><select value={f.mode ?? ''} onChange={set('mode')}><option value="">All</option>
          {MODES.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <label className="f"><span>Import / export</span><select value={f.direction ?? ''} onChange={set('direction')}><option value="">All</option>
          <option value="import">Import</option><option value="export">Export</option><option value="cross_trade">Cross trade</option></select></label>
        <label className="f"><span>Agent</span><select value={f.vendor_id ?? ''} onChange={set('vendor_id')}><option value="">All</option>
          {lk.vendors?.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
        <label className="f"><span>Search</span><input value={f.q ?? ''} onChange={set('q')} placeholder="Carrier, routing, VR no., enquiry" /></label>
        <label className="f"><span>Show</span><select value={f.show} onChange={set('show')}>
          <option value="valid">Valid rates only</option><option value="all">All rates (expired too)</option><option value="history">All, with earlier revised rates</option></select></label>
      </div></div>
      {!d ? <p className="muted">Loading…</p> : !d.rows.length ? <p className="muted">No agent rates match.</p> : <>
        <div className="panel"><h2 style={{ marginTop: 0 }}>Ports ({d.ports.length})</h2>
          <table className="t compact"><thead><tr><th>POL</th><th>POD</th><th>Mode</th><th className="num">Rates</th><th className="num">Agents</th><th>Cheapest valid</th></tr></thead>
            <tbody>{d.ports.map((g: any) => <tr key={`${g.pol}|${g.pod}|${g.mode}`} style={{ cursor: 'pointer' }} onClick={() => setF({ ...f, pol: g.pol, pod: g.pod, mode: g.mode ?? '' })}>
              <td>{g.pol}</td><td>{g.pod}</td><td>{g.mode ? label(MODES, g.mode) : '—'}</td><td className="num">{g.rates}</td><td className="num">{g.agents}</td>
              <td>{Object.entries(g.cheapest).map(([c, v]) => fmtMoney(String(v), c)).join(' · ') || '—'}</td></tr>)}</tbody></table></div>
        {groups.map(([k, rs]) => <div className="panel" key={k}><h2 style={{ marginTop: 0 }}>{k}</h2>
          <div style={{ overflowX: 'auto' }}><table className="t compact"><thead><tr><th>Agent</th><th>Carrier</th><th>Routing</th><th className="num">Transit</th><th className="num">Free days</th>
            <th className="num">Rate</th><th>Valid until</th><th>Received</th><th>Request</th><th>Enquiry</th></tr></thead>
            <tbody>{rs.map((r: any) => { const key = `${r.request_id}:${r.rate_version}:${r.earlier}`;
              const expired = r.rate_valid_until && new Date(r.rate_valid_until) < new Date(new Date().toDateString());
              return <Fragment key={key}><tr className={r.earlier || expired ? 'muted' : undefined}>
                <td>{r.vendor_name}</td><td>{r.carrier || '—'}</td><td>{r.routing || '—'}</td>
                <td className="num">{r.transit_days != null ? `${r.transit_days} d` : '—'}</td><td className="num">{r.free_days ?? '—'}</td>
                <td className="num"><b>{fmtMoney(String(r.quoted_cost), r.currency)}</b>{r.charges?.length > 0 && <> <button className="btn small" onClick={() => setOpen(open === key ? null : key)}>{open === key ? 'Hide' : 'Split-up'}</button></>}</td>
                <td>{r.rate_valid_until ? fmtDate(r.rate_valid_until) : '—'}{expired && ' (expired)'}</td><td>{fmtDate(r.received_at)}{r.earlier && <div className="small">Earlier rate (v{r.rate_version}, revised)</div>}</td>
                <td><Link href={`/vendor-requests/${r.request_id}`}>{r.request_no}</Link></td>
                <td>{r.job_file_id ? <Link href={`/job-files/${r.job_file_id}`}>{r.enquiry ?? 'Open'}</Link> : '—'}</td></tr>
                {open === key && <tr><td colSpan={10}><table className="t compact small"><tbody>{r.charges.map((c: any, i: number) => <tr key={i}>
                  <td>{c.description}</td><td>{c.basis ?? ''}</td><td className="num">{Number(c.quantity) !== 1 ? `${c.quantity} × ${fmtMoney(String(c.amount), c.currency)}` : ''}</td>
                  <td className="num">{fmtMoney(String(Number(c.amount) * Number(c.quantity)), c.currency)}</td></tr>)}</tbody></table>
                  {(r.inclusions || r.exclusions) && <div className="small muted">{r.inclusions && <>Includes: {r.inclusions}. </>}{r.exclusions && <>Excludes: {r.exclusions}.</>}</div>}</td></tr>}
              </Fragment>; })}</tbody></table></div></div>)}
      </>}
    </div>
  );
}
