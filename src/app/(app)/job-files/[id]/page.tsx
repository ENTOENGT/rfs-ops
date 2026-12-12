'use client';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { api, fmtDate, fmtDateTime, fmtMoney } from '@/components/api';
import { EmailButton } from '@/components/EmailButton';
import { AskDialog } from '@/components/AskDialog';
import { DeleteDialog } from '@/components/DeleteDialog';
import { EmailsPanel } from '@/components/EmailsPanel';
import { RoutesPanel, VesselPanel, BlPanel } from '@/components/RoutingPanels';
import { useMe } from '@/components/Shell';
import { JobFileFields } from '@/components/JobFileForm';
import JobFileDocs from '@/components/JobFileDocs';
import { CONTAINER_TYPES, JF_STATUSES, label, DIRECTIONS, MODES } from '@/lib/jobfileRules';
import { PRE_CONFIRM } from '@/lib/commercialRules';
import { typedLines, DIM_UNITS } from '@/lib/cargoRules';
import { noVessel } from '@/lib/jobfileRules';
import { INCOTERM_INFO } from '@/lib/incotermRules';
import { TeamChat } from '@/components/TeamChat';
import { AiSuggestions } from '@/components/AiSuggestions';
import { CostSheet } from '@/components/CostSheet';
import { HsCheck } from '@/components/HsCheck';
import { PastJobHints } from '@/components/PastJobHints';
import { AiBooking, TrackBox } from '@/components/AiBooking';
import { StageHeader, HandlersPanel, RatesAndQuotes, BookingPanel, PrealertPanel, HandoverPanel, LclPanel } from '@/components/CommercialPanels';

const RUN_STATUS: Record<string, string> = { pending: 'Waiting', assigned: 'Assigned', collected: 'Collected', delivered: 'Delivered', failed: 'Could not complete', cancelled: 'Cancelled' };
const EDIT_KEYS = ['customer_id', 'direction', 'mode', 'needs_clearance', 'needs_transport', 'needs_warehouse', 'customer_reference', 'shipper', 'consignee',
  'notify_party', 'origin', 'destination', 'port_of_loading', 'port_of_discharge', 'carrier', 'vessel_flight', 'voyage', 'booking_reference', 'mbl_mawb',
  'hbl_hawb', 'incoterm', 'pickup_address', 'pickup_contact', 'named_place', 'delivery_address', 'delivery_contact', 'cargo_value', 'cargo_value_currency', 'etd', 'eta', 'atd', 'ata', 'packages', 'gross_weight_kg', 'volume_cbm', 'chargeable_weight_kg', 'cargo_description', 'remarks',
  'job_type', 'origin_agent_id', 'destination_agent_id', 'origin_is_us', 'destination_is_us',   // migration 026
  'enquiry_details'];   // migration 028

function Milestones({ d, act }: { d: any; act: (b: any) => Promise<unknown> }) {
  const [planned, setPlanned] = useState<Record<string, string>>({});
  return (
    <div className="panel"><h2>Milestones</h2>
      <div className="table-wrap"><table className="t">
        <thead><tr><th>Step</th><th>Planned</th><th>Actual</th><th>Remarks</th>{d.can.edit && <th />}</tr></thead>
        <tbody>{d.milestones.map((m: any) => <tr key={m.id}>
          <td>{m.actual_at ? '✓ ' : ''}<b>{m.name}</b></td>
          <td>{d.can.edit ? <input type="date" style={{ width: 150 }} value={planned[m.id] ?? m.planned_date ?? ''}
            onChange={(e) => setPlanned({ ...planned, [m.id]: e.target.value })}
            onBlur={(e) => e.target.value !== (m.planned_date ?? '') && act({ action: 'milestone', milestone_id: m.id, planned_date: e.target.value })} /> : fmtDate(m.planned_date)}</td>
          <td>{m.actual_at ? <>{fmtDateTime(m.actual_at)}<div className="muted small">{m.updated_by_name}</div></> : <span className="muted">—</span>}</td>
          <td className="small">{m.remarks ?? ''}</td>
          {d.can.edit && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
            {m.actual_at
              ? <button className="btn small" onClick={() => confirm(`Mark "${m.name}" as not done?`) && act({ action: 'milestone', milestone_id: m.id, done: false })}>Undo</button>
              : <button className="btn small primary" onClick={() => {
                  const remarks = prompt(`"${m.name}" done now. Remarks (optional):`, '');
                  if (remarks !== null) act({ action: 'milestone', milestone_id: m.id, done: true, remarks });
                }}>Done</button>}</td>}
        </tr>)}</tbody></table></div>
      <p className="muted small" style={{ marginBottom: 0 }}>Marking departure or arrival done also fills the actual departure / arrival date.</p>
    </div>
  );
}

