'use client';
import { useEffect, useState } from 'react';
import { api, fmtDateTime } from '@/components/api';
import { useMe } from '@/components/Shell';
import MasterPage from '@/components/MasterPage';
import { CURRENCIES } from '@/lib/currency';
import { DEFAULT_TRACKING, trackingText } from '@/lib/tracking';
import { ModalX } from '@/components/ModalX';
import { CargoLimits } from '@/components/CargoLimits';

const FIELDS: [string, string, string, string?][] = [
  ['company_name', 'Company name', 'text'],
  ['currency', 'Company currency', 'currency', 'Transport, PRO and warehouse amounts, and the default for new quotations'],
  ['fx_USD', '1 USD = ? AED', 'number', 'Exchange rates are used to bring an agent rate into the quotation currency. Leave blank to type the rate each time.'],
  ['fx_EUR', '1 EUR = ? AED', 'number'],
  ['fx_INR', '1 INR = ? AED', 'number'],
  ['fx_CNY', '1 CNY (yuan) = ? AED', 'number'],
  ['vat_rate', 'VAT rate (%)', 'number', 'Applies to jobs created after you change it'],
  ['job_number_prefix', 'Request No. prefix', 'text', 'Automatic Request No. — e.g. TR- gives TR-1001. The Job No. is typed by Operations.'],
  ['timezone', 'Timezone', 'text', 'Asia/Dubai'],
  ['expiry_warning_days', 'Warn about expiring documents (days)', 'number', 'Licence, visa, registration, insurance'],
  ['pod_reminder_hours', 'POD reminder after (hours)', 'number', 'Used when reminders arrive in Phase 7'],
  ['money_screens', 'Financials page and money reports', 'onoff', 'Off: the Financials page is hidden and reports drop revenue, VAT and profit (accounting stays in the ERP). Nothing is deleted.'],
  ['company_address', 'Company address (on quotations)', 'text'],
  ['company_phone', 'Company phone (on quotations)', 'text'],
  ['company_email', 'Company email (on quotations)', 'text'],
  ['customer_email_cc', 'Always CC on emails to customers', 'text', 'Optional, e.g. a shared mailbox (ops@…). Separate several with commas. The people handling each shipment are copied anyway.'],
  ['company_trn', 'Company TRN (on quotations)', 'text'],
  ['quote_vat_note', 'VAT note on quotations', 'text', 'Printed under the total on every quotation'],
  ['jobfile_docs_required_to_close', 'Job Files need their documents to close', 'onoff', 'On: every required document must be approved or marked not needed before a Job File closes'],
  ['quote_salesman_margin_pct', 'Quotations: approval below margin (%)', 'number', 'Below this margin a quotation needs approval (the Salesman, then a manager). At or above it — and not above the AED cap — no approval.'],
  ['quote_salesman_value_aed', 'Quotations: approval above (AED)', 'number', 'Above this total (in AED) a quotation needs approval (the Salesman, then a manager).'],
  ['quote_min_margin_pct', 'Quotations: target margin (%)', 'number', 'Shown as a warning on the quotation and kept when working out a negotiation. It does not send quotations for approval (the two settings above do).'],
  ['quote_validity_days', 'Quotations: rates valid for (days)', 'number', 'Default validity of a new quotation'],
];
const STAGE: Record<string, string> = { draft: 'Draft', open: 'Waiting', active: 'In progress', delivered: 'Delivered', closed: 'Closed', cancelled: 'Cancelled' };

