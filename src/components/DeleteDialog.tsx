'use client';
import { useEffect, useState } from 'react';
import { api } from './api';
import { ModalX } from './ModalX';

/**
 * 8 Dec (point 5), Superadmin only: delete an enquiry or a quotation. Shows what it is and what goes with it, then asks for a
 * reason and the reference typed again (the second confirmation). Nothing is erased — it can be restored in Settings.
 */
export function DeleteDialog({ kind, id, onDone, onClose }: { kind: 'enquiry' | 'quotation'; id: string; onDone: () => void; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api(`/api/admin/deleted?kind=${kind}&id=${id}`).then(setD).catch((e) => setErr(e.message)); }, [kind, id]);
  const go = async () => {
    setBusy(true); setErr('');
    try { await api('/api/admin/deleted', { body: { action: 'delete', kind, id, reason, confirm: typed } }); onDone(); }
    catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const ready = d && !d.blockers.length && reason.trim().length >= 5 && typed.trim().toUpperCase() === String(d.reference).toUpperCase();
  return <div className="modal-bg"><div className="modal" role="dialog" aria-label={`Delete ${kind}`} style={{ maxWidth: 560 }}>
    <ModalX onClose={onClose} />
    <h2>Delete {kind === 'enquiry' ? 'enquiry' : 'quotation'}{d ? ` ${d.reference}` : ''}</h2>
    {err && <div className="msg err">{err}</div>}
    {!d ? !err && <p className="muted">Checking what is linked to it…</p> : <>
      <p style={{ margin: '0 0 8px' }}><b>{d.reference}</b> — {d.description}</p>
      {d.blockers.length > 0
        ? <div className="msg err"><b>It can't be deleted:</b><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.blockers.map((b: string, i: number) => <li key={i}>{b}</li>)}</ul></div>
        : <>
          <div className="msg warn small"><b>What happens:</b><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.effects.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>
          <label className="f"><span>Why is it deleted?</span><textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Created twice by mistake" /></label>
          <label className="f"><span>Type <b>{d.reference}</b> to confirm</span><input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></label>
        </>}
    </>}
    <div className="actions"><button className="btn" onClick={onClose}>Back</button>
      {d && !d.blockers.length && <button className="btn danger" disabled={!ready || busy} onClick={go}>{busy ? 'Deleting…' : 'Delete'}</button>}</div>
  </div></div>;
}

/** Settings → Deleted enquiries and quotations: review and restore (Superadmin). */
export function DeletedRecords() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [msg, setMsg] = useState<{ t: string; m: string } | null>(null);
  const load = () => api('/api/admin/deleted').then((r) => setRows(r.rows)).catch((e) => setMsg({ t: 'err', m: e.message }));
  useEffect(() => { load(); }, []);
  const restore = async (r: any) => {
    if (!window.confirm(`Restore ${r.reference}? It shows again for everyone who could see it before.`)) return;
    try { await api('/api/admin/deleted', { body: { action: 'restore', kind: r.kind, id: r.id } }); setMsg({ t: 'ok', m: `${r.reference} restored` }); load(); }
    catch (e: any) { setMsg({ t: 'err', m: e.message }); }
  };
  return <div className="panel">
    <h2 style={{ marginTop: 0 }}>Deleted enquiries and quotations</h2>
    <p className="muted small" style={{ marginTop: 0 }}>Deleted records are only hidden: everything linked to them is kept. Restore brings them back as they were.</p>
    {msg && <div className={`msg ${msg.t}`}>{msg.m}</div>}
    {rows && !rows.length ? <p className="muted">Nothing deleted.</p> : <div className="table-wrap"><table className="t">
      <thead><tr><th>What</th><th>Reference</th><th>Customer</th><th>Deleted</th><th>By</th><th>Why</th><th /></tr></thead>
      <tbody>{(rows ?? []).map((r) => <tr key={`${r.kind}-${r.id}`}><td>{r.kind === 'enquiry' ? 'Enquiry' : 'Quotation'}</td><td><b>{r.reference}</b></td><td>{r.customer}</td>
        <td className="small">{new Date(r.deleted_at).toLocaleString('en-GB', { timeZone: 'Asia/Dubai' })}</td><td>{r.deleted_by}</td><td className="small">{r.delete_reason}</td>
        <td><button className="btn small" onClick={() => restore(r)}>Restore</button></td></tr>)}</tbody></table></div>}
  </div>;
}