/** The tab that holds the next piece of work for the current stage. */
function defaultTab(d: any, show: Record<string, boolean>) {
  const st = d.status === 'enquiry' ? d.stage : null;
  const want = st === 'enquiry' || st === 'cargo_awaited' ? 'rates'   // 27 Nov: straight to rates; Routing options is there when several routes are quoted
    : ['rates_requested', 'rates_received', 'quotation_draft', 'pending_approval', 'sent_to_customer'].includes(st) ? 'rates'
    : ['customer_confirmed', 'booking_requested'].includes(st) ? 'booking'
    : st === 'booking_confirmed' ? 'vessel' : 'overview';
  return show[want] ? want : 'overview';
}

export default function JobFile({ params }: { params: { id: string } }) {
  const { can, me } = useMe();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  // 8 Dec: reasons asked in the page, not a browser pop-up (those can be blocked); point 5: Superadmin delete
  const [asking, setAsking] = useState<null | { title: string; run: (t: string) => Promise<void> }>(null);
  const [deleting, setDeleting] = useState(false);
  const askThen = (title: string, run: (t: string) => Promise<unknown>) => setAsking({ title, run: async (t) => { await run(t); setAsking(null); } });
  const [edit, setEdit] = useState<any>(null);
  const [cont, setCont] = useState({ container_no: '', size_type: '40HC', seal_no: '' });
  const [note, setNote] = useState('');
  const [emailsKey, setEmailsKey] = useState(0);
  const [tabSel, setTabSel] = useState<string | null>(null);
  useEffect(() => { try { const t = new URLSearchParams(window.location.search).get('tab'); if (t) setTabSel(t); } catch { /* none */ } }, []);   // ?tab=chat from My chats
  const [more, setMore] = useState(false);
  const [room, setRoom] = useState(7);
  useEffect(() => {
    const fit = () => setRoom(window.innerWidth >= 1400 ? 8 : window.innerWidth >= 1000 ? 6 : window.innerWidth >= 760 ? 5 : 3);
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest?.('.tab-more')) setMore(false); };
    fit(); window.addEventListener('resize', fit); document.addEventListener('mousedown', close);
    return () => { window.removeEventListener('resize', fit); document.removeEventListener('mousedown', close); };
  }, []);
  useEffect(() => { const go = () => { const h = window.location.hash.slice(1); if (h) setTabSel(h); }; go();
    window.addEventListener('hashchange', go); return () => window.removeEventListener('hashchange', go); }, []);   // 7 Dec: a notification opens its tab
  // 26 Nov: the automatic "Enquiry received" email after saving from an email — a short note, once
  useEffect(() => {
    const a = new URLSearchParams(window.location.search).get('ack');
    if (a === 'sent') { setOk('Enquiry saved. Acknowledgement sent to the customer.'); setTimeout(() => setOk((o) => (o.startsWith('Enquiry saved') ? '' : o)), 6000); }
    if (a) try { window.history.replaceState(null, '', window.location.pathname + window.location.hash); } catch { /* ignore */ }
  }, []);
  const retryAck = async () => {
    setErr(''); setOk('');
    try { const r = await api(`/api/job-files/${params.id}/ack`, { body: {} }); if (r.sent) setOk('Acknowledgement sent to the customer.'); else setErr(`Acknowledgement not sent: ${r.error}`); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const pickTab = (k: string) => { setTabSel(k); try { window.history.replaceState(null, '', `#${k}`); } catch { /* ignore */ } };
  const load = () => api(`/api/job-files/${params.id}`).then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [params.id]);
  const act = async (b: any, done?: string) => {
    setErr(''); setOk('');
    try { setD(await api(`/api/job-files/${params.id}`, { body: b })); if (done) setOk(done); return true; }
    catch (e: any) { setErr(e.message); window.scrollTo(0, 0); return false; }
  };
  const saveEdit = async () => {
    setErr('');
    try { setD(await api(`/api/job-files/${params.id}`, { method: 'PATCH', body: { ...Object.fromEntries(EDIT_KEYS.map((k) => [k, edit[k] ?? null])), cargo_lines: typedLines(edit.cargo_lines) } })); setEdit(null); setOk('Saved'); }
    catch (e: any) { setErr(e.message); window.scrollTo(0, 0); }
  };
  if (!d) return <div className="page">{err ? <div className="msg err">{err}</div> : <p className="muted">Loading…</p>}</div>;
  const active = JF_STATUSES.filter(([c]) => !['closed', 'cancelled'].includes(c));
  const open = !['closed', 'cancelled'].includes(d.status);
  const kv = (k: string, v: any) => <><dt>{k}</dt><dd>{v || v === 0 ? v : '—'}</dd></>;
  // UI redesign: the record is split into tabs; a tab only shows when its panel has something for this stage and this person
  const after = !PRE_CONFIRM.includes(d.stage ?? 'enquiry') && !['lost', 'cancelled'].includes(d.stage);
  const n = (a: any[] | null | undefined) => a?.length ?? 0;
  const show: Record<string, boolean> = {
    overview: true,
    routing: !!d.enquiry_ref && (n(d.routes) > 0 || (d.can.edit && PRE_CONFIRM.includes(d.stage ?? ''))),
    rates: !(d.quotations === null && d.vendor_requests === null) && (d.status === 'enquiry' || n(d.quotations) > 0 || n(d.vendor_requests) > 0),
    emails: can('emails.view'),
    booking: !!(d.can.book || d.can.confirm_booking || d.booking),
    vessel: !!d.enquiry_ref && after && !noVessel(d.mode),
    bl: !!d.enquiry_ref && after && !noVessel(d.mode),
    documents: true,
    // 4 Dec: the cost and selling sheet in its own tab beside Documents (after handover; people who see cost)
    costs: d.stage === 'handed_over' && !!me?.financial_access?.buyingView,
    services: d.status !== 'enquiry' || n(d.trips) + n(d.pro) + n(d.runs) > 0,
    milestones: n(d.milestones) > 0,
    history: true, chat: true,
  };
  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'chat', label: 'Team chat', count: Number(d.chat_unread) || 0, warn: true },   // migration 027: unread messages
    { key: 'routing', label: 'Routing options', count: n(d.routes) },
    { key: 'rates', label: 'Rates & quotation', count: n(d.vendor_requests) + n(d.quotations) },
    { key: 'emails', label: 'Emails' },
    { key: 'booking', label: 'Booking' },
    { key: 'vessel', label: 'Vessel details', count: n(d.legs) },
    { key: 'bl', label: 'BL documents', count: n(d.bl_drafts) },
    { key: 'documents', label: 'Documents', count: (d.checklist ?? []).filter((c: any) => ['missing', 'rejected'].includes(c.status)).length, warn: true },
    { key: 'costs', label: 'Cost sheet' },
    { key: 'services', label: 'Transport & customs', count: n(d.trips) + n(d.pro) + n(d.runs) },
    { key: 'milestones', label: 'Milestones' },
    { key: 'history', label: 'Activity', count: n(d.events) },
  ].filter((t) => show[t.key]);
  const tab = tabs.some((t) => t.key === tabSel) ? tabSel! : defaultTab(d, show);
  // one row of tabs: the less used ones (and anything that doesn't fit) go under "More"
  const later = ['milestones', 'history', ...(PRE_CONFIRM.includes(d.stage ?? '') ? [] : ['routing'])];
  const ranked = [...tabs.filter((t) => !later.includes(t.key)), ...tabs.filter((t) => later.includes(t.key))];
  const fits = ranked.length <= room ? ranked.length : room - 1;
  const front = new Set(ranked.slice(0, fits).map((t) => t.key));
  const shown = tabs.filter((t) => front.has(t.key));
  const extra = tabs.filter((t) => !front.has(t.key));
  const extraOn = extra.find((t) => t.key === tab);
  const badge = (t: any) => t.count ? <span className={`count${t.warn ? ' warn' : ''}`} title={t.warn ? 'missing' : undefined}>{t.count}</span> : null;
  return (
    <div className="page">
      <div className="page-head">
        <h1>{d.status === 'enquiry' || (d.status === 'cancelled' && !d.job_no) ? `Enquiry ${d.enquiry_ref}` : `Job ${d.job_no}`}</h1>
        {d.status === 'enquiry' ? <span className="badge" style={{ background: d.stage_color }}>{d.stage_name}</span>
          : <span className="badge" style={{ background: d.status_color }}>{d.status_name}</span>}
        <span className="spacer" />
        {d.can.status && open && d.status !== 'enquiry' && <select value={d.status} onChange={(e) => act({ action: 'status', status: e.target.value }, 'Status changed')} style={{ width: 'auto' }} aria-label="Status">
          {active.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>}
        {d.can.edit && !edit && d.status !== 'cancelled' && d.stage !== 'lost' && <EmailButton kind="job_file" id={d.id} label="Email customer" onLogged={() => { load(); setEmailsKey((k) => k + 1); }} />}
        {d.can.edit && !edit && <button className="btn" onClick={() => setEdit({ ...d, cargo_lines: (d.cargo_lines ?? []).map((l: any) => ({ ...l, length: Number(l.length), width: Number(l.width), height: Number(l.height), weight_kg: Number(l.weight_kg) })) })}>Edit</button>}
        {d.can.lost && <button className="btn" onClick={() => askThen('Mark this enquiry as lost? Give the reason:', (reason) => act({ action: 'lost', reason }, 'Marked as lost'))}>Lost</button>}
        {d.can.close && open && d.status !== 'enquiry' && <button className="btn primary" disabled={!d.closure.can_close} title={d.closure.can_close ? '' : 'See "Before it can close"'}
          onClick={() => confirm(`Close Job ${d.job_no}?`) && act({ action: 'status', status: 'closed' }, 'Job File closed')}>Close Job File</button>}
        {d.can.close && d.status === 'closed' && <button className="btn" onClick={() => {
          askThen('Why reopen it?', (reason) => act({ action: 'status', status: 'delivering', reason }, 'Reopened')); }}>Reopen</button>}
        {d.can.close && open && <button className="btn danger" onClick={() => {
          askThen('Cancel this Job File? Give a reason:', (reason) => act({ action: 'status', status: 'cancelled', reason }, 'Cancelled')); }}>Cancel</button>}
        {me?.role_code === 'super_admin' && <button className="btn danger" title="Superadmin only" onClick={() => setDeleting(true)}>Delete</button>}
      </div>
      {asking && <AskDialog title={asking.title} label={asking.title} onOk={(t) => asking.run(t)} onClose={() => setAsking(null)} />}
      {deleting && <DeleteDialog kind="enquiry" id={d.id} onClose={() => setDeleting(false)} onDone={() => { window.location.href = '/commercials'; }} />}
      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok" role="status">{ok}</div>}
      {d.ack_error && !d.ack_sent_at && d.status === 'enquiry' && <div className="msg warn">The automatic "Enquiry received" email was not sent: {d.ack_error}{' '}
        <button className="btn small" onClick={retryAck}>Retry</button></div>}
      {d.status === 'cancelled' && <div className="msg warn">Cancelled: {d.cancel_reason}</div>}
      {d.service_instructions && <div className="msg">Customer's standing instructions: {d.service_instructions}</div>}

      {!edit && <StageHeader d={d} act={act} reload={load} go={(t) => { pickTab(t); setTimeout(() => document.querySelector('.rec-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }} />}
      {!edit && <HandlersPanel d={d} reload={load} />}
      {(d.enquiry_gaps ?? []).length > 0 && <div className="gap-box" role="status">
            <b>Missing details ({d.enquiry_gaps.length})</b> <span className="muted small">— needed for an accurate quotation</span>
            <ul>{d.enquiry_gaps.map((g: any) => <li key={g.key}>{g.label}{!g.built_in && <span className="muted small"> (your checklist)</span>}
              {g.asked_at && <span className="muted small"> — asked {fmtDateTime(g.asked_at)}</span>}</li>)}</ul>
            {/* 5 Dec: waiting for the customer — go on when the details come (or without them) */}
            {d.stage === 'cargo_awaited' && d.can.edit && <button className="btn small" style={{ marginRight: 6 }} onClick={() => act({ action: 'cargo-received' }, 'Moved to New Enquiries.')}>Details received — move on</button>}
            {d.can.edit && <EmailButton kind="enquiry_missing" id={d.id} label="Ask the customer by email" className="btn small primary" onLogged={() => { load(); setEmailsKey((k) => k + 1); }} />}
            {d.can.edit && <button className="btn small" style={{ marginLeft: 6 }} onClick={() => { setEdit({ ...d, cargo_lines: (d.cargo_lines ?? []).map((l: any) => ({ ...l, length: Number(l.length), width: Number(l.width), height: Number(l.height), weight_kg: Number(l.weight_kg) })) }); window.scrollTo(0, 0); }}>Fill in</button>}
          </div>}
      {!edit && d.status === 'enquiry' && (d.enquiry_gaps ?? []).length > 0 && <PastJobHints key={`h-${d.id}-${emailsKey}-${(d.enquiry_gaps ?? []).length}`} fileId={d.id} canEdit={!!d.can.edit} onChanged={load} />}
      {!edit && d.status === 'enquiry' && <AiSuggestions key={`${d.id}-${emailsKey}`} fileId={d.id} canEdit={!!d.can.edit} hasGaps={(d.enquiry_gaps ?? []).length > 0} onApplied={load} />}
      {edit ? <>
        <JobFileFields f={edit} setF={setEdit} />
        <div className="form-actions"><button className="btn" onClick={() => setEdit(null)}>Cancel</button>
          <button className="btn primary" onClick={saveEdit}>Save changes</button></div>
      </> : <>
        <div className="tabs rec-tabs" role="tablist" aria-label="Sections of this record">
          {shown.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => pickTab(t.key)}>
            {t.label}{badge(t)}</button>)}
          {extra.length > 0 && <div className="tab-more">
            <button className={extraOn ? 'on' : ''} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}>{extraOn ? extraOn.label : 'More'} ▾</button>
            {more && <div className="menu-pop" role="menu">{extra.map((t) => <button key={t.key} role="menuitem" className={tab === t.key ? 'on' : ''}
              onClick={() => { pickTab(t.key); setMore(false); }}><span>{t.label}</span>{badge(t)}</button>)}</div>}
          </div>}
        </div>

        {tab === 'overview' && <div className="tab-panel">
          {d.booking && <AiBooking fileId={d.id} onChanged={load} />}
          <HandoverPanel d={d} act={act} />
          <PrealertPanel d={d} act={act} onError={(m) => { setErr(m); window.scrollTo(0, 0); }} />
        </div>}
        {tab === 'overview' && <div className="cols tab-panel">
          <div>
            <div className="panel"><h2>Shipment</h2><dl className="kv">
              {kv('Customer', d.customer_name)}{kv('Type', `${label(DIRECTIONS, d.direction)} · ${label(MODES, d.mode)}${d.job_type === 'clearance_delivery' ? ' · Clearance & Delivery' : d.needs_clearance && d.needs_transport ? ' · Freight + Clearance & Delivery' : ''}`)}
              {(d.direction === 'cross_trade' || d.origin_agent_name || d.origin_is_us) && kv('Origin agent', d.origin_is_us ? 'Ourselves (RFS)' : d.origin_agent_name ?? 'Not chosen yet')}
              {(d.direction === 'cross_trade' || d.destination_agent_name || d.destination_is_us) && kv('Destination agent', d.destination_is_us ? 'Ourselves (RFS)' : d.destination_agent_name ?? 'Not chosen yet')}
              {kv('Services', [d.needs_clearance && 'Customs clearance', d.needs_transport && 'Transport', d.needs_warehouse && 'Warehouse'].filter(Boolean).join(', '))}
              {(d.enquiry_checks ?? []).filter((c: any) => d.enquiry_details?.[c.id]).map((c: any) => <Fragment key={c.id}>{kv(c.label,
                c.field_type === 'yes_no' ? (d.enquiry_details[c.id] === 'yes' ? 'Yes' : 'No')
                  : /hs\s*code/i.test(c.label) ? <>{d.enquiry_details[c.id]}<HsCheck codes={d.enquiry_details[c.id]} origin={d.origin_country} /></> : d.enquiry_details[c.id])}</Fragment>)}
              {kv('Customer reference', d.customer_reference)}{kv('Incoterm', d.incoterm && `${d.incoterm} — ${INCOTERM_INFO[d.incoterm]?.name ?? ''}`)}
              {d.pickup_address && kv('Pickup address', [d.pickup_address, d.pickup_contact].filter(Boolean).join(' · '))}
              {d.named_place && kv('Handover place', d.named_place)}
              {d.delivery_address && kv('Delivery address', [d.delivery_address, d.delivery_contact].filter(Boolean).join(' · '))}
              {d.cargo_value && kv('Cargo value', `${d.cargo_value_currency ?? ''} ${Number(d.cargo_value).toLocaleString()}`)}
              {kv('Shipper', d.shipper)}{kv('Consignee', d.consignee)}{kv('Notify party', d.notify_party)}
              {kv('Route', [d.origin, d.port_of_loading, d.port_of_discharge, d.destination].filter(Boolean).join(' → '))}
              {(d.status !== 'enquiry' || d.carrier || d.vessel_flight) && kv('Carrier', [d.carrier, d.vessel_flight, d.voyage].filter(Boolean).join(' · '))}
              {(d.status !== 'enquiry' || d.booking_reference) && kv('Booking ref.', d.booking_reference)}
              {(d.status !== 'enquiry' || d.mbl_mawb || d.hbl_hawb) && kv(d.mode === 'air' ? 'MAWB / HAWB' : 'MBL / HBL', [d.mbl_mawb, d.hbl_hawb].filter(Boolean).join(' / '))}
              {(d.status !== 'enquiry' || d.etd || d.eta) && <>{kv('ETD / actual', `${fmtDate(d.etd)} / ${fmtDate(d.atd)}`)}{kv('ETA / actual', `${fmtDate(d.eta)} / ${fmtDate(d.ata)}`)}</>}
              {kv('Cargo', [d.packages && `${d.packages} ${(d.package_type ?? 'pkgs').toLowerCase()}`, d.gross_weight_kg && `${Number(d.gross_weight_kg).toLocaleString()} kg`,
                d.volume_cbm && `${d.volume_cbm} CBM`, d.chargeable_weight_kg && `chargeable ${Number(d.chargeable_weight_kg).toLocaleString()} kg`].filter(Boolean).join(' · '))}
              {d.cargo_ready_confirmed && kv('Cargo', <span className="ready-mark" title={d.cargo_ready_confirmed_at ? `Marked ${fmtDateTime(d.cargo_ready_confirmed_at)}` : ''}>✓ Ready for collection</span>)}
              {kv('Description', d.cargo_description)}{kv('Remarks', d.remarks)}
              {kv('Department', d.department_name)}{kv('Created', `${fmtDateTime(d.created_at)} by ${d.created_by_name}`)}
              {d.quotation && kv('Quotation', <Link href={`/quotations/${d.quotation.id}`}>{d.quotation.quote_no}</Link>)}
            </dl>
              {d.cargo_lines?.length > 0 && <table className="t cargo-view"><thead><tr><th>Packages</th><th>Size (L × W × H)</th><th className="num">Weight</th><th className="num">CBM</th></tr></thead>
                <tbody>{d.cargo_lines.map((l: any, i: number) => <tr key={l.id} className={d.dim_warnings?.some((w: any) => w.line === i) ? 'row-warn' : undefined}><td>{l.pieces} {(l.package_type === 'Other' ? l.package_other : l.package_type).toLowerCase()}</td>
                  <td>{Number(l.length)} × {Number(l.width)} × {Number(l.height)} {DIM_UNITS.find((u) => u[0] === l.dim_unit)?.[1]}</td>
                  <td className="num">{Number(l.weight_kg).toLocaleString()} kg</td><td className="num">{Number(l.cbm).toFixed(3)}</td></tr>)}</tbody></table>}
              {/* 7 Dec (point 3): sizes that look wrong or do not fit — the CRM never changes them; Edit to correct */}
              {d.dim_warnings?.length > 0 && <div className="msg warn small" style={{ marginTop: 8 }}><b>Check these sizes</b> (the customer's figures were not changed):
                <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.dim_warnings.map((w: any, i: number) => <li key={i}>Line {w.line + 1}: {w.text}</li>)}</ul></div>}
              {d.cargo_original_text && <p className="muted small" style={{ marginTop: 6 }}>Customer's original sizes: {d.cargo_original_text}</p>}
            </div>
            <div className="panel"><h2>Containers</h2>
              {d.containers.length === 0 && <p className="muted small">No containers.</p>}
              {d.containers.map((k: any) => <div key={k.id} className="small" style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '4px 0' }}>
                <b>{k.container_no}</b><span>{k.size_type}</span>{k.seal_no && <span className="muted">seal {k.seal_no}</span>}<span className="spacer" />
                {d.can.edit && <button className="linkish" onClick={() => confirm(`Remove ${k.container_no}?`) && act({ action: 'container', remove: true, container_id: k.id })}>Remove</button>}
              </div>)}
              {d.can.edit && <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <input value={cont.container_no} onChange={(e) => setCont({ ...cont, container_no: e.target.value.toUpperCase() })} placeholder="Container no." style={{ flex: 2, minWidth: 140 }} />
                <select value={cont.size_type} onChange={(e) => setCont({ ...cont, size_type: e.target.value })} style={{ flex: 1, minWidth: 100 }}>{CONTAINER_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
                <input value={cont.seal_no} onChange={(e) => setCont({ ...cont, seal_no: e.target.value })} placeholder="Seal no." style={{ flex: 1, minWidth: 100 }} />
                <button className="btn small" disabled={!cont.container_no.trim()} onClick={async () => { await act({ action: 'container', ...cont }); setCont({ ...cont, container_no: '', seal_no: '' }); }}>Add</button>
              </div>}
            </div>
          </div>
          <div>
            {(d.booking || d.booking_reference || d.vessel_flight) && !noVessel(d.mode) && <TrackBox fileId={d.id} stamp={d.updated_at} />}
            {d.mode === 'sea_lcl' && <LclPanel d={d} />}
            {open && d.status !== 'enquiry' && <div className={`panel${d.closure.can_close ? '' : ' warnbox'}`}><h2>Before it can close</h2>
              {d.closure.can_close ? <p className="small" style={{ margin: 0 }}>✓ All linked work is finished. It can be closed.</p>
                : <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{d.closure.blockers.map((b: string) => <li key={b}>{b}</li>)}</ul>}
              {d.closure.warnings.length > 0 && <p className="muted small" style={{ marginBottom: 0 }}>Not blocking: {d.closure.warnings.length} milestone(s) without an actual date.</p>}
            </div>}
            {d.old_cases?.length > 0 && <div className="panel"><h2>Earlier customer service cases</h2>
              <p className="muted small" style={{ marginTop: 0 }}>Customer Service is no longer a separate team; these are kept for reference.</p>
              {d.old_cases.map((k: any) => <div key={k.id} className="small"><Link href={`/cases/${k.id}`}>{k.case_no}</Link> — {k.subject} <span className="muted">({k.status}, {fmtDate(k.created_at)})</span></div>)}</div>}
          </div>
        </div>}

        {tab === 'routing' && <div className="tab-panel"><RoutesPanel d={d} act={act} /></div>}
        {tab === 'rates' && <div className="tab-panel"><RatesAndQuotes d={d} reload={load} /></div>}
        {tab === 'emails' && <div className="tab-panel"><EmailsPanel key={emailsKey} d={d} onSaved={load} /></div>}
        {tab === 'chat' && <div className="tab-panel"><TeamChat d={d} /></div>}
        {tab === 'booking' && <div className="tab-panel">{d.booking && <AiBooking fileId={d.id} onChanged={load} />}<BookingPanel d={d} act={act} reload={load} />
          {(d.booking_reference || d.vessel_flight) && !noVessel(d.mode) && <TrackBox fileId={d.id} stamp={d.updated_at} />}</div>}
        {tab === 'vessel' && <div className="tab-panel"><VesselPanel d={d} act={act} /></div>}
        {tab === 'bl' && <div className="tab-panel"><BlPanel d={d} act={act} /></div>}
        {tab === 'costs' && <div className="tab-panel"><CostSheet key={d.id} fileId={d.id} /></div>}
        {tab === 'documents' && <div className="tab-panel"><JobFileDocs d={d} onChange={(v) => { setD(v); setErr(''); }} onError={(m) => { setErr(m); window.scrollTo(0, 0); }} /></div>}

        {tab === 'services' && <div className="cols tab-panel">
          <div>
            <div className="panel"><h2>Truck trips</h2>
              {d.trips.length === 0 && <p className="muted small">None yet.{d.needs_transport && ' Transport is needed for this shipment.'}</p>}
              {d.trips.map((t: any) => <div key={t.id} className="small" style={{ padding: '4px 0' }}>
                <Link href={`/jobs/${t.id}`}><b>{t.job_number}</b></Link> <span className="badge" style={{ background: t.status_color }}>{t.status_name}</span>
                <div className="muted">{fmtDate(t.required_date)} · {t.pickup_name} → {t.delivery_name}</div></div>)}
              {d.can.request_transport && d.job_no && <div style={{ marginTop: 8 }}><Link className="btn primary small" href={`/requests/new?job_file=${d.id}`}>Request transport</Link>
                <p className="muted small" style={{ margin: '6px 0 0' }}>Opens a transport request already filled in from this shipment: Job No., pickup, delivery and contact, cargo and containers. The transport team also sees the shipment's BL / DO / packing list on the job.</p></div>}
            </div>
            <div className="panel"><h2>Messenger runs</h2>
              {d.runs.length === 0 && <p className="muted small">None. Runs linked to one of the truck trips above show here.</p>}
              {d.runs.map((m: any) => <div key={m.id} className="small" style={{ padding: '4px 0' }}>
                <Link href={`/runs/${m.id}`}><b>{m.run_number}</b></Link> <span className="badge outline">{RUN_STATUS[m.status] ?? m.status}</span>
                <div className="muted">{fmtDate(m.required_date)} · {m.documents}</div></div>)}
            </div>
          </div>
          <div>
            <div className="panel"><h2>PRO / customs clearance</h2>
              {d.pro.length === 0 && <p className="muted small">None yet.{d.needs_clearance && ' Clearance is needed for this shipment.'}</p>}
              {d.pro.map((r: any) => <div key={r.id} className="small" style={{ padding: '4px 0' }}>
                <Link href={`/pro/${r.id}`}><b>{r.request_no}</b></Link> <span className="badge" style={{ background: r.status_color }}>{r.status_name}</span>
                <div className="muted">{r.uae_location} · required {fmtDate(r.required_date)}</div></div>)}
              {d.can.request_pro && d.job_no && <p className="small" style={{ marginBottom: 0 }}><Link href="/pro/new">New PRO request</Link> — type Job No. <b>{d.job_no}</b> and it appears here.</p>}
            </div>
          </div>
        </div>}

        {tab === 'milestones' && <div className="tab-panel"><Milestones d={d} act={act} /></div>}

        {tab === 'history' && <div className="tab-panel"><div className="panel"><h2>Activity history</h2>
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note…" style={{ flex: 1 }} />
            <button className="btn small" disabled={!note.trim()} onClick={async () => { await act({ action: 'note', body: note }); setNote(''); }}>Add</button></div>
          {[...d.events].reverse().map((e: any) => <div key={e.id} className="small" style={{ padding: '7px 0', borderTop: '1px solid var(--line-soft)' }}>
            <b>{e.title}</b>{e.old_value && e.new_value ? <>: {e.old_value} → {e.new_value}</> : e.new_value ? <>: {e.new_value}</> : null}
            {e.remarks && <div>Remarks: {e.remarks}</div>}
            <div className="muted">{fmtDateTime(e.at)} · {e.user_name}</div></div>)}
        </div></div>}
      </>}
    </div>
  );
}