const SIDE_NAMES: Record<string, string> = { admin: 'Administration', operations: 'Operations', commercial: 'Commercials', documentation: 'Documentation', transport: 'Transport', messenger: 'Messengers', finance: 'Finance', pro: 'PRO', warehouse: 'Warehouse' };
function Departments() {
  const { reloadLookups } = useMe();
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/api/settings/departments').then(setRows).catch((e) => setErr(e.message)); }, []);
  const save = async (body: any) => {
    try { setRows(await api('/api/settings/departments', { body })); setEdit(null); setErr(''); reloadLookups(); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="panel">
      <div className="page-head" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>Departments</h2><span className="spacer" />
        <button className="btn" onClick={() => setEdit({ name: '', side: 'operations' })}>Add department</button></div>
      <p className="muted small" style={{ marginTop: 0 }}>Each department belongs to a side. Operations departments see only their own jobs; Transport sees jobs from every department.</p>
      {err && <div className="msg err">{err}</div>}
      <div className="table-wrap"><table className="t">
        <thead><tr><th>Department</th><th>Side</th><th className="num">Active users</th><th>Status</th><th /></tr></thead>
        <tbody>{rows.map((d) => <tr key={d.id} style={d.is_active ? undefined : { opacity: 0.55 }}>
          <td><b>{d.name}</b></td><td>{SIDE_NAMES[d.side]}</td><td className="num">{d.users}</td><td>{d.is_active ? 'Active' : 'Switched off'}</td>
          <td style={{ textAlign: 'right' }}><button className="btn small" onClick={() => setEdit({ ...d })}>Edit</button></td></tr>)}</tbody>
      </table></div>
      {edit && <div className="modal-bg">
        <div className="modal" role="dialog" aria-label="Department"><ModalX onClose={() => setEdit(null)} />
          <h2>{edit.id ? `Edit ${edit.name}` : 'Add department'}</h2>
          <div className="grid g2">
            <label className="f"><span>Name</span><input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="f"><span>Side</span><select value={edit.side} disabled={edit.code === 'admin'} onChange={(e) => setEdit({ ...edit, side: e.target.value })}>
              {Object.entries(SIDE_NAMES).filter(([k]) => k !== 'admin' || edit.code === 'admin').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            {edit.id && edit.code !== 'admin' && <label className="f"><span>Active</span>
              <input type="checkbox" style={{ width: 'auto' }} checked={edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} /></label>}
          </div>
          <div className="actions"><button className="btn" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn primary" disabled={!edit.name.trim()} onClick={() => save(edit)}>Save</button></div>
        </div></div>}
    </div>
  );
}

const DIRS: [string, string][] = [['', 'Any direction'], ['import', 'Import'], ['export', 'Export'], ['cross_trade', 'Cross-trade'], ['domestic', 'Domestic']];
const MODEG: [string, string][] = [['', 'Any mode'], ['sea', 'Sea'], ['air', 'Air'], ['road', 'Road']];
const NEEDS: [string, string][] = [['', 'Always'], ['clearance', 'When clearance is needed'], ['transport', 'When transport is needed'], ['warehouse', 'When it goes to the warehouse']];
/** Which documents each kind of Job File needs (Freight + 3PL, migration 016). */
function DocRequirements() {
  const [rows, setRows] = useState<any[]>([]);
  const [f, setF] = useState<any>({ name: '', direction: '', mode_group: '', needs: '' });
  const [err, setErr] = useState('');
  const load = () => api('/api/settings/doc-requirements').then(setRows).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const save = async (body: any) => { setErr(''); try { setRows(await api('/api/settings/doc-requirements', { body })); return true; } catch (e: any) { setErr(e.message); return false; } };
  const lbl = (list: [string, string][], v: string | null) => list.find(([c]) => c === (v ?? ''))?.[1];
  return (
    <div className="panel"><h2>Required documents on Job Files</h2>
      <p className="muted small" style={{ marginTop: 0 }}>Each Job File gets a checklist from the rules that match its direction, mode and services.</p>
      {err && <div className="msg err">{err}</div>}
      <div className="table-wrap"><table className="t"><thead><tr><th>Document</th><th>Direction</th><th>Mode</th><th>When</th><th /></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id} style={r.is_active ? undefined : { opacity: 0.5 }}><td><b>{r.name}</b></td><td>{lbl(DIRS, r.direction)}</td>
          <td>{lbl(MODEG, r.mode_group)}</td><td>{lbl(NEEDS, r.needs)}</td>
          <td style={{ textAlign: 'right' }}><button className="btn small" onClick={() => save({ id: r.id, is_active: !r.is_active })}>{r.is_active ? 'Switch off' : 'Switch on'}</button></td></tr>)}</tbody></table></div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        <input style={{ flex: 2, minWidth: 180 }} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="New document, e.g. Phytosanitary certificate" />
        {([['direction', DIRS], ['mode_group', MODEG], ['needs', NEEDS]] as const).map(([k, list]) =>
          <select key={k} style={{ flex: 1, minWidth: 130 }} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{list.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>)}
        <button className="btn" disabled={!f.name.trim()} onClick={async () => { if (await save(f)) setF({ ...f, name: '' }); }}>Add</button>
      </div>
    </div>
  );
}

