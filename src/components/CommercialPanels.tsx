'use client';
/**
 * Commercials sections of the shipment page (Part E): the three numbers and the stage, rates with comparison,
 * quotations, booking, pre-alert and handover. Each section shows only when its step has come, and only its actions
 * the person may use (the server checks again).
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, fmtDate, fmtDateTime, fmtMoney } from './api';
import { useMe } from './Shell';
import { SendAllRates } from './SendAllRates';
import { AiQuotes } from './AiQuotes';
import { AiRecommend } from './AiRecommend';
import { StatusDot, statusText } from './Presence';
import { EmailButton } from './EmailButton';
import { NewVendorRequest } from './NewVendorRequest';
import { STAGES, PRE_CONFIRM, PREALERT_CHECKS, divisionName, rateSourceName, stageName, progressOf, partiesMissing } from '@/lib/commercialRules';
import { routeLabel, BL_BEFORE_HANDOVER } from '@/lib/routingRules';
import { CURRENCY_CODES } from '@/lib/currency';
import { ModalX } from '@/components/ModalX';
import { AiDock } from '@/components/AiDock';

import { uploadToShipment } from './upload';
export { uploadToShipment };

/** The 13 stages grouped into 5 steps for the progress line (UI redesign); the exact stage shows under the current step. */
const PART: Record<string, string> = { cs: 'Customer Service', ops: 'Operations', docs: 'Documentation' };
const HCOL: Record<string, string> = { cs: 'cs_handler_id', ops: 'ops_handler_id', docs: 'docs_handler_id' };
/** Migration 026: choose or change a job's handler for one part (Customer Service, Operations, Documentation). */
function HandlerPicker({ d, kind, onClose, onDone }: { d: any; kind: 'cs' | 'ops' | 'docs'; onClose: () => void; onDone: () => void }) {
  const [list, setList] = useState<any[] | null>(null);
  const [f, setF] = useState({ user_id: '', reason: '' });
  const [err, setErr] = useState('');
  const cur = d[HCOL[kind]];
  useEffect(() => { api(`/api/job-files/${d.id}/handler/${kind}`).then(setList).catch((e) => setErr(e.message)); }, [d.id, kind]);
  const save = async () => {
    try { await api(`/api/job-files/${d.id}/handler/${kind}`, { body: f }); onDone(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="grid g4" style={{ marginTop: 12 }}>
      {err && <div className="msg err span4">{err}</div>}
      <label className="f"><span>{PART[kind]} handler</span><select value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}>
        <option value="">{list ? 'Choose…' : 'Loading…'}</option>
        {(list ?? []).filter((u) => u.id !== cur).map((u) => <option key={u.id} value={u.id}>{u.full_name} — {u.note}</option>)}</select></label>
      {cur && <label className="f"><span>Why? *</span><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>}
      <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}><button className="btn small" onClick={onClose}>Cancel</button>
        <button className="btn small primary" disabled={!f.user_id || (!!cur && !f.reason.trim())} onClick={save}>Save</button></div>
    </div>
  );
}

