'use client';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { api, fmtDate, fmtMoney } from '@/components/api';
import { detailRows, viaOf } from '@/lib/jobfileRules';
import { ratesText, sectionsOf } from '@/lib/quoteView';

/**
 * The customer copy of a quotation: selling rates and total only. The server sends nothing else for this view
 * (no cost, no margin, no internal history), so nothing can slip onto the printout. Print → "Save as PDF" for a PDF.
 */
export default function QuotePrint({ params }: { params: { id: string } }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  // 4 Dec: the options that go to the customer are saved on the quotation — this page, the PDF and the email all use them
  const [opts, setOpts] = useState<any>(null);
  // 8 Dec (point 4): ?preview=1 shows a draft before approval (stamped DRAFT)
  const preview = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('preview') === '1';
  const reload = () => { api(`/api/quotations/${params.id}?view=customer${preview ? '&preview=1' : ''}`).then(setD).catch((e) => setErr(e.message));
    if (!preview) api(`/api/email-draft?kind=quotation&id=${params.id}`).then((r) => setOpts(r.route_options ? r : null)).catch(() => setOpts(null)); };
  useEffect(reload, [params.id]);
  const pick = async (oid: string, on: boolean) => { const next = on ? [...opts.picked, oid] : opts.picked.filter((x: string) => x !== oid);
    if (!next.length) return;
    try { await api(`/api/quotations/${params.id}`, { body: { action: 'pick_options', options: next } }); reload(); } catch (e: any) { setErr(e.message); } };
  if (err) return <div className="page"><div className="msg err">{err}</div><Link className="btn" href={`/quotations/${params.id}`}>Back</Link></div>;
  if (!d) return <div className="page muted">Loading…</div>;
  const c = d.company;
  const cargo = [d.cargo_description, d.packages && `${d.packages} packages`, d.gross_weight_kg && `${Number(d.gross_weight_kg).toLocaleString()} kg`,
    d.volume_cbm && `${Number(d.volume_cbm)} CBM`, d.chargeable_weight_kg && `chargeable ${Number(d.chargeable_weight_kg).toLocaleString()} kg`].filter(Boolean).join(' · ');
  const block = (title: string, text?: string | null) => text ? <div className="qp-block"><h3>{title}</h3><p>{text}</p></div> : null;
  return (
    <div className="page qp">
      <style>{`@media print { @page { size: A4 portrait; margin: 14mm; } }`}</style>
      <div className="page-head no-print"><h1>Customer copy — {d.quote_no}</h1><span className="spacer" />
        <Link className="btn" href={`/quotations/${params.id}`}>Back</Link>
        <a className="btn" href={`/api/quotations/${params.id}?format=xlsx`}>Excel</a>
        <a className="btn" href={`/api/quotations/${params.id}?format=pdf${preview ? '&preview=1' : ''}`}>Download PDF</a>
        <button className="btn primary" onClick={() => window.print()}>Print / Save as PDF</button></div>
      <p className="muted small no-print" style={{ marginTop: -6 }}>This is exactly what the customer sees: selling rates only. To get a PDF, click Print and choose "Save as PDF".</p>
      {opts && <div className="panel no-print" style={{ marginBottom: 10 }}><b className="small">Options that go to the customer{d.revision ? ` (revision ${d.revision.no})` : ''}</b>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 4 }}>{opts.route_options.map((o: any) => <label key={o.id} className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={opts.picked.includes(o.id)} disabled={opts.picked.length === 1 && opts.picked.includes(o.id)} onChange={(e) => pick(o.id, e.target.checked)} />
          {o.name}{o.revised && <span className="badge" style={{ background: '#D97706' }}>Revised</span>}</label>)}</div>
        <p className="muted small" style={{ margin: '4px 0 0' }}>Only the ticked options are on this copy, the PDF and the email.</p></div>}
      <div className="qp-sheet">
        <div className="qp-top">
          <img src="/brand/logo.png" alt={c.company_name} className="qp-logo" />
          <div className="qp-co"><b>{c.company_name}</b>{c.company_address && <div>{c.company_address}</div>}
            {(c.company_phone || c.company_email) && <div>{[c.company_phone, c.company_email].filter(Boolean).join(' · ')}</div>}
            {c.company_trn && <div>TRN {c.company_trn}</div>}</div>
        </div>
        {d.stamp && <div className="msg err" style={{ textAlign: 'center', fontWeight: 700 }}>{d.stamp}</div>}
        {d.revision ? <div className="qp-revtop"><span className="qp-revtag">REVISED QUOTATION</span><span className="qp-rev">Revision {d.revision.no} · {fmtDate(d.revision.date)}</span></div>
          : <h2 className="qp-title">Quotation</h2>}
        <div className="qp-meta">
          <div><span>To</span><b>{d.customer.name}</b>{d.customer.contact && <div>Attn: {d.customer.contact}</div>}
            {d.customer.address && <div>{d.customer.address}</div>}{d.customer.trn && <div>TRN {d.customer.trn}</div>}</div>
          <dl>
            <dt>Quotation no.</dt><dd>{d.quote_no}{d.revision && ` Rev. ${d.revision.no}`}</dd><dt>Date</dt><dd>{fmtDate(d.date)}</dd>
            {d.revision && <><dt>Revised on</dt><dd>{fmtDate(d.revision.date)}</dd></>}<dt>Valid until</dt><dd>{fmtDate(d.valid_until)}</dd>
            {d.enquiry_reference && <><dt>Your reference</dt><dd>{d.enquiry_reference}</dd></>}
          </dl>
        </div>
        <dl className="qp-ship">
          <dt>Service</dt><dd>{d.service_name} · {d.direction_name}</dd>
          {(d.origin || d.destination) && <><dt>Route</dt><dd>{[d.origin, d.destination].filter(Boolean).join(' → ')}{d.via && <b> via {d.via}</b>}</dd></>}
          {cargo && <><dt>Cargo</dt><dd>{cargo}</dd></>}
        </dl>
        {/* Part G2: one table per route option, each with its own total; the customer picks one */}
        {(d.options ?? [{ option_no: null, lines: d.lines, total: d.total, totals: d.totals, details: d.details }]).map((o: any) => <div key={o.option_no ?? 'all'} style={{ marginBottom: 14 }}>
          {o.option_no && <h3 style={{ margin: '10px 0 4px', fontSize: 14 }}>Option {o.option_no}: {[o.pol, o.pod].filter(Boolean).join(' → ')}{viaOf(o.details?.routing) && ` via ${viaOf(o.details?.routing)}`}{o.label ? ` — ${o.label}` : ''}{o.selected ? ' (chosen)' : ''}
            {o.revised && d.revision && <span className="qp-rev"> · revised in revision {d.revision.no}</span>}</h3>}
          {/* 9 Dec: the details as a small table, the routing on its own row (same as the PDF and the email) */}
          {(() => { const all = detailRows(o.details), routing = all.find(([k]) => k === 'Routing')?.[1], cells = all.filter(([k]) => k !== 'Routing');
            return all.length > 0 && <table className="qp-lines" style={{ marginBottom: 8 }}>
              {cells.length > 0 && <thead><tr>{cells.map(([k]) => <th key={k} style={{ fontWeight: 500 }}>{k}</th>)}</tr></thead>}
              <tbody>{cells.length > 0 && <tr>{cells.map(([k, v]) => <td key={k}><b>{v}</b></td>)}</tr>}
                {routing && <tr><td colSpan={Math.max(cells.length, 1)}><span className="qp-note">Routing </span>{routing}</td></tr>}</tbody></table>; })()}
          <table className="qp-lines">
            <thead><tr><th>Description</th><th>Charged</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Amount</th></tr></thead>
            {/* migration 044: our local charges under their own heading; "if applicable" lines after the total, not counted */}
            {(() => { const secs = sectionsOf(o.lines);
              const row = (l: any, i: number) => <tr key={i} className="qp-line"><td>{l.description}{l.note ? ` (${l.note})` : ''}</td><td>{l.unit_name}</td><td className="num">{Number(l.quantity)}</td>
                <td className="num">{fmtMoney(l.rate, '')}</td><td className="num">{fmtMoney(l.amount, l.currency)}</td></tr>;
              // 4 Dec: origin charges, freight and local charges in their own blocks, each with its subtotal
              return <tbody>{secs.map((x) => <Fragment key={x.key}>{secs.length > 1 && <tr className="qp-sec"><td colSpan={5}>{x.title}</td></tr>}
                {x.lines.map((l: any, i: number) => row(l, i))}
                {secs.length > 1 && x.subtotal.map((b) => <tr key={x.key + b.currency} className="qp-sub"><td colSpan={4} className="num">{x.title.replace(/ \(.*\)$/, '')} total</td><td className="num">{fmtMoney(b.amount, b.currency)}</td></tr>)}</Fragment>)}</tbody>; })()}
            <tfoot>{o.totals.by_currency.map((b: any) => <tr key={b.currency}><td colSpan={4} className="num"><b>{o.option_no ? `Option ${o.option_no} total` : 'Total'}{o.totals.by_currency.length > 1 ? ` in ${b.currency}` : ''}</b></td><td className="num"><b>{fmtMoney(b.amount, b.currency)}</b></td></tr>)}
              {o.totals.consolidated && <tr className="qp-all"><td colSpan={4} className="num">All in {o.totals.consolidated.currency} at {ratesText(o.totals)}</td><td className="num">{fmtMoney(o.totals.consolidated.amount, o.totals.consolidated.currency)}</td></tr>}
              {o.lines.some((l: any) => l.optional) && <><tr><td colSpan={5}><b>If applicable (not included in the total)</b></td></tr>
                {o.lines.filter((l: any) => l.optional).map((l: any, i: number) => <tr key={i} className="qp-line"><td>{l.description}{l.note ? ` (${l.note})` : ''}</td><td>{l.unit_name}</td><td className="num">{Number(l.quantity)}</td>
                  <td className="num">{fmtMoney(l.rate, '')}</td><td className="num">{fmtMoney(l.amount, l.currency)}</td></tr>)}</>}</tfoot>
          </table></div>)}
        {d.options?.length > 1 && <p className="qp-note">Please tell us which option you choose.</p>}
        {c.quote_vat_note && <p className="qp-note qp-vat">{c.quote_vat_note}</p>}
        {block('Scope of service', d.scope)}{block('Exclusions', d.exclusions)}{block('Terms and conditions', d.terms)}{block('Payment / commercial conditions', d.payment_terms)}{block('Additional remarks', d.additional_remarks)}
        <p className="qp-sign">Thanks and Regards,<br /><b>{d.prepared_by}</b><br />{c.company_name}</p>
        {/* 5 Dec: the same footer line as the PDF */}
        <p className="qp-digital">This is a digitally printed document. No signature is required.</p>
      </div>
    </div>
  );
}
