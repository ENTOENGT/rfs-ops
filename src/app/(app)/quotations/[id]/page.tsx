'use client';
import { AiDock } from '@/components/AiDock';
import Link from 'next/link';
import { AiQuoteReply } from '@/components/AiQuoteReply';
import { QuoteAnswers, QuoteDetails } from '@/components/QuoteDetails';
import { NegotiatePanel } from '@/components/NegotiatePanel';
import { routeLabel } from '@/lib/routingRules';
import { useRouter } from 'next/navigation';
import { customerView, totalsText, ratesText } from '@/lib/quoteView';
import { useEffect, useState } from 'react';
import { api, fmtDate, fmtDateTime, fmtMoney } from '@/components/api';
import { useMe } from '@/components/Shell';
import { QuoteFields } from '@/components/QuoteForm';
import { EmailButton } from '@/components/EmailButton';
import { MODES } from '@/lib/jobfileRules';
import { uploadToShipment } from '@/components/CommercialPanels';
import { RESPONSES } from '@/lib/commercialRules';
import { ModalX } from '@/components/ModalX';
import { AskDialog } from '@/components/AskDialog';
import { DeleteDialog } from '@/components/DeleteDialog';

/** The customer confirmed (file-linked quotation): their email / document, or how and when they confirmed. */
function ConfirmModal({ d, onClose, act }: { d: any; onClose: () => void; act: (b: any, done: string) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [route, setRoute] = useState('');
  const [from, setFrom] = useState('');
  const opts: any[] = d.options ?? [];
  // 27 Nov: filled in by itself — the customer pressed Accept in the quotation email, or the AI read their "confirmed" reply
  useEffect(() => {
    const day = (t: string) => new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    const pressed = (d.answers ?? []).find((a: any) => a.answer === 'accepted' && a.version_no === d.version_no);
    if (pressed) {
      if (pressed.route_id || pressed.option_no) setRoute(pressed.route_id ?? opts.find((o) => o.option_no === pressed.option_no)?.id ?? '');
      setNote(`${d.customer_name} pressed Accept${pressed.option_no ? ` for Option ${pressed.option_no}` : ''} in the quotation email on ${day(pressed.answered_at)}${pressed.comment ? `: "${pressed.comment}"` : ''}`);
      setFrom('the Accept button in the quotation email'); return;
    }
    api(`/api/quotations/${d.id}/ai-reply`).then((r: any) => {
      const s = [...(r?.open ?? []), ...(r?.done ?? [])].find((x: any) => x.answers?.decision === 'accepted');
      if (!s) return;
      const who = s.from_name ? `${s.from_name} <${s.from_addr}>` : s.from_addr;
      if (s.answers.chosen_option) setRoute(opts.find((o) => o.option_no === Number(s.answers.chosen_option))?.id ?? '');
      setNote(`Confirmed by email from ${who} on ${day(s.sent_at ?? s.created_at)}: "${String(s.answers.quote ?? s.summary ?? 'confirmed').slice(0, 300)}"`);
      setFrom(`their email (read by the AI): ${s.subject ?? ''}`);
    }).catch(() => {});
  }, []);
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const document_id = file ? await uploadToShipment(d.job_file_id, file, 'customer_confirmation', `Confirmation of ${d.quote_no} v${d.version_no}`) : undefined;
      await act({ action: 'accept', document_id, evidence_note: note || undefined, route_id: route || undefined }, 'Customer confirmation saved.');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <div className="modal-bg">
    <div className="modal" role="dialog" aria-label="Customer confirmed"><ModalX onClose={() => onClose()} />
      <h2>Customer confirmed {d.quote_no}{d.version_no > 1 ? ` v${d.version_no}` : ''}</h2>
      <p className="small">This version is kept as the approved one, the system gives the shipment its Shipping Ref, and the next step is the booking.
        Any other open quotation on {d.enquiry_ref ?? d.job_no} is cancelled.</p>
      {err && <div className="msg err">{err}</div>}
      {from && <div className="msg ok small">Filled in from {from}. Check it, then save — that email stays on the shipment's Emails tab.</div>}
      {opts.length > 1 && <label className="f"><span>Which option did the customer choose? <em>*</em></span><select value={route} onChange={(e) => setRoute(e.target.value)}>
        <option value="">Choose</option>{opts.map((o) => <option key={o.id} value={o.id}>{routeLabel(o)}{o.sell_total ? ` — ${fmtMoney(o.sell_total, d.currency)}` : ''}</option>)}</select></label>}
      <label className="f"><span>Customer's confirmation (email saved as .msg / .eml / PDF, or a signed copy)</span><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <label className="f"><span>Or: how and when they confirmed {!file && <em>*</em>}</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Omar confirmed by phone, 5 Nov 10:15" /></label>
      <div className="actions"><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || (!file && note.trim().length < 10) || (opts.length > 1 && !route)} onClick={go}>{busy ? 'Saving…' : 'Save confirmation'}</button></div>
    </div></div>;
}

const HEAD = ['currency', 'customer_id', 'service_type', 'direction', 'enquiry_reference', 'origin', 'destination', 'cargo_description', 'packages',
  'gross_weight_kg', 'volume_cbm', 'chargeable_weight_kg', 'valid_until', 'scope', 'exclusions', 'terms', 'additional_remarks', 'payment_terms', 'show_consolidated'];

export default function Quotation({ params }: { params: { id: string } }) {
  const { me } = useMe();
  const router = useRouter();
  const [d, setD] = useState<any>(null);
  const [edit, setEdit] = useState<any>(null);
  const [accept, setAccept] = useState<any>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 8 Dec (point 4): reasons are asked in the page (a browser pop-up can be blocked and the button then seems to do nothing)
  const [asking, setAsking] = useState<null | { title: string; label: string; optional?: boolean; check?: string; run: (t: string, c: boolean) => Promise<void> }>(null);
  const [deleting, setDeleting] = useState(false);
  const [fuDate, setFuDate] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const load = () => api(`/api/quotations/${params.id}`).then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [params.id]);
  const act = async (b: any, done: string) => {
    setErr(''); setOk('');
    try {
      const r = await api(`/api/quotations/${params.id}`, { body: b });
      if (b.action === 'copy') { router.push(`/quotations/${r.id}`); return; }
      setD(r); setOk(r.created_job_file ? (d.job_file_id ? (r.created_job_file.shipping_ref ? `${done} Shipping Ref ${r.created_job_file.shipping_ref} — now book it with the agent / carrier.` : done)
        : `${done} Job File ${r.created_job_file.job_no} created.`) : done); setAccept(null); setConfirmOpen(false);
    } catch (e: any) { setErr(e.message); window.scrollTo(0, 0); }
  };
  const ask = (action: string, q: string, done: string) => setAsking({ title: q.split('?')[0] + (q.includes('?') ? '?' : ''), label: q, run: async (reason) => { await act({ action, reason }, done); setAsking(null); } });
  const saveEdit = async () => {
    setErr('');
    try {
      setD(await api(`/api/quotations/${params.id}`, { method: 'PATCH', body: { ...Object.fromEntries(HEAD.map((k) => [k, edit[k] ?? null])), lines: edit.lines } }));
      setEdit(null); setOk('Saved');
    } catch (e: any) { setErr(e.message); window.scrollTo(0, 0); }
  };
  if (!d) return <div className="page">{err ? <div className="msg err">{err}</div> : <p className="muted">Loading…</p>}</div>;
  const { buyingView, sellingView, profitView } = me.financial_access;
  const cur = d.currency;
  const kv = (k: string, v: any) => <><dt>{k}</dt><dd>{v || v === 0 ? v : '—'}</dd></>;
  return (
    <div className="page">
      <div className="page-head">
        <h1>Quotation {d.quote_no}{d.version_no > 1 && <span className="muted"> · Revision {d.version_no - 1}</span>}</h1><span className="badge" style={{ background: d.status_color }}>{d.status_name}</span>
        {d.loss && <span className="loss-tag">LOSS</span>}
      </div>
      {/* 5 Dec: the actions in one tidy row under the title (they wrap together on small screens); hidden while editing */}
      {/* 8 Dec (point 4): every action the quotation's status and your role allow, in one row; ones that can't be used now stay
          visible with the reason (an expired quotation keeps its PDF, Print and Excel; Send / Confirm wait for a revision) */}
      {!edit && <div className="q-actions">
        {d.can.edit && <button className="btn" onClick={() => setEdit({ ...d, lines: d.lines.map((l: any) => ({ ...l })) })}>Edit</button>}
        {d.can.submit && <button className="btn primary" onClick={() => (!d.loss || confirm('Selling is below cost — this is a LOSS quotation. Send it for approval anyway?')) && act({ action: 'submit' }, d.needs_approval ? 'Sent for approval.' : 'Approved.')}>{d.needs_approval === false ? 'Approve' : 'Send for approval'}</button>}
        {d.can.salesman_approve && <><button className="btn primary" onClick={() => (!d.loss || confirm('This is a LOSS quotation (selling below cost). Approve it?')) && act({ action: 'salesman_approve' }, 'Approved.')}>Approve{d.salesman_id !== me.id ? ' (for the Salesman)' : ''}</button>
          <button className="btn" onClick={() => ask('salesman_return', 'What has to change? (it goes back to the Coordinator)', 'Returned for revision.')}>Return for revision</button>
          <button className="btn danger" onClick={() => ask('salesman_reject', 'Why is it rejected?', 'Rejected.')}>Reject</button></>}
        {d.can.approve && <><button className="btn primary" onClick={() => act({ action: 'approve' }, 'Approved.')}>{d.salesman_id && d.approvals.salesman === 'waiting' ? 'Approve the margin' : 'Approve'}</button>
          <button className="btn" onClick={() => ask('reject_approval', 'Why is it not approved?', 'Sent back to draft.')}>Don't approve</button></>}
        {d.can.preview && <><Link className="btn" href={`/quotations/${d.id}/print?preview=1`}>Preview</Link>
          <a className="btn" href={`/api/quotations/${d.id}?format=pdf&preview=1`}>Download PDF (draft)</a></>}
        {d.can.email ? <EmailButton kind="quotation" id={d.id} label={d.status === 'sent' ? 'Send quotation again' : 'Send quotation'} className="btn primary" onLogged={load} />
          : d.status === 'expired' && sellingView && <button className="btn" disabled title="The validity has ended — Revise it to give a new date, then send">Send quotation</button>}
        {d.can.follow_up && <EmailButton kind="quotation" id={d.id} update="quotation_followup" label="Follow up" onLogged={load} />}
        {d.can.send && <button className="btn" onClick={() => act({ action: 'send' }, 'Marked as sent.')}>Mark as sent</button>}
        {d.can.accept ? <button className="btn primary" onClick={() => d.job_file_id ? setConfirmOpen(true)
          : setAccept({ job_no: '', mode: MODES.some(([c]) => c === d.service_type) ? d.service_type : 'sea_fcl' })}>Customer confirmed</button>
          : d.status === 'expired' && <button className="btn" disabled title="The validity has ended — Revise it first">Customer confirmed</button>}
        {d.can.revise && <button className="btn" onClick={() => setAsking({ title: 'Revise quotation', label: 'Why revise it? (this version is kept, a new version opens as a draft)',
          check: 'The customer asked for the change (negotiation / requote)', run: async (reason, asked) => { await act({ action: 'revise', reason, customer_asked: asked }, `Version ${d.version_no + 1} opened.`); setAsking(null); } })}>Revise / requote</button>}
        {d.can.respond && <button className="btn" onClick={() => setAsking({ title: 'Customer response', label: 'What did the customer say? (leave empty for "no reply yet")', optional: true,
          run: async (note) => { await act({ action: 'response', response: note ? 'note' : 'no_reply', note: note || undefined }, 'Recorded.'); setAsking(null); } })}>Customer response</button>}
        {d.can.decline && <button className="btn" onClick={() => ask('decline', 'Why did the customer not accept?', 'Recorded.')}>Customer declined</button>}
        {d.can.customer_copy && <><a className="btn" href={`/api/quotations/${d.id}?format=pdf`}>Download PDF</a>
          <Link className="btn" href={`/quotations/${d.id}/print`}>Print / preview</Link>
          <a className="btn" href={`/api/quotations/${d.id}?format=xlsx`}>Excel</a></>}
        {d.job_file_id && (d.can.edit || d.can.revise) && <Link className="btn" href={`/job-files/${d.job_file_id}?tab=routing`} title="Route options are kept on the enquiry">Add option</Link>}
        {d.can.copy && <button className="btn" onClick={() => act({ action: 'copy' }, '')}>Copy</button>}
        {(d.can.cancel || d.can.delete) && <span className="spacer" />}
        {d.can.cancel && <button className="btn danger" onClick={() => ask('cancel', 'Cancel this quotation? Give a reason:', 'Cancelled.')}>Cancel</button>}
        {d.can.delete && <button className="btn danger" onClick={() => setDeleting(true)} title="Superadmin only">Delete</button>}
      </div>}
      {/* 8 Dec (point 3): follow-ups with the customer — last sent, next planned */}
      {!edit && (d.can.follow_up || d.followup?.count > 0 || d.followup?.next_on) && <div className="q-followup small">
        <span>Follow-up: {d.followup.count ? <>last sent <b>{fmtDateTime(d.followup.last_at)}</b>{d.followup.count > 1 && ` (${d.followup.count} sent)`}</> : <span className="muted">none sent yet</span>}</span>
        <span>· Next: {d.followup.next_on ? <b>{fmtDate(d.followup.next_on)}</b> : <span className="muted">not planned</span>}{d.followup.note && <span className="muted"> — {d.followup.note}</span>}</span>
        {d.can.follow_up && <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
          <input type="date" aria-label="Next follow-up date" value={fuDate} min={new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' })} onChange={(e) => setFuDate(e.target.value)} />
          <button className="btn small" disabled={!fuDate} onClick={async () => { await act({ action: 'set_followup', date: fuDate }, `Follow-up planned for ${fmtDate(fuDate)} — the team is told that day.`); setFuDate(''); }}>Plan follow-up</button>
          {d.followup.next_on && <button className="linkish" onClick={() => act({ action: 'set_followup', date: null }, 'Follow-up date cleared.')}>Clear</button>}</span>}
      </div>}
      {asking && <AskDialog title={asking.title} label={asking.label} optional={asking.optional} check={asking.check} onOk={asking.run} onClose={() => setAsking(null)} />}
      {deleting && <DeleteDialog kind="quotation" id={d.id} onClose={() => setDeleting(false)} onDone={() => router.push(d.job_file_id ? `/job-files/${d.job_file_id}` : '/quotations')} />}
      {err && <div className="msg err">{err}</div>}
      {ok && <div className="msg ok">{ok}</div>}
      {d.loss && <div className="msg err"><b>Loss quotation:</b> the selling price is below cost{d.totals.margin !== undefined && <> ({fmtMoney(d.totals.margin, cur)})</>}. It needs the Salesman's and a manager's approval.</div>}
      {d.status === 'pending_approval' && <div className="msg warn">Waiting for approval before it can go to the customer:
        {d.approvals.salesman && <> Salesman {d.salesman_name} — <b>{d.approvals.salesman === 'waiting' ? 'waiting' : d.approvals.salesman}</b>.</>}
        {d.approvals.manager && <> Manager (margin below {d.min_margin_pct}% or above AED {Number(d.approval_value_aed).toLocaleString()}) — <b>{d.approvals.manager}</b>.</>}</div>}
      {d.salesman_decision === 'returned' && d.status === 'draft' && <div className="msg warn">Returned for revision by {d.salesman_decided_by_name}: {d.salesman_note}</div>}
      {d.status === 'expired' && <div className="msg warn">The validity ended on {fmtDate(d.valid_until)}. The PDF, Print and Excel stay available for reference; to send it again or record the customer's confirmation, use <b>Revise / requote</b> and give a new validity date.</div>}
      {d.decline_reason && ['draft', 'rejected', 'cancelled'].includes(d.status) && <div className="msg">Note: {d.decline_reason}</div>}
      {d.can.preview && <p className="muted small">Preview and the draft PDF are marked DRAFT; the customer's PDF and Send quotation come once it is approved.</p>}
      {d.job_file_id && <div className="msg ok">Shipment: <Link href={`/job-files/${d.job_file_id}`}><b>{d.job_no ?? d.shipping_ref ?? d.enquiry_ref}</b></Link>
        {d.enquiry_ref && <span className="muted small"> · Enquiry Ref {d.enquiry_ref}{d.shipping_ref && ` · Shipping Ref ${d.shipping_ref}`}{d.job_no && ` · Job No. ${d.job_no}`}</span>}</div>}
      {sellingView && d.job_file_id && ['sent', 'approved', 'accepted', 'rejected'].includes(d.status) && <AiDock id={`quote-${d.id}`}><AiQuoteReply quotationId={d.id} onChanged={load} /></AiDock>}
      <QuoteAnswers d={d} onSaved={(r) => { setD(r); setOk('Marked handled'); }} />
      {['sent', 'approved'].includes(d.status) && d.totals.cost_total !== undefined && d.totals.sell_total !== undefined && <NegotiatePanel key={`${d.id}-${d.version_no}`} d={d} act={act} />}
      {confirmOpen && <ConfirmModal d={d} onClose={() => setConfirmOpen(false)} act={act} />}
      {d.rate_warnings?.length > 0 && <div className="msg warn"><b>Another agent gave a lower price for the same request.</b>
        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.rate_warnings.map((w: string) => <li key={w}>{w}</li>)}</ul></div>}

      {accept && <div className="modal-bg">
        <div className="modal" role="dialog" aria-label="Customer accepted"><ModalX onClose={() => setAccept(null)} />
          <h2>Customer accepted {d.quote_no}</h2>
          <p className="small">A Job File is created from this quotation. Type the Job No. as your company uses it.</p>
          <div className="grid g2">
            <label className="f"><span>Job No. <em>*</em></span><input autoFocus value={accept.job_no} onChange={(e) => setAccept({ ...accept, job_no: e.target.value })} maxLength={40} /></label>
            {!MODES.some(([c]) => c === d.service_type) && <label className="f"><span>Mode</span><select value={accept.mode} onChange={(e) => setAccept({ ...accept, mode: e.target.value })}>
              {MODES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>}
          </div>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 10 }}>
            {[['needs_clearance', 'Needs customs clearance'], ['needs_transport', 'Needs transport'], ['needs_warehouse', 'Goes into our warehouse']].map(([k, t]) =>
              <label key={k} className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={!!accept[k]} onChange={(e) => setAccept({ ...accept, [k]: e.target.checked })} />{t}</label>)}
          </div>
          <div className="actions"><button className="btn" onClick={() => setAccept(null)}>Cancel</button>
            <button className="btn primary" disabled={!accept.job_no.trim()} onClick={() => act({ action: 'accept', ...accept }, 'Accepted.')}>Create Job File</button></div>
        </div></div>}

      {edit ? <>
        {d.status !== 'draft' && <div className="msg warn">Saving changes puts this quotation back to draft — it must be approved again.</div>}
        <QuoteFields f={edit} setF={setEdit} minMargin={d.min_margin_pct} vendorRates={d.vendor_rates} jobNo={d.job_no ?? d.enquiry_ref ?? undefined} routes={d.routes ?? []} targets={d.customer_targets ?? []} />
        <div className="form-actions"><button className="btn" onClick={() => setEdit(null)}>Cancel</button>
          <button className="btn primary" onClick={saveEdit}>Save changes</button></div>
      </> : <>
        {/* 6 Dec: below the customer's own target (e.g. after a better vendor rate) — quote their target, not lower */}
        {(d.customer_targets ?? []).filter((g: any) => g.below).map((g: any) => <div key={g.route_id ?? 'all'} className="msg warn" role="alert">
          <b>{g.option_no ? `Option ${g.option_no}: below` : 'Below'} the customer's target.</b> They asked for {g.target_text}; this quotation now gives {fmtMoney(String(g.now), d.currency)} —
          {' '}{fmtMoney(String(g.gap), d.currency)} less than they asked. Quote their target, not lower: the better rate is our margin.
          {d.can.edit !== false && ['draft', 'pending_approval', 'approved', 'sent'].includes(d.status) && <button className="btn small primary" style={{ marginLeft: 8 }}
            onClick={() => act({ action: 'match_target', route_id: g.route_id, target: String(g.target), raise: true }, 'Raised to the customer\'s target.')}>Raise to the customer's target</button>}</div>)}
        <ChargesPanel d={d} buyingView={buyingView} sellingView={sellingView} profitView={profitView} />
        <div className="cols">
        <div>
          <QuoteDetails d={d} onSaved={(r) => { setD(r); setOk('Details saved'); }} />
          <div className="panel"><h2>Terms</h2>{d.terms_template_name && <p className="muted small" style={{ marginTop: 0 }}>From template "{d.terms_template_name}"{d.terms_edited ? ', changed for this quotation' : ''}</p>}
            <dl className="kv">{kv('Scope', d.scope)}{kv('Exclusions', d.exclusions)}{kv('Terms', d.terms)}{kv('Payment / commercial', d.payment_terms)}{kv('Additional remarks', d.additional_remarks)}</dl></div>
        </div>
        <div>
          <div className="panel"><h2>Enquiry</h2><dl className="kv">
            {kv('Customer', d.customer_name)}{kv('Service', d.service_name)}{kv('Direction', d.direction_name)}{kv('Enquiry ref.', d.enquiry_reference)}
            {kv('Route', [d.origin, d.destination].filter(Boolean).join(' → '))}
            {kv('Cargo', [d.cargo_description, d.packages && `${d.packages} pkgs`, d.gross_weight_kg && `${Number(d.gross_weight_kg).toLocaleString()} kg`,
              d.volume_cbm && `${d.volume_cbm} CBM`, d.chargeable_weight_kg && `chargeable ${Number(d.chargeable_weight_kg).toLocaleString()} kg`].filter(Boolean).join(' · '))}
            {kv('Valid until', fmtDate(d.valid_until))}{kv('Prepared by', d.created_by_name)}{kv('Responsible Salesman', d.salesman_name)}
            {kv('Salesman decision', d.salesman_decision && `${d.salesman_decision} by ${d.salesman_decided_by_name}, ${fmtDateTime(d.salesman_decided_at)}`)}
            {kv('Approved by', d.approved_by_name && `${d.approved_by_name}, ${fmtDateTime(d.approved_at)}`)}
          </dl></div>
          {(d.versions.length > 0 || d.responses.length > 0) && <div className="panel"><h2>Versions and customer responses</h2>
            {/* 4 Dec (point 10): the latest version, which options were revised in it, and what went to the customer */}
            {d.version_no > 1 && <div className="small" style={{ padding: '4px 0' }}><b>Latest: revision {d.version_no - 1} (version {d.version_no})</b>
              {d.revised_options?.length > 0 && <> · revised: {(d.options ?? []).filter((o: any) => d.revised_options.includes(o.id)).map((o: any) => `option ${o.option_no}`).join(', ') || 'the charges'}</>}</div>}
            {d.sent_version && <div className="small" style={{ padding: '4px 0' }}>Last emailed: version {d.sent_version}
              {d.sent_options?.length > 0 && <> · {(d.options ?? []).filter((o: any) => d.sent_options.includes(o.id)).map((o: any) => `option ${o.option_no}`).join(', ')}</>}</div>}
            {d.responses.map((r: any, i: number) => <div key={`r${i}`} className="small" style={{ padding: '4px 0', borderTop: '1px solid var(--line-soft)' }}>
              <b>Customer: {RESPONSES.find(([k]) => k === r.response)?.[1] ?? r.response}</b> (v{r.version_no}){r.note && <>: {r.note}</>}{r.document_id && <> · evidence attached</>}
              <div className="muted">{fmtDateTime(r.at)} · {r.user_name}</div></div>)}
            {d.versions.map((v: any, i: number) => <div key={`v${i}`} className="small" style={{ padding: '4px 0', borderTop: '1px solid var(--line-soft)' }}>
              <b>{v.version_no === 1 ? 'Original' : `Revision ${v.version_no - 1}`}</b> (version {v.version_no}) kept — {v.reason}<div className="muted">{fmtDateTime(v.at)} · {v.made_by_name}</div></div>)}
          </div>}
          <div className="panel"><h2>Activity history</h2>
            {[...d.events].reverse().map((e: any, i: number) => <div key={i} className="small" style={{ padding: '5px 0', borderTop: '1px solid var(--line-soft)' }}>
              <b>{e.title}</b>{e.details && <>: {e.details}</>}<div className="muted">{fmtDateTime(e.at)} · {e.user_name}</div></div>)}
          </div>
        </div>
      </div></>}
    </div>
  );
}

/**
 * 5 Dec: the charges as the customer copy shows them — one block per route option, then origin charges / freight / local
 * charges — with our cost and margin beside them (for those allowed to see), and what the customer sees in each currency.
 */
function ChargesPanel({ d, buyingView, sellingView, profitView }: { d: any; buyingView: boolean; sellingView: boolean; profitView: boolean }) {
  const cur = d.currency;
  const groups: { key: string; title: string | null; lines: any[]; o?: any }[] = (d.options?.length ?? 0) > 1
    ? d.options.map((o: any) => ({ key: o.id, title: routeLabel(o), o, lines: d.lines.filter((l: any) => l.route_id === o.id) })).filter((g: any) => g.lines.length)
    : [{ key: 'all', title: null, lines: d.lines }];
  const SEC: [string, string][] = [['origin', 'Origin charges'], ['freight', 'Freight'], ['local', 'Local charges']];
  const n = 1 + (buyingView ? 1 : 0) + (profitView ? 1 : 0) + (sellingView ? 1 : 0);
  // 6 Dec: every figure in the charge's OWN currency (freight USD, local charges AED) — never an AED amount under a USD heading
  const costOf = (l: any): [string, number] => (l.cost_currency && l.cost_original != null ? [l.cost_currency, Number(l.cost_original) * Number(l.quantity)] : [cur, Number(l.cost_amount ?? 0)]);
  const sellOf = (l: any): [string, number] => (l.sell_currency ? [l.sell_currency, Number(l.sell_original) * Number(l.quantity)] : [cur, Number(l.sell_amount ?? 0)]);
  const byCur = (ls: any[], f: (l: any) => [string, number]) => { const m = new Map<string, number>();
    for (const l of ls) { if (l.optional) continue; const [c, v] = f(l); m.set(c, (m.get(c) ?? 0) + Math.round(v * 100)); }
    return [...m].sort(([a], [b]) => (a === cur ? -1 : b === cur ? 1 : a.localeCompare(b))).map(([c, v]) => fmtMoney((v / 100).toFixed(2), c)).join(' + '); };
  const base = (ls: any[], k: string) => ls.filter((l) => !l.optional).reduce((t, l) => t + Number(l[k] ?? 0), 0);
  const allIn = (ls: any[], f: (l: any) => [string, number], k: string, tail = ' all in') => (ls.some((l) => !l.optional && f(l)[0] !== cur)
    ? <div className="muted small">= {fmtMoney(base(ls, k).toFixed(2), cur)}{tail}</div> : null);   // only when another currency is in it
  const each = (c: string, rate: unknown, q: unknown) => (Number(q) !== 1 ? <div className="muted small">{fmtMoney(rate as string, c)} each</div> : null);
  const row = (l: any) => { const [cc, cv] = costOf(l), [sc, sv] = sellOf(l);
    return <tr key={l.id} className={l.optional ? 'q-opt' : ''}>
      <td>{l.description}{l.note && <span className="muted small"> ({l.note})</span>}
        <div className="muted small">{l.unit_name}{Number(l.quantity) !== 1 && ` × ${Number(l.quantity)}`}{l.optional && ' · if applicable, not in the total'}</div></td>
      {buyingView && <td className="num">{fmtMoney(cv.toFixed(2), cc)}{each(cc, cc === cur ? l.cost_rate : l.cost_original, l.quantity)}
        {cc !== cur && <div className="muted small">= {fmtMoney(l.cost_amount, cur)}</div>}</td>}
      {profitView && <td className="small">{l.margin_type === 'percent' ? `${Number(l.margin_value)}%` : l.margin_type === 'amount' ? `+${fmtMoney(l.margin_value, cur)}` : <span className="muted">fixed price</span>}</td>}
      {sellingView && <td className="num">{fmtMoney(sv.toFixed(2), sc)}{each(sc, sc === cur ? l.sell_rate : l.sell_original, l.quantity)}
        {sc !== cur && <div className="muted small">= {fmtMoney(l.sell_amount, cur)}</div>}</td>}</tr>; };
  const oldLocal = buyingView && cur !== 'AED' && d.lines.some((l: any) => l.section === 'local' && !(l.cost_currency && l.cost_original != null));
  const seen = sellingView ? customerView(d.lines, cur) : null;
  return <div className="panel q-charges"><h2>Charges <span className="muted small">(excluding VAT)</span></h2>
    {oldLocal && <div className="msg warn small">Some local charges have no currency of their own, so their figures count as {cur}. If they are AED amounts, press Edit — the form offers "They are AED amounts".</div>}
    <div className="table-wrap"><table className="t">
      <thead><tr><th>Charge</th>{buyingView && <th className="num">Cost</th>}{profitView && <th>Margin</th>}{sellingView && <th className="num">Selling (what the customer sees)</th>}</tr></thead>
      {groups.map((g) => <tbody key={g.key}>
        {g.title && <tr className="q-opt-head"><td colSpan={n}>{g.title}{d.selected_route_id === g.key && <b style={{ color: '#22543D' }}> — chosen</b>}
          {d.revised_options?.includes(g.key) && <span className="badge" style={{ background: '#D97706', marginLeft: 8 }}>Revised in revision {d.version_no - 1}</span>}</td></tr>}
        {SEC.map(([k, name]) => { const ls = g.lines.filter((l: any) => (l.section ?? 'freight') === k && !l.optional);
          return ls.length ? [<tr key={k} className="q-sec"><td colSpan={n}>{name}</td></tr>, ...ls.map(row)] : []; })}
        {g.lines.filter((l: any) => l.optional).map(row)}
        {(buyingView || sellingView) && <tr className="q-sum"><td>{g.title ? `Option ${g.o.option_no} total` : 'Total'}</td>
          {buyingView && <td className="num">{byCur(g.lines, costOf)}{allIn(g.lines, costOf, 'cost_amount')}</td>}
          {profitView && <td className="small">{(() => { const sl = base(g.lines, 'sell_amount'), m = sl - base(g.lines, 'cost_amount'); return sl > 0 ? `${(m / sl * 100).toFixed(1)}%` : ''; })()}</td>}
          {sellingView && <td className="num">{byCur(g.lines, sellOf)}{allIn(g.lines, sellOf, 'sell_amount')}</td>}</tr>}
      </tbody>)}
    </table></div>
    <dl className="kv q-totals">
      {d.totals.cost_total !== undefined && <><dt>Total cost</dt><dd>{byCur(d.lines, costOf)}{allIn(d.lines, costOf, 'cost_amount', ' all in, at the rates used')}</dd></>}
      {seen && <><dt>Total to customer</dt><dd><b>{totalsText(seen.totals(undefined))}</b>
        <div className="muted small">As the customer sees it (each currency to the nearest whole number){seen.totals(undefined).consolidated ? ` · all in ${fmtMoney(seen.totals(undefined).consolidated!.amount, cur)} at ${ratesText(seen.totals(undefined))}` : ''}</div></dd></>}
      {d.totals.margin !== undefined && <><dt>Margin</dt><dd>{fmtMoney(d.totals.margin, cur)}{d.totals.margin_pct !== null && ` (${d.totals.margin_pct}%)`}
        {d.totals.margin_pct !== null && Number(d.totals.margin_pct) < d.min_margin_pct && <span className="flag" style={{ marginLeft: 8 }}>Below {d.min_margin_pct}% — needs approval</span>}</dd></>}
    </dl>
  </div>;
}
