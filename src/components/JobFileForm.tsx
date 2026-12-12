'use client';
import { CountryPicker, PortPicker } from './PortPicker';
import { HsCheck, HsFind } from './HsCheck';
import { jobTypeLabel } from '@/lib/opsRules';
import { useEffect, useState } from 'react';
import { api } from './api';
import { checksFor, EnquiryCheck } from '@/lib/enquiryGaps';
import { useMe } from './Shell';
import { DIVISIONS, directionOfDivision, divisionName } from '@/lib/commercialRules';
import { DIRECTIONS, MODES, INCOTERMS, label, noPorts } from '@/lib/jobfileRules';
import { INCOTERM_INFO, incotermNeeds, incotermRequired } from '@/lib/incotermRules';
import { CURRENCIES } from '@/lib/currency';
import { PACKAGE_TYPES, DIM_UNITS, blankLine, cargoTotals, dimsRequired, lineCbm, typedLines } from '@/lib/cargoRules';
import { checkCargo, type CargoLimit } from '@/lib/dimRules';

const NEW_COMPANY = '__new_company', NEW_WALKIN = '__new_walkin';
const Err = ({ m }: { m?: string }) => (m ? <small className="ferr">{m}</small> : null);

/** The Job File fields, shared by "New Job File" and "Edit" so both check and look the same. */
export function JobFileFields({ f, setF, fe = {}, isNew }: { f: any; setF: (v: any) => void; fe?: Record<string, string>; isNew?: boolean }) {
  const { lk, me, can } = useMe();
  const enquiry = isNew && f.status === 'enquiry';
  // Part E: the Coordinator comes from the Salesman's mapping
  const salesmanId = me.role_code === 'sales' ? me.id : f.salesman_id;
  const salesman = lk.salesmen?.find((s: any) => s.id === salesmanId);
  const mapped: string[] = (me.role_code === 'sales' ? lk.me_coordinator_ids : salesman?.coordinator_ids) ?? [];   // 9 Dec: several Coordinators
  // 10 Dec: the customer's own Coordinator (or who covers for them) comes first
  const [custCoord, setCustCoord] = useState<string | null>(null);
  useEffect(() => {
    setCustCoord(null);
    if (!isNew || !f.customer_id || !salesmanId) return;
    api(`/api/customers/${f.customer_id}/owners`).then((d: any) => {
      const o = d.owners?.find((x: any) => x.user_id === salesmanId);
      setCustCoord(o?.cover_on ? o.cover_coordinator_id : o?.coordinator_id ?? null);
    }).catch(() => {});
  }, [isNew, f.customer_id, salesmanId]);
  const coordId = me.role_code === 'coordinator' && mapped.includes(me.id) ? me.id : custCoord
    ?? (me.role_code === 'sales' ? lk.me_coordinator_id : salesman?.coordinator_id ?? (me.role_code === 'coordinator' ? me.id : null));
  const coordName = lk.coordinators?.find((c: any) => c.id === (f.coordinator_id || coordId))?.name;
  const manager = can('commercial.manage') || !!me.role_is_manager;   // team managers choose the Coordinator too
  const defDivision = salesman?.division ?? (me.role_code === 'sales' ? me.division : null);
  // start a new enquiry on the Salesman's own division, so the direction (and the Incoterm rules) are right from the start
  useEffect(() => {
    if (enquiry && !f.division && defDivision) setF({ ...f, division: defDivision, direction: directionOfDivision(defDivision) });
  }, [enquiry, defDivision]);  // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  // a customer not in the list: "New customer" (company) or "Walk-in customer" (person) — added when the enquiry is saved
  const nc = f.new_customer;
  const addCust = enquiry && (can('jobfiles.create') || can('customers.manage'));
  const putNc = (k: string) => (e: any) => setF({ ...f, new_customer: { ...nc, [k]: e.target.value } });
  const air = f.mode === 'air', road = f.mode === 'road';
  // Step 3: at enquiry stage the customer doesn't choose the carrier — vessel, booking, BL and dates come later from booking / pre-alert
  const enq = f.status === 'enquiry';
  const terms = incotermNeeds(f.incoterm, f.direction, !!f.needs_transport, f.mode);
  const portless = noPorts(f.mode);
  const own = ['operations', 'documentation', 'commercial'].includes(lk.my_department?.side);
  // migration 026: the agent at each end of a cross-trade shipment — a vendor, or ourselves
  const agentPick = (end: 'origin' | 'destination') => (
    <select value={f[`${end}_is_us`] ? 'us' : f[`${end}_agent_id`] ?? ''}
      onChange={(e) => setF({ ...f, [`${end}_is_us`]: e.target.value === 'us', [`${end}_agent_id`]: e.target.value === 'us' ? null : e.target.value || null })}>
      <option value="">Not chosen yet</option><option value="us">Ourselves (RFS)</option>
      {(lk.vendors ?? []).filter((v: any) => v.vendor_type !== 'shipping_line').map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>);
  // feedback 17 Nov: Freight and Clearance & Delivery as two tick boxes. Both = a freight job that also needs clearance and delivery.
  const freight = (f.job_type ?? 'freight') !== 'clearance_delivery';
  const cd = f.job_type === 'clearance_delivery' || (!!f.needs_clearance && !!f.needs_transport);
  const setTypes = (fr: boolean, c: boolean) => {
    if (!fr && !c) return;                                       // at least one
    setF({ ...f, job_type: fr ? 'freight' : 'clearance_delivery', needs_clearance: c, needs_transport: c });
  };
  const jobTypes = <div style={{ display: 'flex', gap: 18, paddingTop: 6 }}>
    <label className="perm-chip"><input type="checkbox" checked={freight} onChange={() => setTypes(!freight, cd)} /><span>Freight</span></label>
    <label className="perm-chip"><input type="checkbox" checked={cd} onChange={() => setTypes(freight, !cd)} /><span>Clearance &amp; Delivery</span></label></div>;
  const tick = (k: string, text: string) => (
    <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <input type="checkbox" style={{ width: 'auto' }} checked={!!f[k]} onChange={set(k)} />{text}</label>);
  return <>
    <div className="panel"><h2>Shipment</h2>
      {isNew && !own && !enquiry && <label className="f" style={{ maxWidth: 320, marginBottom: 12 }}><span>Department</span>
        <select value={f.department_id ?? ''} onChange={set('department_id')}><option value="">None</option>
          {lk.departments.filter((d: any) => ['operations', 'documentation', 'commercial'].includes(d?.side)).map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
      <div className="grid g3">
        {isNew && !enquiry && <label className={`f${fe.job_no ? ' bad' : ''}`}><span>Job No. (from the ERP) <em>*</em></span>
          <input value={f.job_no ?? ''} onChange={set('job_no')} autoFocus maxLength={40} /><Err m={fe.job_no} /></label>}
        <label className={`f ${isNew && !enquiry ? 'span2' : ''}${fe.customer_id ? ' bad' : ''}`}><span>Customer <em>*</em></span>
          <select value={f.customer_id ?? (nc ? (nc.walk_in ? NEW_WALKIN : NEW_COMPANY) : '')} onChange={(e) => {
            const v = e.target.value;
            if (v === NEW_COMPANY || v === NEW_WALKIN) setF({ ...f, customer_id: null, new_customer: { ...(nc ?? {}), walk_in: v === NEW_WALKIN } });
            else setF({ ...f, customer_id: v || null, new_customer: null });
          }}><option value="">Choose customer</option>
            {addCust && <optgroup label="Not in the list?"><option value={NEW_COMPANY}>+ New customer (company)</option><option value={NEW_WALKIN}>+ Walk-in customer (person)</option></optgroup>}
            {addCust ? <optgroup label="Customers">{lk.customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
              : lk.customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><Err m={fe.customer_id} /></label>
        {nc && !f.customer_id && <div className="span3 new-cust">
          <div className="small"><b>{nc.walk_in ? 'Walk-in customer' : 'New customer'}</b> — added to Customers when you save. {nc.walk_in ? 'A person without a company.' : ''}</div>
          <div className="grid g4">
            <label className={`f${fe.new_customer_name ? ' bad' : ''}`}><span>{nc.walk_in ? 'Person\'s name' : 'Company name'} <em>*</em></span>
              <input value={nc.name ?? ''} onChange={putNc('name')} autoFocus /><Err m={fe.new_customer_name} /></label>
            {!nc.walk_in && <label className="f"><span>Contact person</span><input value={nc.contact_person ?? ''} onChange={putNc('contact_person')} /></label>}
            <label className={`f${fe.new_customer_phone ? ' bad' : ''}`}><span>Mobile {nc.walk_in && <em>*</em>}</span>
              <input value={nc.contact_number ?? ''} onChange={putNc('contact_number')} /><Err m={fe.new_customer_phone} /></label>
            <label className="f"><span>Email</span><input type="email" value={nc.email ?? ''} onChange={putNc('email')} /></label>
          </div></div>}
        {enquiry && me.role_code !== 'sales' && <label className={`f${fe.salesman_id ? ' bad' : ''}`}><span>{me.role_is_manager ? 'Owner of the enquiry' : 'Responsible Salesman'} {me.role_code === 'coordinator' && <em>*</em>}</span>
          <select value={f.salesman_id ?? ''} onChange={(e) => { const dv = f.division || lk.salesmen?.find((s: any) => s.id === e.target.value)?.division || ''; setF({ ...f, salesman_id: e.target.value, division: dv, direction: directionOfDivision(dv) ?? f.direction }); }}>
            <option value="">{me.role_code === 'coordinator' ? 'Choose the Salesman' : 'None'}</option>
            {me.role_is_manager && <option value={me.id}>Me ({me.full_name})</option>}
            {lk.salesmen?.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select><Err m={fe.salesman_id} /></label>}
        {enquiry && <div className="f"><span>Coordinator</span>
          {manager ? <select value={f.coordinator_id ?? ''} onChange={set('coordinator_id')}><option value="">{coordName ? `${coordName} (from the mapping)` : f.salesman_id === me.id ? 'None — I handle it' : 'From the Salesman\'s mapping'}</option>
            {lk.coordinators?.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            : mapped.length > 1 ? <select value={f.coordinator_id || coordId || ''} onChange={set('coordinator_id')}>
              {[...(coordId && !mapped.includes(coordId) ? [coordId] : []), ...mapped].map((id) => <option key={id} value={id}>{lk.coordinators?.find((c: any) => c.id === id)?.name ?? 'Coordinator'}{id === coordId ? ' (default)' : ''}</option>)}</select>
            : <input readOnly value={coordName ?? (me.role_code === 'sales' ? 'None mapped — ask the Commercials Manager' : 'Comes from the Salesman')} />}</div>}
        {/* Step 4: an enquiry asks one thing — the division; the direction follows it (Imports → import, Exports → export, Cross Trade → cross-trade) */}
        {enquiry && <label className={`f${fe.division || fe.direction ? ' bad' : ''}`}><span>Division <em>*</em></span>
          <select value={f.division || ''} onChange={(e) => setF({ ...f, division: e.target.value, direction: directionOfDivision(e.target.value) ?? '' })}>
            <option value="">Choose</option>
            {DIVISIONS.map(([c, n]) => <option key={c} value={c}>{n} — {DIRECTIONS.find(([d]) => d === directionOfDivision(c))?.[1].toLowerCase()} shipments</option>)}</select>
          <Err m={fe.division || fe.direction} /></label>}
        {!isNew && f.status === 'enquiry' && <div className="f"><span>Division</span><input readOnly value={`${divisionName(f.division)} — ${label(DIRECTIONS, f.direction)}`} title="Fixed: it is part of the Enquiry Ref" /></div>}
        {f.status !== 'enquiry' && <label className={`f${fe.direction ? ' bad' : ''}`}><span>Direction <em>*</em></span>
          <select value={f.direction ?? ''} onChange={set('direction')}><option value="">Choose</option>
            {DIRECTIONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select><Err m={fe.direction} /></label>}
        <label className={`f${fe.mode ? ' bad' : ''}`}><span>Mode <em>*</em></span>
          <select value={f.mode ?? ''} onChange={set('mode')}><option value="">Choose</option>
            {MODES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select><Err m={fe.mode} /></label>
        <label className="f"><span>Customer reference</span><input value={f.customer_reference ?? ''} onChange={set('customer_reference')} /></label>
        {/* migration 026: a Clearance & Delivery job has no freight — it starts with Documentation (or with you, if you are a Salesman) */}
        {(isNew || enq) && <div className="f"><span>Job type (tick both when both are needed)</span>{jobTypes}
          {/* 4 Dec (point 5): what that means for this shipment, from the Incoterm and the ticks below */}
          {jobTypeLabel({ ...f, freight }) && <div className="small" style={{ marginTop: 4 }}>= <b>{jobTypeLabel({ ...f, freight })}</b></div>}</div>}
        {f.direction === 'cross_trade' && <>
          <label className="f"><span>Origin agent</span>{agentPick('origin')}</label>
          <label className="f"><span>Destination agent</span>{agentPick('destination')}</label>
        </>}
      </div>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 12 }}>
        {tick('needs_clearance', 'Needs customs clearance (PRO)')}{tick('needs_transport', 'Needs transport')}{tick('needs_warehouse', 'Goes into our warehouse')}
      </div>
      {isNew && <p className="muted small" style={{ marginBottom: 0 }}>These decide the milestone plan and what must be finished before the Job File can close.</p>}
    </div>
    <TermsPanel f={f} setF={setF} fe={fe} />
    {/* 26 Nov: not asked on a new enquiry — the parties are taken at BL level by Documentation */}
    {!(isNew && enq) && <div className="panel"><h2>Parties</h2><div className="grid g3">
      <label className="f"><span>Shipper</span><textarea rows={2} value={f.shipper ?? ''} onChange={set('shipper')} /></label>
      <label className="f"><span>Consignee</span><textarea rows={2} value={f.consignee ?? ''} onChange={set('consignee')} /></label>
      <label className="f"><span>Notify party</span><textarea rows={2} value={f.notify_party ?? ''} onChange={set('notify_party')} /></label>
    </div></div>}
    <div className="panel"><h2>{enq ? 'Route' : 'Route and carrier'}</h2><div className="grid g3">
      <label className="f"><span>Origin (city / country)</span><input value={f.origin ?? ''} onChange={set('origin')} /></label>
      <label className="f"><span>Origin country</span><CountryPicker value={f.origin_country} onChange={(v) => setF({ ...f, origin_country: v })} /></label>
      {!portless && <>
      <label className={`f${fe.port_of_loading ? ' bad' : ''}`}><span>{air ? 'Airport of departure' : road ? 'Loading point' : 'Port of loading'}{terms.need.has('port_of_loading') && <em> *</em>}</span>
        {road ? <input value={f.port_of_loading ?? ''} onChange={set('port_of_loading')} />
          : <PortPicker name={f.port_of_loading} code={f.pol_code} kind={air ? 'air' : 'sea'} country={f.origin_country}
            onChange={(v) => setF({ ...f, port_of_loading: v.name, pol_code: v.code, ...(v.country_code ? { origin_country: v.country_code } : {}) })} />}
        <Err m={fe.port_of_loading} /></label>
      </>}
      <label className="f"><span>Final destination</span><input value={f.destination ?? ''} onChange={set('destination')} /></label>
      <label className="f"><span>Destination country</span><CountryPicker value={f.destination_country} onChange={(v) => setF({ ...f, destination_country: v })} /></label>
      {!portless && <label className={`f${fe.port_of_discharge ? ' bad' : ''}`}><span>{air ? 'Airport of arrival' : road ? 'Border / unloading point' : 'Port of discharge'}{terms.need.has('port_of_discharge') && <em> *</em>}</span>
        {road ? <input value={f.port_of_discharge ?? ''} onChange={set('port_of_discharge')} />
          : <PortPicker name={f.port_of_discharge} code={f.pod_code} kind={air ? 'air' : 'sea'} country={f.destination_country}
            onChange={(v) => setF({ ...f, port_of_discharge: v.name, pod_code: v.code, ...(v.country_code ? { destination_country: v.country_code } : {}) })} />}
        <Err m={fe.port_of_discharge} /></label>}
      {!enq && <>
      <label className="f"><span>{air ? 'Airline' : road ? 'Transporter' : 'Shipping line'}</span><input value={f.carrier ?? ''} onChange={set('carrier')} /></label>
      <label className="f"><span>{air ? 'Flight' : road ? 'Truck / trip' : 'Vessel'}</span><input value={f.vessel_flight ?? ''} onChange={set('vessel_flight')} /></label>
      {!air && !road && <label className="f"><span>Voyage</span><input value={f.voyage ?? ''} onChange={set('voyage')} /></label>}
      <label className="f"><span>Carrier booking ref.</span><input value={f.booking_reference ?? ''} onChange={set('booking_reference')} /></label>
      <label className="f"><span>{air ? 'MAWB' : 'MBL'}</span><input value={f.mbl_mawb ?? ''} onChange={set('mbl_mawb')} /></label>
      <label className="f"><span>{air ? 'HAWB' : 'HBL'}</span><input value={f.hbl_hawb ?? ''} onChange={set('hbl_hawb')} /></label>
      <label className="f"><span>ETD</span><input type="date" value={f.etd ?? ''} onChange={set('etd')} /></label>
      <label className="f"><span>ETA</span><input type="date" value={f.eta ?? ''} onChange={set('eta')} /></label>
      {!isNew && <>
        <label className="f"><span>Actual departure</span><input type="date" value={f.atd ?? ''} onChange={set('atd')} /></label>
        <label className="f"><span>Actual arrival</span><input type="date" value={f.ata ?? ''} onChange={set('ata')} /></label></>}
      </>}
    </div>
      {enq && <p className="muted small" style={{ marginBottom: 0 }}>Shipping line, vessel, booking, BL and dates are not asked here — they come from the Booking, Vessel details and Pre-alert steps.</p>}
    </div>
    <CargoPanel f={f} setF={setF} fe={fe} />
    {(isNew || enq) && <DetailsPanel f={f} setF={setF} />}
  </>;
}

/** Cargo (migration 023): one line per package type and size; packages, weight, CBM and chargeable weight add up by themselves. */
/** Migration 028: your own enquiry checklist items for this division and mode (kept in Commercials → Checklists). */
function DetailsPanel({ f, setF }: { f: any; setF: (v: any) => void }) {
  const [all, setAll] = useState<EnquiryCheck[] | null>(null);
  useEffect(() => { api('/api/checklists/enquiry').then((r) => setAll(r.rows)).catch(() => setAll([])); }, []);
  const div = f.division ?? (f.direction === 'import' ? 'imports' : f.direction === 'export' ? 'exports' : f.direction === 'cross_trade' ? 'cross_trade' : null);
  const items = checksFor(all ?? [], div, f.mode);
  if (!items.length) return null;
  const v = f.enquiry_details ?? {};
  const put = (id: string, x: string) => setF({ ...f, enquiry_details: { ...v, [id]: x } });
  return <div className="panel"><h2>Additional details</h2>
    <p className="muted small" style={{ marginTop: -4 }}>Not required to save. Anything left empty is listed as missing on the enquiry, with an email ready to ask the customer.</p>
    <div className="grid g3">{items.map((c) => (
      <label key={c.id} className="f"><span>{c.label}</span>
        {c.field_type === 'yes_no' ? <select value={v[c.id] ?? ''} onChange={(e) => put(c.id, e.target.value)}><option value="">Not known yet</option><option value="yes">Yes</option><option value="no">No</option></select>
          : <input type={c.field_type === 'date' ? 'date' : c.field_type === 'number' ? 'number' : 'text'} value={v[c.id] ?? ''} onChange={(e) => put(c.id, e.target.value)}
            placeholder={/hs\s*code/i.test(c.label) ? 'One or more, separated by commas' : undefined} />}
        {/hs\s*code/i.test(c.label) && <><HsCheck codes={v[c.id]} origin={f.origin_country} />
          <HsFind initial={f.cargo_description ?? ''} onPick={(code) => put(c.id, [...new Set([...String(v[c.id] ?? '').split(/[,;\s]+/).filter(Boolean), code])].join(', '))} /></>}
      </label>))}</div>
  </div>;
}

function CargoPanel({ f, setF, fe }: { f: any; setF: (v: any) => void; fe: Record<string, string> }) {
  const lines: any[] = f.cargo_lines ?? [];
  const setLines = (v: any[]) => setF({ ...f, cargo_lines: v });
  const setLine = (i: number, k: string, v: string) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const t = cargoTotals(typedLines(lines), f.mode);
  const fmt = (v: number, d = 2) => v.toLocaleString('en-US', { maximumFractionDigits: d });
  const need = dimsRequired(f.mode);
  const old = !lines.length && (f.packages || f.gross_weight_kg || f.volume_cbm);
  // 7 Dec (point 3): sizes that look wrong or do not fit are flagged as you type — only a warning, nothing is changed
  const [limits, setLimits] = useState<CargoLimit[]>([]);
  useEffect(() => { api('/api/settings/cargo-limits').then((r) => setLimits(r.limits)).catch(() => {}); }, []);
  const warns = limits.length ? checkCargo(typedLines(lines), f.mode, limits) : [];
  return <div className="panel"><h2>Cargo</h2>
    <p className="muted small" style={{ marginTop: 0 }}>
      {need ? 'Add one line for each package type and size. ' : 'Full container: dimensions are optional. '}
      Total packages, weight and CBM add up by themselves{f.mode === 'air' ? ', and so does the chargeable weight' : ''}.</p>
    {lines.length > 0 && <div className="cargo-lines">
      <div className="cargo-row cargo-headrow"><span>Package type</span><span>No. of pkgs</span><span>Length</span><span>Width</span><span>Height</span><span>Unit</span><span>Weight (kg)</span><span>CBM</span><span /></div>
      {lines.map((l, i) => <div key={i} className={`cargo-row${warns.some((w) => w.line === i) ? ' row-warn' : ''}`}>
        <span className="cargo-type">
          <select aria-label="Package type" value={l.package_type} onChange={(e) => setLine(i, 'package_type', e.target.value)}>{PACKAGE_TYPES.map((p) => <option key={p}>{p}</option>)}</select>
          {l.package_type === 'Other' && <input aria-label="Other package type" placeholder="Type it" value={l.package_other ?? ''} onChange={(e) => setLine(i, 'package_other', e.target.value)} />}
        </span>
        <label className="cl"><i>No. of pkgs</i><input aria-label="Number of packages" placeholder="No. of pkgs" type="number" min={1} step={1} value={l.pieces} onChange={(e) => setLine(i, 'pieces', e.target.value)} /></label>
        <label className="cl"><i>Length</i><input aria-label="Length" placeholder="Length" type="number" min={0} step="0.01" value={l.length} onChange={(e) => setLine(i, 'length', e.target.value)} /></label>
        <label className="cl"><i>Width</i><input aria-label="Width" placeholder="Width" type="number" min={0} step="0.01" value={l.width} onChange={(e) => setLine(i, 'width', e.target.value)} /></label>
        <label className="cl"><i>Height</i><input aria-label="Height" placeholder="Height" type="number" min={0} step="0.01" value={l.height} onChange={(e) => setLine(i, 'height', e.target.value)} /></label>
        <label className="cl"><i>Unit</i><select aria-label="Unit" value={l.dim_unit} onChange={(e) => setLine(i, 'dim_unit', e.target.value)}>{DIM_UNITS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
        <label className="cl"><i>Weight (kg)</i><input aria-label="Weight in kg, all packages in this line" placeholder="Weight kg" type="number" min={0} step="0.01" value={l.weight_kg} onChange={(e) => setLine(i, 'weight_kg', e.target.value)} /></label>
        <b className="num"><i className="cl-i">CBM </i>{fmt(lineCbm(l), 3)}</b>
        <button type="button" className="icon-btn" title="Remove this line" aria-label="Remove this line" disabled={need && lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>
      </div>)}
    </div>}
    {warns.length > 0 && <div className="msg warn small" style={{ marginTop: 8 }}><b>Check these sizes</b> — you can still save; correct them only if they are wrong:
      <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{warns.map((w, i) => <li key={i}>Line {w.line + 1}: {w.text}</li>)}</ul></div>}
    {f.cargo_original_text && <p className="muted small" style={{ marginTop: 6 }}>Customer's original sizes: {f.cargo_original_text}</p>}
    {fe.cargo_lines && <small className="ferr" style={{ display: 'block', marginTop: 6 }}>{fe.cargo_lines}</small>}
    <button type="button" className="btn small" style={{ marginTop: 10 }} onClick={() => setLines([...lines, blankLine(lines[lines.length - 1])])}>+ Add {lines.length ? 'another size' : 'dimensions'}</button>
    {lines.length > 0 ? <div className="cargo-totals">
      <div><span>Total packages</span><b>{fmt(t.packages, 0)}{t.package_type ? ` ${t.package_type.toLowerCase()}` : ''}</b></div>
      <div><span>Total weight</span><b>{fmt(t.weight)} kg</b></div>
      <div><span>Total volume</span><b>{fmt(t.cbm, 3)} CBM</b></div>
      {t.chargeable_kg !== null && <div><span>Chargeable weight</span><b>{fmt(t.chargeable_kg)} kg</b><small>volumetric {fmt(t.volumetric_kg ?? 0)} kg</small></div>}
      {t.wm !== null && <div><span>Weight / measure</span><b>{fmt(t.wm, 3)} W/M</b></div>}
    </div> : old ? <div className="grid g4" style={{ marginTop: 12 }}>
      <label className="f"><span>Packages</span><input type="number" min={0} value={f.packages ?? ''} onChange={set('packages')} /></label>
      <label className="f"><span>Gross weight (kg)</span><input type="number" min={0} step="0.01" value={f.gross_weight_kg ?? ''} onChange={set('gross_weight_kg')} /></label>
      <label className="f"><span>Volume (CBM)</span><input type="number" min={0} step="0.001" value={f.volume_cbm ?? ''} onChange={set('volume_cbm')} /></label>
      <label className="f"><span>Chargeable weight (kg)</span><input type="number" min={0} step="0.01" value={f.chargeable_weight_kg ?? ''} onChange={set('chargeable_weight_kg')} /></label>
    </div> : null}
    <div className="grid g2" style={{ marginTop: 14 }}>
      <label className="f"><span>Cargo description</span><textarea rows={2} value={f.cargo_description ?? ''} onChange={set('cargo_description')} /></label>
      <label className="f"><span>Remarks</span><textarea rows={2} value={f.remarks ?? ''} onChange={set('remarks')} /></label>
    </div>
    {/* migration 037: the customer said the cargo is ready */}
    <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
      <input type="checkbox" style={{ width: 'auto' }} checked={!!f.cargo_ready_confirmed} onChange={(e) => setF({ ...f, cargo_ready_confirmed: e.target.checked })} />
      Cargo ready for collection (the customer confirmed)</label>
  </div>;
}

/** Incoterm and the addresses it needs (migration 023): only the fields this term needs are shown, and they are required. */
function TermsPanel({ f, setF, fe }: { f: any; setF: (v: any) => void; fe: Record<string, string> }) {
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const { need, scope, notes } = incotermNeeds(f.incoterm, f.direction, !!f.needs_transport, f.mode);
  const info = INCOTERM_INFO[f.incoterm ?? ''];
  const has = (k: string) => need.has(k as any) || !!f[k];
  const star = (k: string) => need.has(k as any) ? <em> *</em> : null;
  const box = (k: string, label: string, ph: string, contact?: string) => <div className="terms-addr">
    <label className={`f${fe[k] ? ' bad' : ''}`}><span>{label}{star(k)}</span><textarea rows={2} value={f[k] ?? ''} onChange={set(k)} placeholder={ph} /><Err m={fe[k]} /></label>
    {contact && <label className="f"><span>Contact person and phone</span><input value={f[contact] ?? ''} onChange={set(contact)} placeholder="Name, +971 …" /></label>}
  </div>;
  return <div className="panel"><h2>Incoterm and addresses</h2>
    <div className="terms-top">
      <label className={`f${fe.incoterm ? ' bad' : ''}`} style={{ maxWidth: 260 }}><span>Incoterm{incotermRequired(f.direction, f.mode) && f.status === 'enquiry' && <em> *</em>}</span>
        <select value={f.incoterm ?? ''} onChange={set('incoterm')}><option value="">Choose</option>
          {INCOTERMS.map((t) => <option key={t} value={t}>{t} — {INCOTERM_INFO[t].name}</option>)}</select><Err m={fe.incoterm} /></label>
      {info ? <div className="terms-info"><b>{f.incoterm} — {info.name}</b><span>{info.text}</span>
        {scope && <span className="terms-scope">{f.direction === 'import' ? 'Our customer buys' : 'Our customer sells'}: {scope}</span>}
        {notes.map((n) => <span key={n} className="terms-note">{n}</span>)}</div>
        : <div className="terms-info muted"><span>Choose the Incoterm. It decides which addresses and details this enquiry needs.</span></div>}
    </div>
    {(has('pickup_address') || has('named_place') || has('delivery_address') || has('cargo_value')) && <div className="terms-grid">
      {has('pickup_address') && box('pickup_address', 'Pickup (loading) address', 'Company, building, street, city, country', 'pickup_contact')}
      {has('named_place') && box('named_place', 'Handover place (named place)', 'e.g. carrier\'s warehouse, Shanghai')}
      {has('delivery_address') && box('delivery_address', 'Delivery address', 'Company, building, street, city, country', 'delivery_contact')}
      {has('cargo_value') && <div className="terms-addr"><div className="grid g2">
        <label className={`f${fe.cargo_value ? ' bad' : ''}`}><span>Cargo value (for insurance){star('cargo_value')}</span>
          <input type="number" min={0} step="0.01" value={f.cargo_value ?? ''} onChange={set('cargo_value')} /><Err m={fe.cargo_value} /></label>
        <label className="f"><span>Currency{star('cargo_value')}</span><select value={f.cargo_value_currency ?? ''} onChange={(e) => setF({ ...f, cargo_value_currency: e.target.value })}><option value="">Choose</option>
          {CURRENCIES.map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select></label>
      </div></div>}
    </div>}
    {[...need].some((k) => k === 'port_of_loading' || k === 'port_of_discharge') && <p className="muted small" style={{ marginBottom: 0 }}>
      {[...need].filter((k) => k.startsWith('port_')).map((k) => k === 'port_of_loading' ? 'Port of loading' : 'Port of discharge').join(' and ')} — fill in under Route below.</p>}
  </div>;
}