function StorageCheck() {
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); try { setR(await api('/api/storage-check', { body: {} })); } catch (e: any) { setR({ ok: false, steps: [{ step: 'Check', ok: false, detail: e.message }] }); } setBusy(false); };
  return (
    <div className="panel">
      <div className="page-head" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>File storage (POD & documents)</h2><span className="spacer" />
        <button className="btn" disabled={busy} onClick={run}>{busy ? 'Testing…' : 'Test file storage'}</button></div>
      <p className="muted small" style={{ marginTop: 0 }}>Uploads a tiny test file, reads it back and deletes it. Run this once after setting up storage.</p>
      {r && <div className={`msg ${r.ok ? 'ok' : 'err'}`}>
        <b>{r.ok ? 'File storage is working.' : 'File storage is not working yet.'}</b>
        <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{r.steps.map((s: any, i: number) => <li key={i}>{s.ok ? '✓' : '✕'} {s.step}{s.detail ? ` — ${s.detail}` : ''}</li>)}</ul>
      </div>}
    </div>
  );
}

/** Documents are kept for good; this only shows what the old 30-day rule did before it was switched off. */
function DocumentCleanup() {
  const [d, setD] = useState<any>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { api('/api/settings/document-cleanup').then(setD).catch((e) => setMsg(e.message)); }, []);
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>Documents</h2>
      <p className="muted small" style={{ marginTop: 0 }}>All documents are kept for good — nothing is deleted automatically.
        The old 30-day rule is switched off. Files it deleted before it was switched off cannot be brought back; their records stay on the job.</p>
      {msg && <div className="msg">{msg}</div>}
      {d && <>
        <p className="small">History of the old clean-up:</p>
        <div className="table-wrap"><table className="t">
          <thead><tr><th>Started</th><th>How</th><th>Deleted</th><th>Failed</th><th>Note</th></tr></thead>
          <tbody>{d.runs.map((r: any) => <tr key={r.id}><td>{fmtDateTime(r.started_at)}</td>
            <td>{({ schedule: 'Every hour', backup: 'Backup trigger', manual: 'Run now' } as any)[r.trigger] ?? r.trigger}</td>
            <td>{r.deleted}</td><td>{r.failed ? <span className="flag">{r.failed}</span> : 0}</td><td className="small">{r.error ?? (r.finished_at ? '' : 'Running…')}</td></tr>)}
            {d.runs.length === 0 && <tr><td colSpan={5} className="muted">It never deleted anything.</td></tr>}</tbody></table></div>
      </>}
    </div>
  );
}

