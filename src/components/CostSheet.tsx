'use client';
import { CURRENCY_CODES } from '@/lib/currency';
import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '@/components/api';
import { uploadToShipment } from '@/components/CommercialPanels';

/**
 * Points 22 / 23 (1 Dec): the shipment's cost and selling sheet. The agreed cost (from the accepted quotation), extra costs (with
 * reason, proof and approval) and what is billed to the customer are kept apart. "Submit to Accounts" sends one complete sheet.
 */
const AED = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `AED ${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const blank = { department: 'operations', description: '', amount: '', currency: 'AED', exchange_rate: '', reason: '', recoverable: false, sell_amount: '' };

export function CostSheet({ fileId }: { fileId: string }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [open, setOpen] = useState(false);
  const [n, setN] = useState<any>(blank);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api(`/api/job-files/${fileId}/costs`).then(setD).catch((e) => setErr(e.status === 403 ? '' : e.message));
  useEffect(() => { load(); }, [fileId]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return err ? <div className="msg err">{err}</div> : null;
  const s = d.now;
  const go = async (b: any, done: string) => {
    setErr(''); setOk('');
    try { setD(await api(`/api/job-files/${fileId}/costs`, { body: b })); setOk(done); return true; } catch (e: any) { setErr(e.message); return false; }
  };
  const add = async () => {
    setBusy(true);
    try {
      const document_id = file ? await uploadToShipment(fileId, file, 'other', `Proof: ${n.description}`) : null;
      if (await go({ action: 'add', ...n, document_id }, 'Extra cost added — waiting for approval')) { setN(blank); setFile(null); setOpen(false); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const ask = (t: string) => prompt(t);
  const latest = d.sheets[0];
  const dep = (k: string) => d.departments.find(([x]: string[]) => x === k)?.[1] ?? k;
  return (
    <div className="panel" role="region" aria-label="Cost sheet"><h2 style={{ marginTop: 0 }}>Cost and selling sheet</h2>
      {err && <div className="msg err small">{err}</div>}{ok && <div className="msg ok small">{ok}</div>}
      {latest && <p className="small" style={{ marginTop: 0 }}>Accounts: <b>v{latest.version} {latest.status}</b> · sent {fmtDateTime(latest.submitted_at)} by {latest.submitted_by_name}
        {latest.decided_at && <> · {latest.status} {fmtDateTime(latest.decided_at)} by {latest.decided_by_name}</>}{latest.note && <> — {latest.note}</>}
        {d.locked && <span className="muted"> · the costs are locked</span>}</p>}

      <div className="grid g2" style={{ alignItems: 'start' }}>
        <table className="t compact"><tbody>
          {d.departments.map(([k, name]: string[]) => <tr key={k}><td>{name}</td><td className="num">{AED(s.totals.by_department[k])}</td></tr>)}
          <tr><td><b>Total actual cost</b></td><td className="num"><b>{AED(s.totals.actual_cost)}</b></td></tr>
          <tr><td className="muted">of which agreed (quotation {s.quotation?.quote_no ?? '—'})</td><td className="num muted">{AED(s.original.total)}</td></tr>
          <tr><td className="muted">of which extra (approved)</td><td className="num muted">{AED(s.additional.approved_total)}</td></tr>
          {s.additional.pending_total > 0 && <tr><td className="muted">extra waiting for approval (not counted)</td><td className="num muted">{AED(s.additional.pending_total)}</td></tr>}
        </tbody></table>
        <table className="t compact"><tbody>
          <tr><td>Original quoted selling</td><td className="num">{AED(s.selling.original_quoted)}</td></tr>
          {s.selling.revised && <tr><td>Confirmed revised selling</td><td className="num">{AED(s.selling.confirmed)}</td></tr>}
          <tr><td>Extra charges approved by the customer</td><td className="num">{AED(s.selling.additional_approved)}</td></tr>
          <tr><td><b>Final selling</b></td><td className="num"><b>{AED(s.selling.final)}</b></td></tr>
          <tr><td className="muted">VAT {s.selling.vat_pct}% (Accounts confirm) · payable</td><td className="num muted">{AED(s.selling.vat)} · {AED(s.selling.payable)}</td></tr>
          <tr><td><b>Gross profit</b></td><td className="num"><b style={{ color: s.totals.gross_profit < 0 ? '#9B2C2C' : '#22543D' }}>{AED(s.totals.gross_profit)} ({s.totals.margin_pct ?? '—'}%)</b></td></tr>
        </tbody></table>
      </div>

      <h3>Agreed costs (from the quotation — never changed here)</h3>
      <table className="t compact"><thead><tr><th>Charge</th><th>Department</th><th className="num">Agreed</th><th className="num">AED</th></tr></thead>
        <tbody>{s.original.lines.map((l: any, i: number) => <tr key={i}><td>{l.description}</td><td>{dep(l.department)}</td><td className="num">{l.original}</td><td className="num">{AED(l.amount)}</td></tr>)}</tbody></table>

      <h3>Extra costs</h3>
      {s.additional.lines.length === 0 ? <p className="muted small">None.</p> : <table className="t compact"><thead><tr><th>Charge</th><th>Department</th><th className="num">Amount</th><th>Reason / proof</th><th>Status</th><th>Customer</th><th /></tr></thead>
        <tbody>{s.additional.lines.map((l: any) => <tr key={l.id}><td>{l.description}<div className="muted">{l.by}</div></td><td>{dep(l.department)}</td>
          <td className="num">{l.original}<div className="muted">{AED(l.amount)}</div></td>
          <td className="small">{l.reason}{l.document_id ? <div><a href={`/api/jf-files/${l.document_id}`} target="_blank" rel="noreferrer">{l.document}</a></div> : !String(l.id).startsWith('inv-') && <div className="flag">no proof</div>}</td>
          <td className="small">{l.status}{l.decided_by && <div className="muted">{l.decided_by}{l.decision_note && ` — ${l.decision_note}`}</div>}</td>
          <td className="small">{l.recoverable ? <>{AED(l.sell_amount)} · {l.customer_status}</> : 'Not billed'}</td>
          <td className="small" style={{ whiteSpace: 'nowrap' }}>{!d.locked && !String(l.id).startsWith('inv-') && <>
            {l.status === 'pending' && d.can.approve && <><button className="linkish" onClick={() => go({ action: 'approve', id: l.id }, 'Approved')}>Approve</button> · <button className="linkish" onClick={() => { const note = ask('Why rejected?'); if (note) go({ action: 'reject', id: l.id, note }, 'Rejected'); }}>Reject</button></>}
            {l.recoverable && l.status === 'approved' && l.customer_status === 'pending' && <> <button className="linkish" onClick={() => { const note = ask('How did the customer approve? (their email, date)'); if (note) go({ action: 'customer', id: l.id, answer: 'approved', note }, 'Customer approval saved'); }}>Customer OK</button> · <button className="linkish" onClick={() => { const note = ask('How did the customer decline?'); if (note) go({ action: 'customer', id: l.id, answer: 'declined', note }, 'Saved'); }}>Declined</button></>}
            {l.status === 'pending' && <> · <button className="linkish" onClick={() => go({ action: 'remove', id: l.id }, 'Removed')}>Remove</button></>}</>}</td></tr>)}</tbody></table>}
      {d.can.add && !open && <button className="btn small" onClick={() => setOpen(true)}>+ Add an extra cost</button>}
      {open && <div className="grid g4" style={{ alignItems: 'end', marginTop: 6 }}>
        <label className="f"><span>Department *</span><select value={n.department} onChange={(e) => setN({ ...n, department: e.target.value })}>{d.departments.map(([k, name]: string[]) => <option key={k} value={k}>{name}</option>)}</select></label>
        <label className="f span2"><span>Charge *</span><input value={n.description} onChange={(e) => setN({ ...n, description: e.target.value })} placeholder="e.g. Waiting charges at port" /></label>
        <label className="f"><span>Amount *</span><input type="number" value={n.amount} onChange={(e) => setN({ ...n, amount: e.target.value })} /></label>
        <label className="f"><span>Currency</span><select value={n.currency} onChange={(e) => setN({ ...n, currency: e.target.value })}>{CURRENCY_CODES.map((c) => <option key={c}>{c}</option>)}</select></label>
        {n.currency !== 'AED' && <label className="f"><span>Rate to AED (empty = Settings)</span><input type="number" value={n.exchange_rate} onChange={(e) => setN({ ...n, exchange_rate: e.target.value })} /></label>}
        <label className="f span2"><span>Reason *</span><input value={n.reason} onChange={(e) => setN({ ...n, reason: e.target.value })} /></label>
        <label className="f span2"><span>Proof (invoice / vendor confirmation)</span><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" style={{ width: 'auto' }} checked={n.recoverable} onChange={(e) => setN({ ...n, recoverable: e.target.checked })} /> Bill it to the customer (needs their approval)</label>
        {n.recoverable && <label className="f"><span>Billed to customer (AED) *</span><input type="number" value={n.sell_amount} onChange={(e) => setN({ ...n, sell_amount: e.target.value })} /></label>}
        <div style={{ display: 'flex', gap: 6 }}><button className="btn small primary" disabled={busy} onClick={add}>Add</button><button className="btn small" onClick={() => setOpen(false)}>Cancel</button></div>
      </div>}

      <div style={{ marginTop: 12, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {d.can.submit && <button className="btn primary" disabled={s.problems.length > 0} title={s.problems.join('\n')} onClick={() => go({ action: 'submit' }, 'Sent to Accounts')}>Submit to Accounts</button>}
        {d.can.accounts && latest?.status === 'submitted' && <>
          <button className="btn small primary" onClick={() => { const vat = prompt('VAT % for this shipment (0 for zero-rated):', String(s.selling.vat_pct)); if (vat !== null) go({ action: 'accounts_approve', vat_pct: vat }, 'Approved — the costs are locked'); }}>Approve</button>
          <button className="btn small" onClick={() => { const note = ask('Why returned? (it goes back to the team)'); if (note) go({ action: 'accounts_return', note }, 'Returned'); }}>Return for clarification</button>
          <button className="btn small" onClick={() => { const note = ask('Why rejected?'); if (note) go({ action: 'accounts_reject', note }, 'Rejected'); }}>Reject</button></>}
        {d.can.accounts && latest?.status === 'approved' && <button className="btn small" onClick={() => { const note = ask('Why reopen it for a revision?'); if (note) go({ action: 'accounts_reopen', note }, 'Reopened'); }}>Reopen for a revision</button>}
      </div>
      {d.can.submit && s.problems.length > 0 && <div className="msg warn small" style={{ marginTop: 6 }}><b>Before it goes to Accounts:</b><ul style={{ margin: '2px 0', paddingLeft: 18 }}>{s.problems.map((p: string, i: number) => <li key={i}>{p}</li>)}</ul></div>}
    </div>
  );
}