/** After handover: who owns each part of the job, and the two handoffs (Ops → Documentation → Ops). */
export function HandlersPanel({ d, reload }: { d: any; reload: () => void }) {
  const [pick, setPick] = useState<'cs' | 'ops' | 'docs' | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (d.stage !== 'handed_over') return null;
  const take = async (what: 'take_ops' | 'take_docs') => {
    setBusy(true); setErr('');
    try { await api(`/api/job-files/${d.id}/handoff`, { body: { what } }); reload(); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const step = async (what: 'do_received' | 'cleared', ask: string) => {
    // point 20: clearing needs the BOE / declaration no. (and the declaration uploaded on the job)
    const reference = what === 'cleared' && d.needs_clearance !== false ? prompt('BOE / declaration number of the clearance:') : '';
    if (reference === null) return;
    const note = prompt(ask); if (note === null) return;
    setBusy(true); setErr('');
    try { await api(`/api/job-files/${d.id}/handoff`, { body: { what, note, reference } }); reload(); } catch (e: any) { setErr(e.message); }
    setBusy(false);
  };
  const clr = d.job_type === 'clearance_delivery';
  const where = clr ? (d.docs_cleared_at ? 'Cleared — raise the transport for delivery' : 'Clearance & Delivery job — with Documentation')
    : d.docs_cleared_at ? `Cleared — ${d.department_name ?? 'Operations'} team arranges collection and delivery` : d.do_received_at ? 'With the Documentation team (DO received)' : `With the ${d.department_name ?? 'Operations'} team (waiting for the DO)`;
  const cell = (kind: 'cs' | 'ops' | 'docs', label: string, name: string | null, can: boolean, show: boolean) => show && (
    <div><span>{label}</span><b>{name ? <><StatusDot s={d.people_status?.[d[HCOL[kind]]]} /> {name}</> : <span className="flag">With the team — anyone can take it</span>}</b>
      {can && pick !== kind && <button className="linkish small" onClick={() => setPick(kind)}>{name ? 'Change' : 'Choose'}</button>}</div>);
  return (
    <div className="panel" style={{ marginBottom: 14 }}>
      <div className="role-head"><h2 style={{ fontSize: 15 }}>Who handles it</h2><span className="muted small">{where}</span><span className="spacer" />
        {d.can?.take_ops && <button className="btn small primary" disabled={busy} onClick={() => take('take_ops')}>Take it (Operations)</button>}
        {d.can?.take_docs && <button className="btn small primary" disabled={busy} onClick={() => take('take_docs')}>Take it (Documentation)</button>}
        {d.can?.do_received && <button className="btn small primary" disabled={busy} onClick={() => step('do_received', 'DO received — any note for Documentation? (optional)')}>DO received — send to Documentation</button>}
        {d.can?.docs_cleared && <button className="btn small primary" disabled={busy} onClick={() => step('cleared', 'Cleared — any note? (optional)')}>{clr ? 'Mark cleared' : 'Cleared — back to Operations'}</button>}
      </div>
      {err && <div className="msg err">{err}</div>}
      {(['cs', 'ops', 'docs'] as const).filter((k) => d.people_status?.[d[HCOL[k]]]?.status === 'leave').map((k) => (
        <div key={k} className="msg warn" style={{ margin: '10px 0 0' }}>{PART[k]}: {statusText(d.people_status[d[HCOL[k]]])} — choose someone to cover with "Change".</div>))}
      <div className="rec-info" style={{ marginTop: 10 }}>
        {cell('cs', 'Customer Service', d.cs_handler_name, !!d.can?.cs_pick, !clr || !!d.cs_handler_name)}
        {cell('ops', `Operations — ${d.department_name ?? ''}`, d.ops_handler_name, !!d.can?.ops_pick, !clr)}
        {cell('docs', clr ? 'Clearance handler' : 'Documentation', d.docs_handler_name, !!d.can?.docs_pick, clr || !!d.do_received_at)}
        {d.docs_division && <div><span>Documentation division</span><b>{({ import_handler: 'Import Handler', export_handler: 'Export Handler', land_handler: 'Land Handler', pro: 'PRO' } as any)[d.docs_division]}</b></div>}
        {d.do_received_at && <div><span>DO received</span><b>{fmtDateTime(d.do_received_at)}</b></div>}
        {d.docs_cleared_at && <div><span>Cleared</span><b>{fmtDateTime(d.docs_cleared_at)}{d.clearance_ref && ` · BOE ${d.clearance_ref}`}</b></div>}
      </div>
      {pick && <HandlerPicker d={d} kind={pick} onClose={() => setPick(null)} onDone={() => { setPick(null); reload(); }} />}
    </div>
  );
}

/** The numbers, the people, and where the shipment stands. */
export function StageHeader({ d, act, reload, go }: { d: any; act?: (b: any, done?: string) => Promise<any>; reload?: () => void; go?: (tab: string) => void }) {
  const { can, lk } = useMe();
  const [re, setRe] = useState<any>(null);
  const [cs, setCs] = useState(false);
  if (!d.enquiry_ref) return null;
  const done = d.stage === 'handed_over';
  const canReassign = act && can('commercial.manage') && !['handed_over', 'lost', 'cancelled'].includes(d.stage);
  const stopped = ['lost', 'cancelled'].includes(d.stage);
  const full = STAGES.filter(([c]) => !['lost', 'cancelled'].includes(c)).map(([c, n]) => n).join(' → ');
  const prog = progressOf(d);
  return (
    <div className="panel rec-head">
      <div className="rec-info">
        {d.job_no && d.job_no !== d.enquiry_ref ? <div><span>Enquiry Ref</span><b>{d.enquiry_ref}</b></div> : null}
        <div><span>Shipping Ref</span><b>{d.shipping_ref ?? '—'}</b></div>
        <div><span>Job No.</span>{d.job_no && d.job_no !== d.enquiry_ref ? <b>{d.job_no}</b> : <b className="muted">After handover</b>}</div>
        <div><span>Division</span><b>{divisionName(d.division)}</b></div>
        <div><span>Salesman</span><b><StatusDot s={d.people_status?.[d.salesman_id]} /> {d.salesman_name ?? '—'}</b></div>
        <div><span>Coordinator</span><b><StatusDot s={d.people_status?.[d.coordinator_id]} /> {d.coordinator_name ?? '—'}</b></div>
        {d.stage !== 'handed_over' && (d.cs_handler_name || d.can?.cs_pick) && <div><span>Customer Service</span><b>{d.cs_handler_name ? <><StatusDot s={d.people_status?.[d.cs_handler_id]} /> {d.cs_handler_name}</> : <span className="flag">To assign</span>}</b>
          {d.can?.cs_pick && !cs && <button className="linkish small" onClick={() => setCs(true)}>{d.cs_handler_id ? 'Change' : 'Choose'}</button>}</div>}
        {canReassign && !re && <button className="linkish small" style={{ alignSelf: 'flex-end' }} onClick={() => setRe({ salesman_id: d.salesman_id ?? '', coordinator_id: d.coordinator_id ?? '', reason: '' })}>Reassign</button>}
      </div>
      {cs && <HandlerPicker d={d} kind="cs" onClose={() => setCs(false)} onDone={() => { setCs(false); reload?.(); }} />}
      {re && <div className="grid g4" style={{ marginTop: 12 }}>
        <label className="f"><span>Salesman</span><select value={re.salesman_id} onChange={(e) => setRe({ ...re, salesman_id: e.target.value })}><option value="">—</option>
          {(lk.salesmen ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label className="f"><span>Coordinator</span><select value={re.coordinator_id} onChange={(e) => setRe({ ...re, coordinator_id: e.target.value })}><option value="">—</option>
          {(lk.coordinators ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        <label className="f"><span>Why? *</span><input value={re.reason} onChange={(e) => setRe({ ...re, reason: e.target.value })} /></label>
        <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}><button className="btn small" onClick={() => setRe(null)}>Cancel</button>
          <button className="btn small primary" disabled={!re.reason.trim()} onClick={async () => { if (await act!({ action: 'reassign', ...re, salesman_id: re.salesman_id || null, coordinator_id: re.coordinator_id || null }, 'Reassigned — both people were told.')) setRe(null); }}>Save</button></div>
      </div>}
      {stopped ? <div className="msg warn" style={{ margin: '14px 0 0' }}>{d.stage === 'lost' ? 'Lost' : 'Cancelled'}: {d.cancel_reason}</div>
        : <div className="rec-progress">
          {/* 26 Nov (Point 16): every step from enquiry to handover, the one next action, and what is still open */}
          <ol className="steps" aria-label={`Progress: ${stageName(d.stage)}`} title={full}>
            {prog.steps.map((s, i) => <li key={s.name} className={s.state}>
              <span className="step-dot">{s.state === 'done' ? '✓' : i + 1}</span>
              <span className="step-name">{s.name}</span>
              {s.sub && <span className="step-sub">{s.sub}</span>}
            </li>)}
          </ol>
          <div className={`next-box${done ? ' ok' : ''}`}>
            <div><span>{done ? 'Done' : 'Next step'}</span><b>{prog.next.text}</b>
              {prog.pending.length > 0 && <div className="next-pending">Open: {prog.pending.join(' · ')}</div>}</div>
            {prog.next.label && (prog.next.href ? <Link className="btn primary small" href={prog.next.href}>{prog.next.label}</Link>
              : go && prog.next.tab && <button className="btn primary small" onClick={() => go(prog.next.tab!)}>{prog.next.label}</button>)}
          </div>
        </div>}
    </div>
  );
}

const rateStatus = (s: string) => s === 'requested' ? 'Waiting for rate' : s === 'quoted' ? 'Quoted' : s === 'confirmed' ? 'Chosen' : s === 'cancelled' ? 'Cancelled' : s;
/** Rates from lines, airlines, agents and the Agent Coordinator, compared side by side; and the quotations. */
export function RatesAndQuotes({ d, reload }: { d: any; reload: () => void }) {
  const { me } = useMe();
  const [ask, setAsk] = useState<null | { sameAs?: { id: string; asked: string[] }; routeId?: string }>(null);
  const [justSent, setJustSent] = useState<Record<string, any>>({});   // 7 Dec (point 15): shown at once, before the reload
  const cost = me.financial_access.buyingView;
  if (d.quotations === null && d.vendor_requests === null) return null;
  const rates = (d.vendor_requests ?? []).filter((r: any) => r.service === 'rate');
  const others = (d.vendor_requests ?? []).filter((r: any) => r.service !== 'rate');
  const groups: any[][] = [];
  for (const r of rates) { const g = r.rate_group && groups.find((x) => x[0].rate_group === r.rate_group); if (g) g.push(r); else groups.push([r]); }
  // 10 Dec: also after the customer confirms, until it is booked (a quotation made without asking an agent first)
  const canAsk = d.can.ask_vendor && (PRE_CONFIRM.includes(d.stage ?? 'enquiry') || (d.stage === 'customer_confirmed' && (!d.booking || d.booking.status === 'cancelled')));
  const [ownRate, setOwnRate] = useState(false);
  // 25 Nov: offer any vendor's rate as its own option on the quotation (the label is what the customer sees)
  const ownOption = async (r: any) => {
    const label = prompt(`Offer ${r.vendor_name}'s rate as its own option.\nShort name the customer sees (never the agent's name), e.g. "MSC direct, 14 days":`,
      [r.carrier, r.routing, r.transit_days ? `${r.transit_days} days` : null].filter(Boolean).join(', '));
    if (label === null) return;
    try { await api(`/api/job-files/${d.id}`, { body: { action: 'route', step: 'own_option', request_id: r.id, label } }); reload(); } catch (e: any) { alert(e.message); }
  };
  // Part G2: with several route options, rates are shown under their option (never compared across options)
  const routes: any[] = d.routes ?? [];
  const sections: [any | null, any[][]][] = routes.length > 1
    ? routes.map((rt) => [rt, groups.filter((g) => g[0].route_id === rt.id)] as [any, any[][]]).concat(groups.some((g) => !routes.some((rt) => rt.id === g[0].route_id)) ? [[null, groups.filter((g) => !routes.some((rt) => rt.id === g[0].route_id))]] : [])
    : [[null, groups]];
  return (
    <div className="panel"><h2>Rates and quotation</h2>
      {d.vendor_requests !== null && <>
        {/* 4 Dec (point 8): before asking the agents — the rates we already have for a similar shipment */}
        {cost && PRE_CONFIRM.includes(d.stage) && <RateHistory fileId={d.id} onUsed={reload} />}
        <h3 className="small" style={{ margin: '6px 0' }}>Rates received</h3>
        {cost && rates.length > 0 && <AiDock id={`rates-${d.id}`}>
          <AiQuotes fileId={d.id} onSaved={reload} />
          <AiRecommend fileId={d.id} onChanged={reload} /></AiDock>}
        {groups.length === 0 && routes.length <= 1 && <p className="muted small">No agent or carrier has been asked for a rate yet.</p>}
        {sections.map(([rt, gs]) => <div key={rt?.id ?? 'all'}>
        {rt && <div className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0 4px', borderTop: '1px solid var(--line-soft)', paddingTop: 8 }}>
          <b>{routeLabel(rt)}</b>{d.selected_route_id === rt.id && <span className="badge" style={{ background: '#22543D' }}>Chosen by customer</span>}<span className="spacer" />
          {canAsk && <button className="linkish" onClick={() => setAsk({ routeId: rt.id })}>Ask for a rate for this option</button>}</div>}
        {rt && gs.length === 0 && <p className="muted small" style={{ margin: '0 0 8px' }}>No rate asked for this option yet.</p>}
        {gs.map((g) => <div key={g[0].rate_group ?? g[0].id} style={{ marginBottom: 12 }}>
          <div className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="muted">{g[0].description.slice(0, 100)}</span><span className="spacer" />
            {d.can.ask_vendor && <SendAllRates requests={g} onDone={reload} />}
            {canAsk && <button className="linkish" onClick={() => setAsk({ sameAs: { id: g[0].id, asked: g.filter((r) => r.status !== 'cancelled').map((r) => r.vendor_id) } })}>+ Ask more</button>}</div>
          <div className="table-wrap"><table className="t"><thead><tr><th>Request</th><th>Agent / carrier</th><th>Source</th>{cost && <th className="num">Rate</th>}
            <th>Transit</th><th>Free days</th><th>ETD</th><th>Routing</th><th>Valid until</th><th>Status</th><th>Email to agent</th>{d.can.ask_vendor && <th />}</tr></thead>
            <tbody>{g.map((r) => <tr key={r.id} className={r.lowest ? 'is-lowest' : ''}>
              <td><Link href={`/vendor-requests/${r.id}`}>{r.request_no}</Link>{r.rate_version > 1 && <div className="muted small">version {r.rate_version}</div>}</td>
              <td>{r.vendor_name}{r.carrier && <div className="muted small">{r.carrier}</div>}{r.lowest && <span className="lowest">Lowest</span>}</td>
              <td className="small">{rateSourceName(r.rate_source)}</td>
              {cost && <td className="num">{r.quoted_cost ? fmtMoney(r.quoted_cost, r.currency) : <span className="muted">waiting</span>}</td>}
              <td>{r.transit_days !== null && r.transit_days !== undefined ? `${r.transit_days} d` : '—'}</td><td>{r.free_days ?? '—'}</td>
              <td>{fmtDate(r.rate_etd)}</td><td className="small">{r.routing ?? '—'}</td><td>{fmtDate(r.rate_valid_until)}</td>
              <td className="small">{rateStatus(r.status)}</td>
              <td className="small"><VendorEmailStatus r={{ ...r, ...(justSent[r.id] ?? {}) }} />
                {d.can.ask_vendor && <ChaseCell r={r} onDone={(x) => { if (x?.status === 'sent') setJustSent({ ...justSent, [r.id]: { email_status: 'sent', email_at: new Date().toISOString(), email_to: x.to.join(', ') } }); reload(); }} />}</td>
              {/* 7 Dec (point 15): the green tick the moment Outlook says it is sent (the page reloads behind it) */}
              {d.can.ask_vendor && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{r.status !== 'cancelled' && <EmailButton kind="vendor_request" id={r.id} className="btn small" label="Email"
                onLogged={(x) => { if (x) setJustSent({ ...justSent, [r.id]: { email_status: x.status, email_at: new Date().toISOString(), email_to: x.to.join(', ') } }); reload(); }} />}
                {cost && canAsk && r.status === 'quoted' && (routes.length <= 1 || rates.some((x: any) => x.id !== r.id && x.route_id === r.route_id && x.status !== 'cancelled')) &&
                  <button className="btn small" style={{ marginLeft: 4 }} title="Offer this rate to the customer as its own option, with its own total" onClick={() => ownOption(r)}>Own option</button>}</td>}</tr>)}</tbody></table></div>
        </div>)}</div>)}
        {others.length > 0 && <p className="small muted">Bookings and other requests: {others.map((r: any, i: number) => <span key={r.id}>{i ? ', ' : ''}<Link href={`/vendor-requests/${r.id}`}>{r.request_no}</Link> ({r.vendor_name}, {r.service})</span>)}</p>}
        {canAsk && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><button className="btn small" onClick={() => setAsk({})}>Ask agents / carriers for a rate</button>
          {cost && <button className="btn small" onClick={() => setOwnRate(true)}>Add a rate I already have</button>}</div>}
      </>}
      {d.quotations !== null && <>
        <h3 className="small" style={{ margin: '14px 0 6px' }}>Quotations</h3>
        {d.quotations.length === 0 && <p className="muted small">No quotation yet.</p>}
        {d.quotations.map((x: any) => <div key={x.id} className="small" style={{ padding: '3px 0' }}><Link href={`/quotations/${x.id}`}><b>{x.quote_no}</b></Link>
          {x.version_no > 1 && <span className="muted"> v{x.version_no}</span>}{' '}
          <span className="badge" style={{ background: x.status_color }}>{x.status_name}</span> <span className="muted">valid until {fmtDate(x.valid_until)}</span></div>)}
        {d.can.quote && <Link className="btn small primary" style={{ marginTop: 6 }} href={`/quotations/new?job_file=${d.id}`}>Make quotation</Link>}
      </>}
      {ownRate && <OwnRate d={d} onClose={() => setOwnRate(false)} onDone={() => { setOwnRate(false); reload(); }} />}
      {ask && <NewVendorRequest jobFileId={d.id} jobNo={d.job_no ?? d.enquiry_ref} sameAs={ask.sameAs} routes={d.routes} routeId={ask.routeId}
        description={[d.origin ?? d.port_of_loading, d.destination ?? d.port_of_discharge].filter(Boolean).join(' → ') + (d.cargo_description ? ` — ${d.cargo_description}` : '') + (d.incoterm ? ` (${d.incoterm})` : '')}
        onClose={() => setAsk(null)} onDone={() => { setAsk(null); reload(); }} />}
    </div>
  );
}

/** 10 Dec: an agent's rate already known (phone, WhatsApp, an old email) — saved as received, so it can be quoted and booked. Nothing is emailed. */
function OwnRate({ d, onClose, onDone }: { d: any; onClose: () => void; onDone: () => void }) {
  const { lk } = useMe();
  const routes: any[] = d.routes ?? [];
  const [f, setF] = useState<any>({ vendor_id: '', quoted_cost: '', currency: 'USD', carrier: '', transit_days: '', free_days: '', rate_valid_until: '',
    route_id: d.selected_route_id ?? '', description: [d.origin ?? d.port_of_loading, d.destination ?? d.port_of_discharge].filter(Boolean).join(' → ') + (d.cargo_description ? ` — ${d.cargo_description}` : '') });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setErr(''); setBusy(true);
    try {
      await api('/api/vendor-requests', { body: { ...f, quoted_cost: String(f.quoted_cost).replace(/,/g, ''), own: true, service: 'rate', job_file_id: d.id, vendor_ids: [f.vendor_id], route_id: f.route_id || undefined, rate_valid_until: f.rate_valid_until || undefined } });
      onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <div className="modal-bg"><div className="modal" role="dialog" aria-label="Add a rate I already have"><ModalX onClose={onClose} />
    <h2>Add a rate I already have</h2>
    <p className="muted small" style={{ marginTop: -6 }}>For a rate the agent already gave you (phone, WhatsApp, an earlier email). It is saved as received — nothing is emailed to the agent.</p>
    {err && <div className="msg err">{err}</div>}
    <div className="grid g2">
      <label className="f"><span>Agent / carrier <em>*</em></span><select value={f.vendor_id} onChange={set('vendor_id')}><option value="">Choose</option>
        {(lk.vendors ?? []).map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
      {routes.length > 1 && <label className="f"><span>Route option <em>*</em></span><select value={f.route_id} onChange={set('route_id')}><option value="">Choose</option>
        {routes.map((r: any) => <option key={r.id} value={r.id}>{routeLabel(r)}</option>)}</select></label>}
      <label className="f"><span>Agent's rate (total) <em>*</em></span><input value={f.quoted_cost} onChange={set('quoted_cost')} inputMode="decimal" /></label>
      <label className="f"><span>Currency</span><select value={f.currency} onChange={set('currency')}>{CURRENCY_CODES.map((c) => <option key={c}>{c}</option>)}</select></label>
      <label className="f"><span>Carrier</span><input value={f.carrier} onChange={set('carrier')} placeholder="e.g. MSC, Emirates" /></label>
      <label className="f"><span>Valid until</span><input type="date" value={f.rate_valid_until} onChange={set('rate_valid_until')} /></label>
      <label className="f"><span>Transit (days)</span><input value={f.transit_days} onChange={set('transit_days')} inputMode="numeric" /></label>
      <label className="f"><span>Free days</span><input value={f.free_days} onChange={set('free_days')} inputMode="numeric" /></label>
      <label className="f span2"><span>What the rate is for <em>*</em></span><textarea rows={2} value={f.description} onChange={set('description')} /></label>
    </div>
    <p className="muted small">To add the split-up (freight, origin, destination charges), open the request after saving and use Revise rate.</p>
    <div className="actions"><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !f.vendor_id || !f.quoted_cost || (routes.length > 1 && !f.route_id)} onClick={save}>Save rate</button></div>
  </div></div>;
}

/** After the customer confirms: book with the chosen agent / carrier, then record the confirmation. */
export function BookingPanel({ d, act, reload }: { d: any; act: (b: any, done?: string) => Promise<unknown>; reload?: () => void }) {
  const { me } = useMe();
  // Part G2: only the option the customer chose can be booked
  const rates = (d.vendor_requests ?? []).filter((r: any) => r.service === 'rate' && r.status !== 'cancelled' && r.quoted_cost !== null
    && (!d.selected_route_id || !r.route_id || r.route_id === d.selected_route_id));
  const preferred = rates.find((r: any) => r.id === d.approved_rate?.id) ?? rates.find((r: any) => r.status === 'confirmed') ?? rates.find((r: any) => r.lowest) ?? rates[0];
  const [b, setB] = useState<any>({ rate_request_id: preferred?.id ?? '', needed_by: '', description: '',
    shipper: d.shipper ?? '', consignee: d.consignee ?? [d.customer_name, d.customer_address].filter(Boolean).join(', '), notify_party: d.notify_party ?? '' });
  const [c, setC] = useState<any>({ booking_reference: '', carrier: d.carrier ?? '', vessel_flight: d.vessel_flight ?? '', voyage: d.voyage ?? '', etd: d.etd ?? '', eta: d.eta ?? '', prealert_expected: '',
    booking_confirmed_on: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' }), port_of_loading: d.port_of_loading ?? '', port_of_discharge: d.port_of_discharge ?? '', booked_equipment: '', routing_type: 'direct' });
  const [bcFile, setBcFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  if (!d.can.book && !d.can.confirm_booking && !d.booking) return null;
  return (
    <div className="panel"><h2>Booking</h2>
      {d.can.book && <Availability d={d} act={act} reload={reload} />}
      {/* 27 Nov: the customer is told by itself when the booking is confirmed */}
      {d.booking_mail_at && <div className="msg ok small">Booking confirmation emailed to the customer {fmtDateTime(d.booking_mail_at)}.</div>}
      {!d.booking_mail_at && d.booking_mail_error && <div className="msg warn small" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>The customer was not emailed about the booking: {d.booking_mail_error}</span>
        <EmailButton kind="job_file" id={d.id} update="shipment_update:booking_confirmed" className="btn small" label="Email customer" /></div>}
      {/* point 16: a change from the line / agent that the customer should hear about */}
      {d.customer_change?.changes?.length > 0 && <div className="msg warn small"><b>Change from the line / agent</b> ({d.customer_change.source}):
        <ul style={{ margin: '4px 0', paddingLeft: 18 }}>{d.customer_change.changes.map((x: any) => <li key={x.key}>{x.label}: <s>{x.old}</s> → <b>{x.new}</b></li>)}</ul>
        {d.customer_change.reason && <div>Reason: {d.customer_change.reason}</div>}
        <EmailButton kind="job_file" id={d.id} update="shipment_update:schedule_change" className="btn small primary" label="Tell the customer" /></div>}
      {/* point 3: only the missing shipper / consignee is asked — 9 Dec: by the person, never by itself; the AI reads the answer */}
      {d.parties_mail_at && <div className="msg ok small">Shipper / consignee details asked from the customer {fmtDateTime(d.parties_mail_at)} — the AI fills them in when they reply.</div>}
      {!d.parties_mail_at && d.stage === 'customer_confirmed' && partiesMissing(d).length > 0 && <div className="msg warn small" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>Still needed from the customer: {partiesMissing(d).map((x) => x.key.replace('_', ' ')).join(', ')}. Nothing is emailed by itself — send it when ready.</span>
        <EmailButton kind="job_file" id={d.id} update="shipment_update:parties_needed" className="btn small" label="Email customer" /></div>}
      {d.booking && <p className="small" style={{ marginTop: 0 }}>Booking request <Link href={`/vendor-requests/${d.booking.id}`}><b>{d.booking.request_no}</b></Link> with {d.booking.vendor_name}
        {' '}— {d.booking.status === 'confirmed' ? <>confirmed{d.booking.vendor_reference && <>, ref. <b>{d.booking.vendor_reference}</b></>}</> : d.booking.status}
        {' '}<EmailButton kind="vendor_request" id={d.booking.id} className="btn small" label="Email booking" /></p>}
      {d.can.book && d.stage === 'customer_confirmed' && <>
        {rates.length === 0 && <p className="muted small">No priced rate on this shipment yet. On the <b>Rates &amp; quotation</b> tab: <b>Ask agents / carriers for a rate</b>, or <b>Add a rate I already have</b>.</p>}
        {rates.length > 0 && <div className="grid g3">
          <label className="f span2"><span>Book with (the rate used)</span><select value={b.rate_request_id} onChange={(e) => setB({ ...b, rate_request_id: e.target.value })}>
            {rates.map((r: any) => <option key={r.id} value={r.id}>{r.vendor_name} — {r.request_no}{me.financial_access.buyingView && r.quoted_cost ? ` — ${fmtMoney(r.quoted_cost, r.currency)}` : ''}{r.lowest ? ' (lowest)' : ''}</option>)}</select></label>
          <label className="f"><span>Confirmation needed by</span><input type="date" value={b.needed_by} onChange={(e) => setB({ ...b, needed_by: e.target.value })} /></label>
          {/* 27 Nov: the parties go in the booking email; the consignee is our customer unless they said otherwise */}
          <label className="f span3"><span>Shipper / supplier for collection <em>*</em></span><textarea rows={2} value={b.shipper} placeholder="Company, address, contact person, phone"
            onChange={(e) => setB({ ...b, shipper: e.target.value })} /></label>
          <label className="f"><span>Consignee</span><textarea rows={2} value={b.consignee} onChange={(e) => setB({ ...b, consignee: e.target.value })} /></label>
          <label className="f span2"><span>Notify party</span><textarea rows={2} value={b.notify_party} placeholder="Same as consignee, or the name and address" onChange={(e) => setB({ ...b, notify_party: e.target.value })} /></label>
          {(!b.shipper.trim() || !b.notify_party.trim()) && <div className="span3 msg warn small" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: 0 }}>
            <span>{[!b.shipper.trim() && 'Shipper details missing', !b.notify_party.trim() && 'notify party not clear'].filter(Boolean).join(' · ')} — the customer did not send them.</span>
            <EmailButton kind="job_file" id={d.id} update="shipment_update:parties_needed" className="btn small" label="Ask the customer" /></div>}
          <label className="f span3"><span>Booking instructions (optional)</span><textarea rows={2} value={b.description} onChange={(e) => setB({ ...b, description: e.target.value })}
            placeholder="Shipper, cargo ready date, special handling…" /></label>
        </div>}
        {rates.length > 0 && <button className="btn primary small" onClick={() => act({ action: 'book', ...b }, 'Booking request sent — email it to the agent / carrier')}>Send booking request</button>}
      </>}
      {d.can.confirm_booking && <>
        <h3 className="small" style={{ margin: '12px 0 6px' }}>Booking confirmed by the agent / carrier</h3>
        <div className="grid g3">
          <label className="f"><span>Carrier booking ref. <em>*</em></span><input value={c.booking_reference} onChange={(e) => setC({ ...c, booking_reference: e.target.value })} /></label>
          <label className="f"><span>Line / airline</span><input value={c.carrier} onChange={(e) => setC({ ...c, carrier: e.target.value })} /></label>
          <label className="f"><span>{d.mode === 'air' ? 'Flight' : 'Vessel'}</span><input value={c.vessel_flight} onChange={(e) => setC({ ...c, vessel_flight: e.target.value })} /></label>
          {d.mode !== 'air' && <label className="f"><span>Voyage</span><input value={c.voyage} onChange={(e) => setC({ ...c, voyage: e.target.value })} /></label>}
          <label className="f"><span>ETD</span><input type="date" value={c.etd} onChange={(e) => setC({ ...c, etd: e.target.value })} /></label>
          <label className="f"><span>ETA</span><input type="date" value={c.eta} onChange={(e) => setC({ ...c, eta: e.target.value })} /></label>
          <label className="f"><span>Pre-alert expected on</span><input type="date" value={c.prealert_expected} onChange={(e) => setC({ ...c, prealert_expected: e.target.value })} /></label>
          <label className="f"><span>Confirmed on</span><input type="date" value={c.booking_confirmed_on} onChange={(e) => setC({ ...c, booking_confirmed_on: e.target.value })} /></label>
          <label className="f"><span>Port of loading</span><input value={c.port_of_loading} onChange={(e) => setC({ ...c, port_of_loading: e.target.value })} /></label>
          <label className="f"><span>Port of discharge</span><input value={c.port_of_discharge} onChange={(e) => setC({ ...c, port_of_discharge: e.target.value })} /></label>
          {d.mode !== 'air' && <label className="f"><span>Containers booked</span><input value={c.booked_equipment} placeholder="e.g. 2 x 40HC" onChange={(e) => setC({ ...c, booked_equipment: e.target.value })} /></label>}
          <label className="f"><span>Direct or via</span><select value={c.routing_type} onChange={(e) => setC({ ...c, routing_type: e.target.value })}>
            <option value="direct">Direct</option><option value="via">Via / transshipment</option></select></label>
          <label className="f"><span>Booking confirmation (file)</span><input type="file" accept=".pdf,.jpg,.png,.msg,.eml" onChange={(e) => setBcFile(e.target.files?.[0] ?? null)} /></label>
        </div>
        {(() => { const miss = [['Vessel', c.vessel_flight], ['ETD', c.etd], ['ETA', c.eta], ...(d.mode !== 'air' ? [['Containers booked', c.booked_equipment]] : [])].filter(([, v]) => !String(v ?? '').trim()).map(([k]) => k);
          return miss.length > 0 && <p className="small" style={{ color: '#B7791F', margin: '4px 0' }}>Still missing — chase the carrier / agent: {miss.join(', ')}</p>; })()}
        <button className="btn primary small" disabled={!c.booking_reference.trim() || busy} onClick={async () => {
          setBusy(true);
          try { const document_id = bcFile ? await uploadToShipment(d.id, bcFile, 'booking_confirmation', 'Booking confirmation') : undefined;
            await act({ action: 'confirm-booking', ...c, document_id }, 'Booking confirmed — now waiting for the vessel details, BL draft and pre-alert'); }
          catch (e: any) { alert(e.message); } finally { setBusy(false); } }}>Save booking confirmation</button>
      </>}
    </div>
  );
}

/**
 * 26 Nov (Point 13): before booking, the vendor who gave the approved rate confirms space and rate. Their reply is read by the
 * AI; the person can always record or correct it. Nothing changes the customer's approved option by itself.
 */
function Availability({ d, act, reload }: { d: any; act: (b: any, done?: string) => Promise<unknown>; reload?: () => void }) {
  const [no, setNo] = useState<{ reason: string; alternative: string } | null>(null);
  const a = d.availability, r = d.approved_rate;
  if (!r) return null;
  const sel = (d.routes ?? []).find((x: any) => x.id === d.selected_route_id);
  const approved = `Customer approved ${sel ? `Option ${sel.option_no}${sel.label ? ` – ${sel.label}` : ''}` : 'the quotation'}`;
  const ask = (label: string, cls = 'btn small primary') => <EmailButton kind="vendor_request" id={r.id} update="availability_check" className={cls} label={label} onLogged={reload} />;
  const box = (tone: string, children: React.ReactNode) => <div className={`msg ${tone}`} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>{children}</div>;
  return (
    <div style={{ marginBottom: 12 }} role="region" aria-label="Agent availability">
      {!a && <p className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 4px' }}>
        <span><b>{approved}.</b> Optional: ask {r.vendor_name} to confirm space and rate before you book.</span>{ask('Ask availability first', 'btn small')}</p>}
      {a?.status === 'sent' && !no && box('warn', <><span>Waiting for {a.vendor_name} to confirm availability — asked {fmtDateTime(a.sent_at)}. Their reply is read automatically.</span><span className="spacer" />
        <button className="btn small" onClick={() => act({ action: 'availability', result: 'confirmed' }, 'Availability confirmed — go ahead with the booking')}>Agent confirmed</button>
        <button className="btn small" onClick={() => setNo({ reason: '', alternative: '' })}>Not available</button></>)}
      {no && <div className="grid g3" style={{ marginBottom: 8 }}>
        <label className="f"><span>What the agent said <em>*</em></span><input value={no.reason} placeholder="e.g. vessel full, rate no longer valid" onChange={(e) => setNo({ ...no, reason: e.target.value })} /></label>
        <label className="f"><span>What they offer instead (optional)</span><input value={no.alternative} placeholder="e.g. next vessel 12 Dec, USD 50 more" onChange={(e) => setNo({ ...no, alternative: e.target.value })} /></label>
        <div style={{ display: 'flex', gap: 6, alignItems: 'end' }}><button className="btn small" onClick={() => setNo(null)}>Cancel</button>
          <button className="btn small primary" disabled={!no.reason.trim()} onClick={async () => { if (await act({ action: 'availability', result: 'unavailable', ...no }, 'Recorded — ask for the next sailing and tell the customer')) setNo(null); }}>Save</button></div>
      </div>}
      {a?.status === 'confirmed' && box('ok', <span>{a.vendor_name} confirmed availability{a.answer_source === 'ai' ? ' (read from their reply)' : a.answered_by_name ? ` (recorded by ${a.answered_by_name})` : ''}. Book at the agreed rate below.</span>)}
      {a?.status === 'unavailable' && <>
        {box('warn', <span><b>Not available:</b> {a.reason}{a.alternative && <> · <b>Offered:</b> {a.alternative}</>}{a.answer_source === 'ai' && ' (read from their reply)'}. The customer's approved option is not changed.</span>)}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <EmailButton kind="vendor_request" id={r.id} update="availability_followup" className="btn small primary" label="Ask the agent for the next sailing" />
          <EmailButton kind="job_file" id={d.id} update="shipment_update:space_unavailable" className="btn small" label="Tell the customer" />
          {ask('Ask availability again', 'btn small')}
        </div></>}
    </div>
  );
}

/** The pre-alert: expected date and follow-up, received (file + details), correction, verified against the booking. */
export function PrealertPanel({ d, act, onError }: { d: any; act: (b: any, done?: string) => Promise<unknown>; onError: (m: string) => void }) {
  const p = d.prealert;
  const air = d.mode === 'air';
  const [r, setR] = useState<any>({ source: air ? 'airline' : 'shipping_line', vessel_flight: d.vessel_flight ?? '', voyage: d.voyage ?? '', containers: d.containers.map((k: any) => k.container_no).join(', '),
    mbl_mawb: d.mbl_mawb ?? '', hbl_hawb: d.hbl_hawb ?? '', etd: d.etd ?? '', eta: d.eta ?? '' });
  const [file, setFile] = useState<File | null>(null);
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  if (!p && !d.can.prealert) return null;
  const receive = async () => {
    setBusy(true);
    try {
      const document_id = file ? await uploadToShipment(d.id, file, 'prealert', 'Pre-alert') : undefined;
      await act({ action: 'prealert', step: 'receive', ...r, document_id }, 'Pre-alert recorded — check it against the booking');
      setFile(null);
    } catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  const needed = PREALERT_CHECKS.filter(([k]) => !(air && (k === 'check_voyage' || k === 'check_containers')));
  const booked: Record<string, string> = { check_vessel: d.vessel_flight, check_voyage: d.voyage, check_containers: d.containers.map((k: any) => k.container_no).join(', '),
    check_bl: [d.mbl_mawb, d.hbl_hawb].filter(Boolean).join(' / '), check_etd: fmtDate(d.etd), check_eta: fmtDate(d.eta) };
  const said: Record<string, string> = p ? { check_vessel: p.vessel_flight, check_voyage: p.voyage, check_containers: p.containers, check_bl: [p.mbl_mawb, p.hbl_hawb].filter(Boolean).join(' / '),
    check_etd: fmtDate(p.etd), check_eta: fmtDate(p.eta) } : {};
  const status = !p ? 'Awaited' : p.status === 'awaited' ? 'Awaited' : p.status === 'received' ? 'Received — to verify' : p.status === 'correction' ? 'Correction requested' : 'Verified';
  return (
    <div className="panel"><h2>Pre-alert</h2>
      <p className="small" style={{ marginTop: 0 }}>Status: <b>{status}</b>{p?.expected_date && <> · expected {fmtDate(p.expected_date)}</>}{p?.follow_up_date && <> · follow up {fmtDate(p.follow_up_date)}</>}
        {p?.received_at && <> · received {fmtDateTime(p.received_at)}</>}{p?.verified_at && <> · verified by {p.verified_by_name} {fmtDateTime(p.verified_at)}</>}</p>
      {p?.status === 'correction' && <div className="msg warn small">Correction asked: {p.correction_note}</div>}
      {/* point 17: what the AI found comparing the agent's documents with the booking */}
      {p?.ai_check && p.status !== 'verified' && (p.ai_check.diffs?.length > 0 || p.ai_check.missing?.length > 0) && <div className="ai-box small"><span className="ai-tag">AI</span> <b>Checked against the booking</b>
        {p.ai_check.diffs?.length > 0 && <table className="t compact" style={{ marginTop: 4 }}><thead><tr><th>Detail</th><th>Our shipment</th><th>Documents say</th></tr></thead>
          <tbody>{p.ai_check.diffs.map((x: any, i: number) => <tr key={i} className="loss"><td>{x.field}</td><td>{x.ours}</td><td>{x.theirs}</td></tr>)}</tbody></table>}
        {p.ai_check.missing?.length > 0 && <div>Not shown on the documents: {p.ai_check.missing.join(', ')}</div>}</div>}
      {p?.ai_check && !p.ai_check.diffs?.length && !p.ai_check.missing?.length && <div className="msg ok small">The AI read the pre-alert: everything matches the booking.</div>}
      {(d.vendor_invoices ?? []).length > 0 && <VendorInvoices d={d} act={act} />}
      {d.can.prealert && p?.status !== 'verified' && <>
        {(!p || ['awaited', 'correction'].includes(p.status)) && <>
          <div className="grid g3">
            <label className="f"><span>From</span><select value={r.source} onChange={(e) => setR({ ...r, source: e.target.value })}>
              <option value="shipping_line">Shipping line</option><option value="airline">Airline</option><option value="agent">Agent</option><option value="other">Other</option></select></label>
            <label className="f span2"><span>Pre-alert file (PDF, email, image)</span><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
            <label className="f"><span>{air ? 'Flight' : 'Vessel'}</span><input value={r.vessel_flight} onChange={(e) => setR({ ...r, vessel_flight: e.target.value })} /></label>
            {!air && <label className="f"><span>Voyage</span><input value={r.voyage} onChange={(e) => setR({ ...r, voyage: e.target.value })} /></label>}
            {!air && <label className="f"><span>Containers</span><input value={r.containers} onChange={(e) => setR({ ...r, containers: e.target.value.toUpperCase() })} placeholder="MSCU1234565, …" /></label>}
            <label className="f"><span>{air ? 'MAWB' : 'MBL'}</span><input value={r.mbl_mawb} onChange={(e) => setR({ ...r, mbl_mawb: e.target.value })} /></label>
            <label className="f"><span>{air ? 'HAWB' : 'HBL'}</span><input value={r.hbl_hawb} onChange={(e) => setR({ ...r, hbl_hawb: e.target.value })} /></label>
            <label className="f"><span>ETD</span><input type="date" value={r.etd} onChange={(e) => setR({ ...r, etd: e.target.value })} /></label>
            <label className="f"><span>ETA</span><input type="date" value={r.eta} onChange={(e) => setR({ ...r, eta: e.target.value })} /></label>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="btn primary small" disabled={busy} onClick={receive}>{busy ? 'Saving…' : p?.status === 'correction' ? 'Corrected pre-alert received' : 'Pre-alert received'}</button>
            {/* point 2: the pre-alert is followed up once the vessel / flight has sailed */}
            {(d.atd || d.stage !== 'booking_confirmed') && <button className="btn small" onClick={() => { const dt = prompt('Expected date (YYYY-MM-DD):', p?.expected_date ?? ''); if (dt !== null) act({ action: 'prealert', step: 'expected', expected_date: dt, follow_up_date: dt }, 'Follow-up saved'); }}>Set expected / follow-up date</button>}
          </div>
        </>}
        {p?.status === 'received' && <>
          <p className="small">Tick each line once the pre-alert matches the booking (or the change is accepted).</p>
          <div className="table-wrap"><table className="t"><thead><tr><th>Check</th><th>Booking / shipment</th><th>Pre-alert says</th><th>OK</th></tr></thead>
            <tbody>{needed.map(([k, n]) => <tr key={k} className={booked[k] && said[k] && booked[k] !== said[k] ? 'loss' : ''}><td>{n}</td><td>{booked[k] || '—'}</td><td>{said[k] || '—'}</td>
              <td><input type="checkbox" checked={!!checks[k]} onChange={(e) => setChecks({ ...checks, [k]: e.target.checked })} aria-label={`${n} checked`} /></td></tr>)}</tbody></table></div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            <button className="btn primary small" disabled={!needed.every(([k]) => checks[k])} onClick={() => act({ action: 'prealert', step: 'verify', ...checks }, 'Pre-alert verified — create the operational job')}>Verified</button>
            <button className="btn small" onClick={() => { const note = prompt('What has to be corrected?'); if (note) act({ action: 'prealert', step: 'correction', note }, 'Correction requested'); }}>Ask for a correction</button>
          </div>
        </>}
      </>}
    </div>
  );
}

/** The operational job: type the Job No. from the ERP; the same record goes to Operations. */
export function HandoverPanel({ d, act }: { d: any; act: (b: any, done?: string) => Promise<unknown> }) {
  const [h, setH] = useState({ job_no: '', notes: '', skip_prealert_reason: '', bl_override_reason: '' });
  const { can } = useMe();
  const blNeeded = BL_BEFORE_HANDOVER.includes(d.division) && d.bl_status !== 'customer_confirmed';
  if (!d.can.handover) return null;
  const early = d.stage !== 'prealert_verified';
  return (
    <div className="panel warnbox"><h2>Create the operational job</h2>
      <p className="small" style={{ marginTop: 0 }}>Type the Job No. created in the ERP. This same record becomes the operational job and goes to Operations
        (documents, PRO, transport, warehouse, delivery and closing). The Enquiry Ref and Shipping Ref stay linked to it.</p>
      {early && <div className="msg warn small">The pre-alert is not verified yet. As Commercials Manager you can still create the job — say why.</div>}
      <div className="grid g3">
        <label className="f"><span>Job No. (from the ERP) <em>*</em></span><input value={h.job_no} onChange={(e) => setH({ ...h, job_no: e.target.value })} maxLength={40} /></label>
        <label className="f span2"><span>Handover notes for Operations</span><input value={h.notes} onChange={(e) => setH({ ...h, notes: e.target.value })} /></label>
        {early && <label className="f span3"><span>Why before the pre-alert? <em>*</em></span><input value={h.skip_prealert_reason} onChange={(e) => setH({ ...h, skip_prealert_reason: e.target.value })} /></label>}
        {blNeeded && (can('commercial.manage')
          ? <label className="f span3"><span>The customer has not confirmed the BL draft — why hand over now? <em>*</em></span><input value={h.bl_override_reason} onChange={(e) => setH({ ...h, bl_override_reason: e.target.value })} /></label>
          : <p className="small span3" style={{ color: '#C53030', margin: 0 }}>For {divisionName(d.division)}, the customer must confirm the BL draft before handover. A Commercials Manager can override with a reason.</p>)}
      </div>
      <button className="btn primary small" disabled={!h.job_no.trim()} onClick={() => confirm(`Create Job No. ${h.job_no.trim()} and hand over to Operations?`)
        && act({ action: 'handover', ...h }, `Job No. ${h.job_no.trim()} created — handed over to Operations`)}>Create job and hand over</button>
    </div>
  );
}

/** For a Sea LCL shipment: the consolidation (container, MBL) it sits in, and its own HBL and cargo status. */
export function LclPanel({ d }: { d: any }) {
  if (d.mode !== 'sea_lcl') return null;
  const l = d.lcl;
  return (
    <div className="panel"><h2>LCL consolidation</h2>
      {!l ? <p className="muted small" style={{ margin: 0 }}>Not in a consolidation yet.{d.stage && ['customer_confirmed', 'booking_requested', 'booking_confirmed', 'prealert_awaited', 'prealert_received', 'prealert_verified', 'handed_over'].includes(d.stage)
        && ' It can be added from LCL management → the consolidation → House shipments.'}</p>
        : <dl className="kv">
          <dt>Consolidation</dt><dd><Link href={`/lcl/${l.id}`}><b>{l.con_ref}</b></Link></dd>
          <dt>Container</dt><dd>{l.container_no ?? '—'}</dd><dt>Master BL</dt><dd>{l.mbl_no ?? '—'}</dd><dt>House BL</dt><dd>{l.hbl_no ?? '—'}</dd>
          <dt>Cargo</dt><dd>{l.receiving_status === 'discrepancy' ? 'Received with differences' : l.receiving_status} · {l.stuffing_status === 'shut_out' ? 'shut out' : l.stuffing_status === 'stuffed' ? 'stuffed' : 'not stuffed'}</dd>
          <dt>Departure / arrival</dt><dd>{fmtDate(l.atd ?? l.etd)} → {fmtDate(l.ata ?? l.eta)}</dd></dl>}
    </div>
  );
}

/**
 * 7 Dec (point 11): the follow-up of an agent who has not answered — "Send reminder" when one is due (2 working hours, then 3),
 * two at most, and "Stop reminders". Nothing is sent by itself.
 */
function ChaseCell({ r, onDone }: { r: any; onDone: (x?: { status: 'sent' | 'prepared'; to: string[] }) => void }) {
  // 8 Dec (point 2): a reminder can be sent by hand at any time while the rate is awaited; the automatic 2h / 3h prompts stay as they were
  if (r.service !== 'rate' || r.status !== 'requested') return null;
  const auto = !!r.chase_from && !r.replied && !r.reminders_off && r.reminders_sent < 2;
  const due = auto && r.reminder_due_told > r.reminders_sent;
  const stop = async () => { if (!confirm('Stop the automatic reminders for this request?')) return; try { await api(`/api/vendor-requests/${r.id}`, { body: { what: 'stop_reminders' } }); onDone(); } catch (e: any) { alert(e.message); } };
  return <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
    {due ? <span className="flag">No reply — reminder {r.reminders_sent + 1} of 2 due</span>
      : <span className="muted">{r.replied ? 'The agent has replied' : r.reminders_off ? 'Automatic reminders stopped' : r.reminders_sent >= 2 ? '2 automatic reminders sent'
        : r.reminders_sent ? `Reminder ${r.reminders_sent} sent — waiting` : r.chase_from ? 'Waiting for a reply' : 'Not emailed from the CRM yet'}</span>}
    <EmailButton kind="vendor_request" id={r.id} update="agent_reminder" className={`btn small${due ? ' primary' : ''}`} label="Send reminder" onLogged={onDone} />
    {auto && <button type="button" className="linkish" onClick={stop}>Stop automatic reminders</button>}</div>;
}

/** 26 Nov: has the vendor been emailed? The last email to them: Sent (when, to whom), Failed, Opened in email program, or Not sent. */
function VendorEmailStatus({ r }: { r: any }) {
  const st = r.email_status;
  const [txt, color, icon] = st === 'sent' ? ['Sent', '#2F855A', '✓'] : st === 'failed' ? ['Failed', '#C53030', '!'] : st === 'prepared' ? ['Opened in email program', '#B7791F', '…'] : ['Not sent', '#6B7280', '–'];
  return <span title={r.email_to ? `To ${r.email_to}` : undefined} style={{ display: 'inline-flex', flexDirection: 'column', gap: 1 }}>
    <span style={{ color, fontWeight: 600, whiteSpace: 'nowrap' }}>{icon} {txt}</span>
    {st && <span className="muted" style={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.email_at)}</span>}
    {st && r.email_to && <span className="muted" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.email_to}</span>}</span>;
}

/** Point 17 (1 Dec): the vendor's invoice against the agreed rate — agreed, invoiced, difference; a person accepts, rejects or queries. */
function VendorInvoices({ d, act }: { d: any; act: (b: any, done?: string) => Promise<unknown> }) {
  const decide = (id: string, decision: string) => {
    const note = decision === 'accepted' ? '' : prompt(decision === 'rejected' ? 'Why is it rejected?' : 'What do you ask the agent?');
    if (decision !== 'accepted' && !note) return;
    act({ action: 'invoice-check', check_id: id, decision, note }, `Invoice ${decision}`);
  };
  return <div style={{ marginTop: 8 }}>{d.vendor_invoices.map((x: any) => <div key={x.id} className={Number(x.difference) || x.issues?.length ? 'msg warn small' : 'msg ok small'}>
    <b>Agent invoice</b>{x.invoice_no && ` ${x.invoice_no}`}{x.file_name && <> · <a href={`/api/jf-files/${x.document_id}`} target="_blank" rel="noreferrer">{x.file_name}</a></>}
    <table className="t compact" style={{ margin: '4px 0' }}><tbody>
      <tr><td>Agreed</td><td className="num">{x.currency} {Number(x.agreed_total).toLocaleString()}</td></tr>
      <tr><td>Invoiced</td><td className="num">{x.invoiced_total === null ? '—' : `${x.currency} ${Number(x.invoiced_total).toLocaleString()}`}</td></tr>
      <tr><td><b>Difference</b></td><td className="num"><b>{x.difference === null ? '—' : `${Number(x.difference) > 0 ? '+' : ''}${x.currency} ${Number(x.difference).toLocaleString()}`}</b></td></tr></tbody></table>
    {x.issues?.length > 0 && <ul style={{ margin: '2px 0', paddingLeft: 18 }}>{x.issues.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>}
    {x.status !== 'pending' && <div>{x.status === 'accepted' ? 'Accepted' : x.status === 'rejected' ? 'Rejected' : 'Queried'} by {x.decided_by_name} {fmtDateTime(x.decided_at)}{x.note && ` — ${x.note}`}</div>}
    {['pending', 'queried'].includes(x.status) && d.can.edit && <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
      <button className="btn small primary" onClick={() => decide(x.id, 'accepted')}>Accept</button>
      <button className="btn small" onClick={() => decide(x.id, 'rejected')}>Reject</button>
      <button className="btn small" onClick={() => decide(x.id, 'queried')}>Query</button></div>}
  </div>)}</div>;
}

/** 4 Dec (point 8): "Previous vendor rate available" — similar shipments, valid or expired, reused only after you confirm. */
function RateHistory({ fileId, onUsed }: { fileId: string; onUsed: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [all, setAll] = useState(false);
  useEffect(() => { api(`/api/job-files/${fileId}/rate-history`).then(setD).catch(() => setD(null)); }, [fileId]);
  if (!d?.rates?.length) return null;
  const use = async (r: any) => {
    if (!window.confirm(`Use the earlier rate from ${r.vendor_name}: ${fmtMoney(String(r.quoted_cost), r.currency)}${r.rate_valid_until ? `, valid until ${fmtDate(r.rate_valid_until)}` : ''}?\n\nIt is added to this enquiry as their rate (from ${r.request_no}, ${r.file_ref}). Check the differences shown first.`)) return;
    setErr('');
    try { await api(`/api/job-files/${fileId}/rate-history`, { body: { vendor_request_id: r.id, confirm: true } }); onUsed(); setD({ rates: d.rates.filter((x: any) => x.id !== r.id) }); }
    catch (e: any) { setErr(e.message); }
  };
  const shown = all ? d.rates : d.rates.slice(0, 3);
  return <div className="ai-box small" style={{ marginBottom: 10 }}><span className="ai-tag">AI</span> <b>Previous agent rate available</b>
    <span className="muted"> — for a similar shipment. Check it before asking the agents again.</span>
    {err && <div className="msg err small">{err}</div>}
    {shown.map((r: any) => <div key={r.id} style={{ borderTop: '1px solid var(--line-soft)', padding: '6px 0' }}>
      <div><b>{r.vendor_name}</b> quoted <b>{fmtMoney(String(r.quoted_cost), r.currency)}</b> · {r.pol} → {r.pod} · {r.containers || [r.weight && `${r.weight} kg`, r.volume && `${r.volume} CBM`].filter(Boolean).join(', ') || '—'}
        {' '}{r.valid === false ? <span className="badge" style={{ background: '#9B2C2C' }}>Expired {fmtDate(r.rate_valid_until)}</span>
          : r.valid ? <span className="badge" style={{ background: '#22543D' }}>Valid until {fmtDate(r.rate_valid_until)}</span>
          : <span className="badge" style={{ background: '#B7791F' }}>No validity given</span>}</div>
      <div className="muted">Received {fmtDate(String(r.received_at).slice(0, 10))} · <a href={`/job-files/${r.file_id}`} target="_blank" rel="noreferrer">{r.file_ref}</a>
        {r.quote_no && <> · quotation {r.quote_no}</>} · rate {r.request_no}{r.cargo && <> · {r.cargo}</>} · {r.score}% alike</div>
      {r.differences.length > 0 && <div className="flag" style={{ display: 'block', whiteSpace: 'normal', marginTop: 2 }}>Differs: {r.differences.join(' · ')}</div>}
      {r.valid !== false && <button className="btn small" style={{ marginTop: 4 }} onClick={() => use(r)}>Use this rate</button>}
    </div>)}
    {d.rates.length > 3 && <button className="linkish" style={{ color: 'var(--navy-700)', margin: 0 }} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${d.rates.length}`}</button>}
  </div>;
}