export default function Settings() {
  const { can, reloadLookups } = useMe();
  const [data, setData] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState<{ t: string; m: string } | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const load = () => api('/api/settings').then((d) => { setData(d); setF(d.settings); });
  useEffect(() => { load(); }, []);
  if (!can('settings.manage')) return <div className="page"><div className="msg err">You don't have permission to change settings.</div></div>;
  if (!data) return <div className="page muted">Loading…</div>;
  const run = async (fn: () => Promise<any>, ok: string) => {
    try { const d = await fn(); setData(d); setF(d.settings); setMsg({ t: 'ok', m: ok }); setEdit(null); reloadLookups(); window.scrollTo(0, 0); }
    catch (e: any) { setMsg({ t: 'err', m: e.message }); window.scrollTo(0, 0); }
  };
  const next = (code: string) => data.transitions.filter((t: any) => t.from_code === code)
    .map((t: any) => data.statuses.find((s: any) => s.code === t.to_code)?.name).filter(Boolean).join(', ');
  return (
    <div className="page">
      <div className="page-head"><h1>Settings</h1></div>
      {msg && <div className={`msg ${msg.t}`}>{msg.m}</div>}
      <div className="panel">
        <h2>Company</h2>
        <div className="grid g3">
          {FIELDS.map(([k, label, type, hint]) => (
            <label className="f" key={k}><span>{label}</span>
              {type === 'onoff'
                ? <select value={String(f[k] ?? true)} onChange={(e) => setF({ ...f, [k]: e.target.value === 'true' })}><option value="true">On</option><option value="false">Off</option></select>
                : type === 'currency' ? <select value={f[k] ?? 'AED'} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{CURRENCIES.map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select>
                : <input type={type} step={type === 'number' && k.startsWith('fx_') ? 'any' : undefined} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}
              {hint && <span className="muted small" style={{ fontWeight: 400, marginTop: 3 }}>{hint}</span>}</label>))}
        </div>
        <div className="form-actions"><button className="btn primary" onClick={() => run(() => api('/api/settings', { method: 'PUT', body: f }), 'Settings saved')}>Save settings</button></div>
      </div>

      {/* 6 Dec: buying and selling rates, for imports and exports — blank uses the general rate above */}
      <div className="panel">
        <h2>Exchange rates — buying and selling</h2>
        <p className="muted small" style={{ marginTop: 0 }}>How many AED for 1 unit. <b>Buying</b> converts what we pay (agent and local-charge costs); <b>selling</b> converts what the customer pays
          (a charge shown in another currency, the all-in total). Exports and cross trade use the export rates; imports and others the import rates. Leave blank to use the general rate above.</p>
        <div className="table-wrap"><table className="t" style={{ maxWidth: 760 }}>
          <thead><tr><th>Currency</th><th className="num">Import · buying</th><th className="num">Import · selling</th><th className="num">Export · buying</th><th className="num">Export · selling</th></tr></thead>
          <tbody>{CURRENCIES.filter(([c]) => c !== 'AED').map(([c, n]) => <tr key={c}><td>1 {c} <span className="muted small">({n}, general {f[`fx_${c}`] || '—'})</span></td>
            {(['import_buy', 'import_sell', 'export_buy', 'export_sell'] as const).map((k) => <td key={k} className="num">
              <input type="number" step="any" style={{ width: 110, textAlign: 'right' }} placeholder={f[`fx_${c}`] ? String(f[`fx_${c}`]) : ''} aria-label={`${k.replace('_', ' ')} ${c}`}
                value={f[`fx_${k}_${c}`] ?? ''} onChange={(e) => setF({ ...f, [`fx_${k}_${c}`]: e.target.value })} /></td>)}</tr>)}</tbody>
        </table></div>
        <div className="form-actions"><button className="btn primary" onClick={() => run(() => api('/api/settings', { method: 'PUT',
          body: Object.fromEntries(Object.entries(f).filter(([k]) => /^fx_(import|export)_(buy|sell)_[A-Z]{3}$/.test(k))) }), 'Exchange rates saved')}>Save exchange rates</button></div>
      </div>

      <div className="panel">
        <h2>Tracking links</h2>
        <p className="muted small" style={{ marginTop: 0 }}>The "Track" buttons on a shipment open the line's own tracking page. One line each: <b>Name | words in the line name | web address</b> with <b>{'{number}'}</b> where
          the container / BL / booking number goes. If a line changes its website, correct it here. Lines not in the list open a general tracking site.</p>
        <textarea rows={9} style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }} aria-label="Tracking links"
          value={typeof f.tracking_links === 'string' ? f.tracking_links : trackingText(Array.isArray(f.tracking_links) && f.tracking_links.length ? f.tracking_links : DEFAULT_TRACKING)}
          onChange={(e) => setF({ ...f, tracking_links: e.target.value })} />
        <div className="form-actions"><button className="btn" onClick={() => setF({ ...f, tracking_links: trackingText(DEFAULT_TRACKING) })}>Use the built-in list</button>
          <button className="btn primary" onClick={() => run(() => api('/api/settings', { method: 'PUT', body: { tracking_links: f.tracking_links ?? trackingText(DEFAULT_TRACKING) } }), 'Tracking links saved')}>Save tracking links</button></div>
      </div>

      <div className="panel">
        <div className="page-head" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>Job statuses</h2><span className="spacer" />
          <button className="btn" onClick={() => setEdit({ name: '', color: '#446688', after: 'picked_up', before: 'in_transit' })}>Add status</button></div>
        <p className="muted small" style={{ marginTop: 0 }}>Rename or recolour any status. Built-in statuses can't be switched off because the workflow depends on them; ones you add can.</p>
        <div className="table-wrap"><table className="t">
          <thead><tr><th>Status</th><th>Group</th><th>Can move to</th><th /></tr></thead>
          <tbody>{data.statuses.map((s: any) => (
            <tr key={s.code} style={s.is_active ? undefined : { opacity: 0.5 }}>
              <td><span className="badge" style={{ background: s.color }}>{s.name}</span>{!s.is_system && <span className="muted small"> custom</span>}</td>
              <td>{STAGE[s.stage]}</td><td className="small">{next(s.code) || '—'}</td>
              <td><button className="btn small" onClick={() => setEdit({ ...s })}>Edit</button></td>
            </tr>))}</tbody>
        </table></div>
      </div>

      <Departments />

      <DocRequirements />
      <CargoLimits canEdit={can('settings.manage')} />
      <StorageCheck />
      <DocumentCleanup />

      <div className="panel"><MasterPage entity="vehicle_types" embedded /></div>

      {edit && (
        <div className="modal-bg">
          <div className="modal" role="dialog" aria-label="Status"><ModalX onClose={() => setEdit(null)} />
            <h2>{edit.code ? 'Edit status' : 'Add status'}</h2>
            <div className="grid g2">
              <label className="f"><span>Name</span><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
              <label className="f"><span>Colour</span><input type="color" value={edit.color} onChange={(e) => setEdit({ ...edit, color: e.target.value })} style={{ height: 36 }} /></label>
              {!edit.code && <>
                <label className="f"><span>Comes after</span><select value={edit.after} onChange={(e) => setEdit({ ...edit, after: e.target.value })}>
                  {data.statuses.filter((s: any) => s.code !== 'cancelled').map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
                <label className="f"><span>Comes before</span><select value={edit.before} onChange={(e) => setEdit({ ...edit, before: e.target.value })}>
                  {data.statuses.filter((s: any) => s.code !== 'cancelled').map((s: any) => <option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
              </>}
              {edit.code && !edit.is_system && <label className="f"><span>Active</span>
                <input type="checkbox" style={{ width: 'auto' }} checked={edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} /></label>}
            </div>
            {!edit.code && <p className="muted small">Jobs can then go "{data.statuses.find((s: any) => s.code === edit.after)?.name}" → your new status → "{data.statuses.find((s: any) => s.code === edit.before)?.name}". The direct route stays available too.</p>}
            <div className="actions"><button className="btn" onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn primary" onClick={() => run(() => api('/api/settings/statuses', { body: edit }), edit.code ? 'Status saved' : 'Status added')}>Save</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
