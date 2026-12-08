'use client';
import { useEffect, useState } from 'react';
import { api } from './api';
import { ModalX } from './ModalX';

/** 7 Dec (point 3): Settings → Cargo size limits. The figures the CRM checks cargo sizes against; each row says its source and
 *  when it was last checked. Airline rows are added by your team from the airline's own figures — nothing is assumed. */
const KINDS: [string, string][] = [['container', 'Container (FCL)'], ['lcl', 'Shared container (LCL)'], ['air', 'Aircraft (AIR)']];
const NUMS: [string, string][] = [['inner_length_cm', 'Length cm'], ['inner_width_cm', 'Width cm'], ['inner_height_cm', 'Height cm'], ['door_width_cm', 'Door width cm'],
  ['door_height_cm', 'Door height cm'], ['capacity_cbm', 'Capacity CBM'], ['max_piece_kg', 'Max kg a piece'], ['max_payload_kg', 'Max payload kg']];
const size = (r: any) => `${Number(r.inner_length_cm)} × ${Number(r.inner_width_cm)} × ${Number(r.inner_height_cm)} cm${r.door_width_cm ? ` · door ${Number(r.door_width_cm)} × ${Number(r.door_height_cm)}` : ''}${r.max_piece_kg ? ` · ${Number(r.max_piece_kg).toLocaleString()} kg a piece` : ''}`;

export function CargoLimits({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [err, setErr] = useState('');
  const load = () => api('/api/settings/cargo-limits').then((r) => setRows(r.limits)).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const save = async () => { setErr(''); try { await api('/api/settings/cargo-limits', { body: edit }); setEdit(null); load(); } catch (e: any) { setErr(e.message); } };
  const set = (k: string) => (e: any) => setEdit({ ...edit, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return <div className="panel">
    <div className="page-head" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>Cargo size limits</h2><span className="spacer" />
      {canEdit && <button className="btn" onClick={() => setEdit({ kind: 'air', code: '', name: '', is_active: true })}>Add a limit</button>}</div>
    <p className="muted small" style={{ marginTop: 0 }}>The enquiry checks each cargo line against these and warns when a piece looks wrong or does not fit — it never changes the
      customer's sizes. Rows marked <b>not verified</b> are typical published figures: check them against your carriers' spec sheets and set the date. For an airline, add a row with
      the airline's name and its own figures; without one, the general aircraft limits are used.</p>
    {err && !edit && <div className="msg err">{err}</div>}
    <div className="table-wrap"><table className="t"><thead><tr><th>Type</th><th>Code</th><th>Name</th><th>Sizes</th><th>Source</th><th>Verified</th><th /></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id} style={r.is_active ? undefined : { opacity: 0.5 }}>
        <td>{KINDS.find(([k]) => k === r.kind)?.[1]}</td><td><b>{r.code}</b>{r.airline && <div className="muted small">{r.airline}</div>}</td><td>{r.name}</td>
        <td className="small">{size(r)}</td><td className="small">{r.source ?? '—'}</td>
        <td className="small">{r.verified_on ? String(r.verified_on).slice(0, 10) : <span className="flag">not verified</span>}</td>
        <td>{canEdit && <button className="btn small" onClick={() => setEdit({ ...r, verified_on: r.verified_on ? String(r.verified_on).slice(0, 10) : '' })}>Edit</button>}</td></tr>)}</tbody></table></div>
    {edit && <div className="modal-bg"><div className="modal" role="dialog" aria-label="Cargo size limit"><ModalX onClose={() => setEdit(null)} />
      <h2>{edit.id ? `Edit ${edit.code}` : 'Add a size limit'}</h2>
      {err && <div className="msg err">{err}</div>}
      <div className="grid g2">
        <label className="f"><span>Type</span><select value={edit.kind} onChange={set('kind')}>{KINDS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <label className="f"><span>Code</span><input value={edit.code ?? ''} onChange={set('code')} placeholder="40HC, LOWER_DECK, B777F…" /></label>
        <label className="f"><span>Name</span><input value={edit.name ?? ''} onChange={set('name')} /></label>
        {edit.kind === 'air' && <label className="f"><span>Airline (empty = general limit)</span><input value={edit.airline ?? ''} onChange={set('airline')} placeholder="Emirates SkyCargo" /></label>}
        {NUMS.filter(([k]) => edit.kind === 'container' || !/door|payload|capacity/.test(k)).map(([k, n]) =>
          <label key={k} className="f"><span>{n}</span><input type="number" min={0} step="0.1" value={edit[k] ?? ''} onChange={set(k)} /></label>)}
        <label className="f"><span>Source</span><input value={edit.source ?? ''} onChange={set('source')} placeholder="e.g. Maersk container spec sheet, Jan 2026" /></label>
        <label className="f"><span>Verified on</span><input type="date" value={edit.verified_on ?? ''} onChange={set('verified_on')} /></label>
        <label className="f"><span>Note</span><input value={edit.note ?? ''} onChange={set('note')} /></label>
        <label className="check"><input type="checkbox" checked={edit.is_active !== false} onChange={set('is_active')} /> In use</label>
      </div>
      <div className="form-actions"><button className="btn primary" onClick={save}>Save</button></div>
    </div></div>}
  </div>;
}
