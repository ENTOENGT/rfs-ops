'use client';
/** 10 Dec: a Salesman's customers split between his Coordinators — tick many, give them to one Coordinator. */
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/components/api';

export default function CustomerSplit() {
  const [d, setD] = useState<any>(null);
  const [sid, setSid] = useState('');
  const [find, setFind] = useState('');
  const [show, setShow] = useState('');
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [to, setTo] = useState('');
  const [msg, setMsg] = useState<[string, string] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/api/customer-split${sid ? `?salesman_id=${sid}` : ''}`).then((x: any) => { setD(x); setTicked(new Set()); }).catch((e) => setMsg(['err', e.message]));
  }, [sid]);
  const rows = useMemo(() => (d?.customers ?? []).filter((c: any) =>
    (!find || `${c.name} ${c.code ?? ''}`.toLowerCase().includes(find.toLowerCase())) && (!show || (show === 'none' ? !c.coordinator_id : c.coordinator_id === show))), [d, find, show]);
  const give = async (ids: string[], coordinatorId: string) => {
    setBusy(true); setMsg(null);
    try {
      setD(await api('/api/customer-split', { method: 'POST', body: { salesman_id: d.salesman_id, coordinator_id: coordinatorId, customer_ids: ids } }));
      setTicked(new Set());
      setMsg(['ok', `${ids.length} customer${ids.length === 1 ? '' : 's'} given to ${d.coordinators.find((k: any) => k.id === coordinatorId)?.name}. New enquiries for them go to that Coordinator.`]);
    } catch (e: any) { setMsg(['err', e.message]); }
    setBusy(false);
  };
  if (!d) return <div className="page"><h1>Split customers</h1>{msg ? <div className={`msg ${msg[0]}`}>{msg[1]}</div> : <p className="muted">Loading…</p>}</div>;
  const all = rows.length > 0 && rows.every((c: any) => ticked.has(c.id));
  const none = d.customers.filter((c: any) => !c.coordinator_id).length;
  return (
    <div className="page">
      <div className="page-head"><h1>Split customers</h1></div>
      <p className="muted small" style={{ marginTop: -6 }}>Each customer belongs to one of the Salesman's Coordinators — new enquiries for it go to that Coordinator, and only that Coordinator sees it.
        A Coordinator on leave: open the customer → Contacts → Change → "The Coordinator is away".</p>
      {msg && <div className={`msg ${msg[0]}`}>{msg[1]}</div>}
      <div className="panel" style={{ marginBottom: 12 }}><div className="grid g4">
        {d.salesmen.length > 0 && <label className="f"><span>Salesman</span><select value={d.salesman_id ?? ''} onChange={(e) => setSid(e.target.value)}>
          {d.salesmen.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        <label className="f"><span>Search</span><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Customer name or code" /></label>
        <label className="f"><span>Show</span><select value={show} onChange={(e) => setShow(e.target.value)}><option value="">All customers ({d.customers.length})</option>
          {d.coordinators.map((k: any) => <option key={k.id} value={k.id}>{k.name} ({k.customers})</option>)}
          {none > 0 && <option value="none">Not split yet ({none})</option>}</select></label>
      </div></div>
      {!d.salesman_id ? <p className="muted">No Salesman to show.</p>
      : !d.coordinators.length ? <p className="msg warn">This Salesman has no Coordinator yet. Ask the Commercials Manager (Users → the Salesman → Coordinators).</p>
      : <div className="panel">
        {/* 10 Dec: a Coordinator sees only their own customers — unless the Salesman lets them see all */}
        {d.only_mine && <p className="muted small" style={{ marginTop: 0 }}>You see only the customers given to you.</p>}
        {d.can_edit && <div className="small" style={{ display: 'flex', gap: '4px 18px', flexWrap: 'wrap', marginBottom: 10 }}>
          <span className="muted">Who sees what:</span>
          {d.coordinators.map((k: any) => <label key={k.id} className="check" style={{ fontWeight: 400 }}>
            <input type="checkbox" checked={!!k.sees_all} disabled={busy} onChange={async (e) => {
              setBusy(true); setMsg(null);
              try { setD(await api('/api/customer-split', { method: 'POST', body: { what: 'sees_all', salesman_id: d.salesman_id, coordinator_id: k.id, sees_all: e.target.checked } })); }
              catch (er: any) { setMsg(['err', er.message]); }
              setBusy(false);
            }} /> {k.name} sees all customers</label>)}
          <span className="muted">(not ticked: only their own)</span></div>}
        {d.can_edit && <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
          <b>{ticked.size} ticked</b><span>→ give to</span>
          <select value={to} onChange={(e) => setTo(e.target.value)} style={{ width: "auto", minWidth: 220 }}><option value="">Choose Coordinator</option>
            {d.coordinators.map((k: any) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
          <button className="btn primary" disabled={busy || !to || !ticked.size} onClick={() => give([...ticked], to)}>Give</button>
        </div>}
        <div style={{ overflowX: 'auto' }}><table className="t compact"><thead><tr>
          {d.can_edit && <th style={{ width: 30 }}><input type="checkbox" aria-label="Tick all shown" checked={all} onChange={() => setTicked(all ? new Set() : new Set(rows.map((c: any) => c.id)))} /></th>}
          <th>Customer</th><th>Coordinator</th><th>Covered now by</th><th className="num">Open enquiries</th></tr></thead>
          <tbody>{rows.map((c: any) => <tr key={c.id}>
            {d.can_edit && <td><input type="checkbox" aria-label={`Tick ${c.name}`} checked={ticked.has(c.id)} onChange={() => { const n = new Set(ticked); n.has(c.id) ? n.delete(c.id) : n.add(c.id); setTicked(n); }} /></td>}
            <td>{c.name}{c.code && <span className="muted small"> · {c.code}</span>}</td>
            <td>{d.can_edit ? <select value={c.coordinator_id ?? ''} disabled={busy} onChange={(e) => e.target.value && give([c.id], e.target.value)}>
                {!c.coordinator_id && <option value="">Not split yet</option>}
                {d.coordinators.map((k: any) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
              : c.coordinator_name ?? <span className="muted">Not split yet</span>}</td>
            <td>{c.cover_name ? `${c.cover_name} until ${c.cover_until}` : '—'}</td>
            <td className="num">{c.open_files || ''}</td></tr>)}
          {!rows.length && <tr><td colSpan={5} className="muted">No customers match.</td></tr>}</tbody></table></div>
      </div>}
    </div>
  );
}
