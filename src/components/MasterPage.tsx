'use client';
import CustomerContacts from './CustomerContacts';
import AgentCoverage from './AgentCoverage';
import VendorTeams from './VendorTeams';
import SendAppLink from './SendAppLink';
import { useEffect, useState } from 'react';
import { api, fmtDate } from './api';
import { useMe } from './Shell';
import { MASTERS, MasterField, CUSTOMER_TYPES, VENDOR_TYPES } from '@/lib/masters';
import { CountryPicker } from './PortPicker';
import { canDo } from '@/lib/permissions';
import { ModalX } from '@/components/ModalX';

const STATUS_LABEL: Record<string, string> = {
  available: 'Available', on_leave: 'On leave', off_duty: 'Off duty', inactive: 'Inactive', maintenance: 'In maintenance', assigned: 'Assigned',
};

function expiryFlag(d: string | null, warnDays: number) {
  if (!d) return null;
  const days = Math.floor((new Date(d + 'T00:00:00').getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
  if (days < 0) return <span className="badge" style={{ background: '#9B2C2C' }}>Expired</span>;
  if (days <= warnDays) return <span className="flag">{days === 0 ? 'Today' : `${days} days`}</span>;
  return null;
}

function Form({ entity, row, onDone, onClose }: { entity: string; row: any; onDone: (m: string) => void; onClose: () => void }) {
  const d = MASTERS[entity];
  const { lk } = useMe();
  const [f, setF] = useState<any>(() => {
    const init: any = {};
    d.fields.forEach((x) => { init[x.key] = row?.[x.key] ?? (x.type === 'bool' ? true : x.key === 'status' ? 'available' : ''); });
    return init;
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const refs: Record<string, any[]> = { vehicle_types: lk.vehicle_types, drivers: lk.drivers, customers: lk.customers, subcontractors: lk.rental_companies ?? [] };
  const save = async () => {
    setBusy(true); setErr('');
    try {
      if (row?.id) await api(`/api/masters/${entity}/${row.id}`, { method: 'PATCH', body: f });
      else await api(`/api/masters/${entity}`, { body: f });
      onDone(`${d.singular[0].toUpperCase() + d.singular.slice(1)} saved`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  const input = (x: MasterField) => {
    const v = f[x.key] ?? '';
    const on = (e: any) => setF({ ...f, [x.key]: x.type === 'bool' ? e.target.checked : e.target.value });
    switch (x.type) {
      case 'longtext': return <textarea value={v} onChange={on} />;
      case 'bool': return <input type="checkbox" style={{ width: 'auto' }} checked={!!v} onChange={on} />;
      case 'select': return <select value={v} onChange={on}>{!x.required && <option value="">—</option>}
        {x.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
      case 'ref': return <select value={v} onChange={on}><option value="">{x.required ? 'Choose…' : 'None'}</option>
        {(refs[x.ref!] ?? []).map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>;
      case 'date': return <input type="date" value={v} onChange={on} />;
      case 'country': return <CountryPicker value={v || null} onChange={(c) => setF({ ...f, [x.key]: c ?? '' })} />;
      case 'number': case 'int': return <input type="number" step={x.type === 'int' ? 1 : 'any'} value={v} onChange={on} />;
      case 'email': return <input type="email" value={v} onChange={on} />;
      case 'phone': return <input type="tel" value={v} onChange={on} placeholder="+971 50 123 4567" />;
      default: return <input value={v} onChange={on} />;
    }
  };
  return (
    <div className="modal-bg">
      <div className="modal" role="dialog" aria-label={row?.id ? `Edit ${d.singular}` : `Add ${d.singular}`}><ModalX onClose={() => onClose()} />
        <h2>{row?.id ? `Edit ${d.singular}` : `Add ${d.singular}`}</h2>
        {err && <div className="msg err">{err}</div>}
        <div className="grid g2">
          {d.fields.map((x) => (
            <label key={x.key} className={`f${x.half ? '' : ' span2'}`}>
              <span>{x.label}{x.required && <em> *</em>}</span>{input(x)}
            </label>
          ))}
        </div>
        <div className="actions"><button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>{row?.id ? 'Save changes' : `Add ${d.singular}`}</button></div>
      </div>
    </div>
  );
}

const APP_STATE: Record<string, React.ReactNode> = {
  none: <span className="muted">Not sent</span>, sent: <span className="badge outline">Link sent</span>,
  expired: <span className="flag">Link expired</span>, active: <span className="badge" style={{ background: '#276749' }}>Using app</span>,
  off: <span className="badge" style={{ background: '#9B2C2C' }}>Switched off</span>,
};

export default function MasterPage({ entity, embedded }: { entity: string; embedded?: boolean }) {
  const d = MASTERS[entity];
  const { can, lk, reloadLookups, me } = useMe();
  const [q, setQ] = useState('');
  const [data, setData] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const [msg, setMsg] = useState<{ t: string; m: string } | null>(null);
  // migration 047: one action each, or everything with "Manage"
  const canAdd = canDo(can, d.perm, 'create'), canChange = canDo(can, d.perm, 'edit'), canRemove = canDo(can, d.perm, 'delete');
  const canEdit = canChange || canRemove;
  // Drivers get the phone app from the Transport Manager or Super Admin
  const canSendApp = entity === 'drivers' && (can('users.manage') || (can('users.manage_department') && me.department_side === 'transport'));
  const [appFor, setAppFor] = useState<any>(null);
  const [contactsFor, setContactsFor] = useState<string | null>(null);
  const hasContacts = entity === 'customers' || entity === 'vendors';   // 9 Dec: agents have contacts too
  const hasCoverage = entity === 'vendors';
  const [coverageFor, setCoverageFor] = useState<string | null>(null);
  const [teamsFor, setTeamsFor] = useState<string | null>(null);   // migration 038
  // 7 Dec (point 14): filters on Customers and Vendors (any together, with the search), and pages of 50
  const filtered = entity === 'customers' || entity === 'vendors';
  const [flt, setFlt] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const setF1 = (k: string, v: string) => { setFlt({ ...flt, [k]: v }); setPage(1); };
  const size = filtered ? 50 : 500;
  const load = () => api(`/api/masters/${entity}?${new URLSearchParams({ q, page_size: String(size), page: String(page), ...Object.fromEntries(Object.entries(flt).filter(([, v]) => v)) })}`)
    .then(setData).catch((e) => setMsg({ t: 'err', m: e.message }));
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [q, entity, page, JSON.stringify(flt)]);
  useEffect(() => { setPage(1); }, [q]);
  const pages = data ? Math.max(1, Math.ceil(data.total / size)) : 1;
  // 8 Dec (point 1): the list as it is filtered now (all pages) — Excel or CSV
  const [exporting, setExporting] = useState('');
  const exportAs = async (format: 'xlsx' | 'csv') => {
    setExporting(format); setMsg(null);
    try {
      const res = await fetch(`/api/masters/${entity}?${new URLSearchParams({ q, format, ...Object.fromEntries(Object.entries(flt).filter(([, v]) => v)) })}`, { credentials: 'same-origin' });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error?.message ?? 'The export could not be made'); }
      const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${d.title}.${format}`);
      const url = URL.createObjectURL(await res.blob()), a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      const n = Number(res.headers.get('x-row-count') ?? 0);
      setMsg({ t: 'ok', m: `Exported ${n.toLocaleString()} ${n === 1 ? d.singular : d.title.toLowerCase()}${Object.values(flt).some(Boolean) || q ? ' (with your filters)' : ''} — ${name}` });
    } catch (e: any) { setMsg({ t: 'err', m: e.message }); }
    setExporting('');
  };
  const remove = async (r: any) => {
    if (!confirm(`Remove ${r[d.fields[0].key]}? It stays on past jobs.`)) return;
    try { await api(`/api/masters/${entity}/${r.id}`, { method: 'DELETE' }); setMsg({ t: 'ok', m: 'Removed' }); load(); reloadLookups(); }
    catch (e: any) { setMsg({ t: 'err', m: e.message }); }
  };
  const cols = d.fields.filter((x) => x.list);
  const cell = (r: any, x: MasterField) => {
    const v = r[x.key];
    if (x.type === 'ref') return r[d.display?.[x.key] ?? ''] ?? '—';
    if (x.type === 'bool') return v ? 'Yes' : <span className="muted">No</span>;
    if (x.key === 'status') return <span className={v === 'available' ? '' : 'flag'}>{STATUS_LABEL[v] ?? v}</span>;
    if (x.type === 'date') return <>{fmtDate(v)} {x.expiry && expiryFlag(v, Number(lk.expiry_warning_days ?? 30))}</>;
    if (x.type === 'number' && v != null) return Number(v).toLocaleString('en-US');
    if (x.type === 'select') return x.options?.find((o) => o.value === v)?.label ?? v ?? '—';
    return v ?? '—';
  };
  const Head = embedded ? 'h2' : 'h1';
  return (
    <div className={embedded ? '' : 'page'}>
      <div className="page-head">
        <Head style={embedded ? { margin: 0 } : undefined}>{d.title}</Head>
        <span className="spacer" />
        <input style={{ width: 240 }} placeholder={`Search ${d.title.toLowerCase()}…`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        {canAdd && <button className="btn primary" onClick={() => setEdit({})}>Add {d.singular}</button>}
      </div>
      <p className="muted small" style={{ marginTop: -6 }}>{d.blurb}</p>
      {filtered && <div className="filter-bar">
        <CountryPicker value={flt.country || null} onChange={(c) => setF1('country', c ?? '')} placeholder="Country" />
        <select aria-label="Region" value={flt.region ?? ''} onChange={(e) => setF1('region', e.target.value)}><option value="">Region</option>
          {(data?.regions ?? []).map((r: any) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        <input aria-label="City" placeholder="City" value={flt.city ?? ''} onChange={(e) => setF1('city', e.target.value)} />
        <select aria-label="Type" value={flt.type ?? ''} onChange={(e) => setF1('type', e.target.value)}><option value="">{entity === 'customers' ? 'Customer type' : 'Agent type'}</option>
          {(entity === 'customers' ? CUSTOMER_TYPES : VENDOR_TYPES).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        {entity === 'customers' && <select aria-label="Salesman" value={flt.salesman ?? ''} onChange={(e) => setF1('salesman', e.target.value)}><option value="">Salesman</option>
          {(lk.salesmen ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
        {entity === 'vendors' && <select aria-label="Mode" value={flt.mode ?? ''} onChange={(e) => setF1('mode', e.target.value)}><option value="">Mode covered</option>
          {[['air', 'Air'], ['sea_fcl', 'FCL'], ['sea_lcl', 'LCL'], ['road', 'Road']].map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>}
        {entity === 'vendors' && <label className="check small"><input type="checkbox" checked={flt.preferred === '1'} onChange={(e) => setF1('preferred', e.target.checked ? '1' : '')} /> Preferred agents</label>}
        <select aria-label="Active" value={flt.active ?? ''} onChange={(e) => setF1('active', e.target.value)}><option value="">Active and inactive</option><option value="1">Active only</option><option value="0">Inactive only</option></select>
        {(Object.values(flt).some(Boolean) || q) && <button type="button" className="linkish small" onClick={() => { setFlt({}); setQ(''); setPage(1); }}>Clear filters</button>}
        <span className="spacer" />
        <span className="small muted">Export{Object.values(flt).some(Boolean) || q ? ' what is shown' : ''}:</span>
        <button type="button" className="btn small" disabled={!!exporting} onClick={() => exportAs('xlsx')}>{exporting === 'xlsx' ? 'Exporting…' : 'Excel'}</button>
        <button type="button" className="btn small" disabled={!!exporting} onClick={() => exportAs('csv')}>{exporting === 'csv' ? 'Exporting…' : 'CSV'}</button>
      </div>}
      {msg && <div className={`msg ${msg.t}`}>{msg.m}</div>}
      <div className="panel flush"><div className="table-wrap"><table className="t">
        <thead><tr>{cols.map((x) => <th key={x.key}>{x.label}</th>)}{canSendApp && <th>Phone app</th>}{(canEdit || canSendApp || hasContacts || hasCoverage) && <th />}</tr></thead>
        <tbody>
          {data?.rows.map((r: any) => (
            <tr key={r.id}>
              {cols.map((x, i) => <td key={x.key}>{i === 0 ? <b>{cell(r, x)}</b> : cell(r, x)}</td>)}
              {canSendApp && <td>{APP_STATE[r.app ?? 'none']}</td>}
              {(canEdit || canSendApp || hasContacts || hasCoverage) && <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                {canSendApp && <><button className="btn small" onClick={() => setAppFor(r)}>Send app link</button>{' '}</>}
                {hasContacts && <><button className="btn small" onClick={() => setContactsFor(r.id)}>{entity === 'customers' ? <>Contacts &amp; Salesmen</> : 'Contacts'}</button>{' '}</>}
                {hasCoverage && <><button className="btn small" onClick={() => setCoverageFor(r.id)}>Coverage</button>{' '}</>}
                {hasCoverage && <><button className="btn small" onClick={() => setTeamsFor(r.id)}>Teams</button>{' '}</>}
                {canChange && <><button className="btn small" onClick={() => setEdit(r)}>Edit</button>{' '}</>}
                {canRemove && <button className="btn small danger" onClick={() => remove(r)}>Remove</button>}</td>}
            </tr>))}
          {data && data.rows.length === 0 && <tr><td colSpan={cols.length + 1} className="muted" style={{ padding: 24, textAlign: 'center' }}>
            {q || Object.values(flt).some(Boolean) ? 'Nothing matches that search or these filters.' : `No ${d.title.toLowerCase()} yet.`}{canAdd && !q && <> <a href="#" onClick={(e) => { e.preventDefault(); setEdit({}); }}>Add the first {d.singular}</a>.</>}
          </td></tr>}
        </tbody>
      </table></div>
        <div className="pager"><span>{data ? `${data.total} ${data.total === 1 ? d.singular : d.title.toLowerCase()}` : 'Loading…'}</span>
          {filtered && pages > 1 && <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', marginLeft: 'auto' }}>
            <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="small">Page {page} of {pages}</span>
            <button className="btn small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></span>}</div>
      </div>
      {contactsFor && <CustomerContacts customerId={contactsFor} kind={entity === 'vendors' ? 'agent' : 'customer'} onClose={() => setContactsFor(null)} />}
      {coverageFor && <AgentCoverage vendorId={coverageFor} onClose={() => setCoverageFor(null)} />}
      {teamsFor && <VendorTeams vendorId={teamsFor} onClose={() => setTeamsFor(null)} />}
      {appFor && <SendAppLink driverId={appFor.id} name={appFor.full_name} onClose={(ch) => { setAppFor(null); if (ch) load(); }} />}
      {edit && <Form entity={entity} row={edit} onClose={() => setEdit(null)}
        onDone={(m) => { setEdit(null); setMsg({ t: 'ok', m }); load(); reloadLookups(); }} />}
    </div>
  );
}
