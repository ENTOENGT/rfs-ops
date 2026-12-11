'use client';
import { useState } from 'react';
import { api } from '@/components/api';
import { uploadToShipment } from './upload';
import { ModalX } from '@/components/ModalX';

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * "Email" button: the system writes the email and you check it. Then either
 *  - "Send from my Outlook" (Outlook pilot users who connected their mailbox): sent from your own mailbox, noted as sent; or
 *  - "Open in my email": your own email program opens with it ready to send; noted as prepared.
 */
export function EmailButton({ kind, id, label = 'Email', className = 'btn', update, onLogged }: {
  kind: 'vendor_request' | 'quotation' | 'job_file' | 'case' | 'enquiry_missing' | 'vendor_missing' | 'clarify_customer' | 'clarify_vendor' | 'reply'; id: string; label?: string; className?: string; update?: string; onLogged?: (r?: { status: 'sent' | 'prepared'; to: string[] }) => void;
}) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  const [extra, setExtra] = useState('');
  const [extraCc, setExtraCc] = useState('');
  const [copied, setCopied] = useState(false);
  const [outlook, setOutlook] = useState<any>(null);
  const [sending, setSending] = useState(false);
  const [newThread, setNewThread] = useState(false);              // 9 Dec: start a new conversation instead of continuing the one there
  const [sentTo, setSentTo] = useState<string[] | null>(null);
  const [attachPdf, setAttachPdf] = useState(true);              // 23 Nov: the quotation PDF goes with it
  const [off, setOff] = useState<string[]>([]);                   // point 8: customer documents the person unticked
  // 7 Dec (point 8): files added by hand here — saved on the enquiry, sent with this email (untick to leave one out)
  const [added, setAdded] = useState<{ id: string; name: string; size: number }[]>([]);
  const [adding, setAdding] = useState('');
  const addFiles = async (list: FileList | null) => {
    if (!list?.length || !d?.upload_file_id) return;
    setErr('');
    const have = [...(d.files ?? []), ...added];
    const next = [...added];
    for (const file of Array.from(list)) {
      if (have.some((x: any) => x.name === file.name && (!x.size || x.size === file.size)) || next.some((x) => x.name === file.name)) { setErr(`${file.name} is already attached.`); continue; }
      setAdding(file.name);
      try { next.push({ id: await uploadToShipment(d.upload_file_id, file, 'email_attachment', 'Added in the email box'), name: file.name, size: file.size }); }
      catch (e: any) { setErr(`${file.name} was not added: ${e.message}`); }
    }
    setAdding(''); setAdded(next);
  };
  const extraIds = () => added.map((x) => x.id).filter((x) => !off.includes(x));
  const load = async (u?: string, opts?: string[]) => {
    setErr(''); setCopied(false); setSentTo(null);
    if (!outlook) api('/api/outlook').then(setOutlook).catch(() => setOutlook({}));
    const o = opts ?? d?.picked;                                      // 4 Dec (point 10): the quotation options ticked to go out
    try { const r = await api(`/api/email-draft?${new URLSearchParams({ kind, id, ...(u ?? update ? { update: (u ?? update)! } : {}), ...(o?.length ? { options: o.join(',') } : {}) })}`); setD(r); }
    catch (e: any) { setErr(e.message); setD({ error: true }); }
  };
  const typed = (t: string) => t.split(/[,;\s]+/).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  const to = d?.recipients ? [...d.recipients.filter((r: any) => r.picked && r.place !== 'cc').map((r: any) => r.email), ...typed(extra)] : [];
  const cc = d?.recipients ? [...d.recipients.filter((r: any) => r.picked && r.place === 'cc').map((r: any) => r.email), ...typed(extraCc)].filter((x) => !to.includes(x)) : [];
  const toggle = (email: string) => setD({ ...d, recipients: d.recipients.map((x: any) => x.email === email ? { ...x, picked: !x.picked } : x) });
  const removeP = async (email: string) => {
    if (!confirm(`Take ${email} off this shipment's emails? They will not be added again unless someone types them in.`)) return;
    try { await api(`/api/job-files/${d.file_id}/email-people`, { body: { email } }); setD({ ...d, recipients: d.recipients.filter((x: any) => x.email !== email) }); }
    catch (e: any) { setErr(e.message); }
  };
  const row = (r: any) => <label key={r.email} className="check" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
    <input type="checkbox" checked={r.picked} onChange={() => toggle(r.email)} />
    <span>{r.name !== r.email ? <>{r.name} </> : null}<span className="muted small">&lt;{r.email}&gt;{r.role ? ` · ${r.role}` : ''}</span></span>
    {r.removable && d.file_id && <button type="button" className="linkish small" title="Take off this shipment's emails" onClick={(e) => { e.preventDefault(); removeP(r.email); }}>×</button>}</label>;
  const mailto = d?.subject !== undefined
    ? `mailto:${to.map(encodeURIComponent).join(',')}?${cc.length ? `cc=${cc.map(encodeURIComponent).join(',')}&` : ''}subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body.replace(/\r?\n/g, '\r\n'))}` : '';
  const optQ = d?.picked?.length ? `&options=${d.picked.join(',')}` : '';
  // the ticks are saved on the quotation, so "See the file", the download, the print copy and the sent PDF all show the same options
  const pickOpt = async (oid: string, on: boolean) => { const next = on ? [...(d.picked ?? []), oid] : (d.picked ?? []).filter((x: string) => x !== oid);
    if (!next.length) return;
    try { await api(`/api/quotations/${id}`, { body: { action: 'pick_options', options: next } }); load(d.update, next); } catch (e: any) { setErr(e.message); } };
  const log = () => api('/api/email-draft', { body: { kind, id, update: d.update, options: d.picked, to, cc, subject: d.subject, body: d.body } }).then(() => onLogged?.({ status: 'prepared', to })).catch(() => {});
  const canSend = !!(outlook?.configured && outlook?.pilot && outlook?.connected);
  // 7 Dec: a quotation (charges table, Accept / Reject / Negotiate buttons) or an email with files cannot go through a mailto link
  // (plain text only) — it comes down as an email file that opens in Outlook ready to send, formatted and with the files attached
  const rich = !!(d?.blocks || d?.attach || d?.files?.length || added.length);
  const [made, setMade] = useState('');
  // 11 Dec: what the check found before the email goes (an agent's cost to the customer, our price to an agent…)
  const [check, setCheck] = useState<null | { warnings: string[]; again: () => void }>(null);
  const open = async (checked = false) => {
    if (!rich) { window.location.href = mailto; log(); return; }
    setErr(''); setMade(''); setCheck(null);
    try {
      const res = await fetch('/api/email-send', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eml: true, kind, id, update: d.update, options: d.picked, to, cc, subject: d.subject, body: d.body, attach_pdf: attachPdf, checked,
          attach_ids: (d.files ?? []).map((f: any) => f.id).filter((x: string) => !off.includes(x)), extra_ids: extraIds() }) });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        if (j.error?.code === 'CHECK_EMAIL') return void setCheck({ warnings: j.error.details?.warnings ?? [], again: () => open(true) });
        throw new Error(j.error?.message ?? 'The email could not be made');
      }
      const url = URL.createObjectURL(await res.blob()), a = document.createElement('a');
      a.href = url; a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'Email.eml';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
      setMade(a.download); log();
    } catch (e: any) { setErr(e.message); }
  };
  const ticks = canSend || rich;
  const send = async (checked = false) => {
    setSending(true); setErr(''); setCheck(null);
    try { const r = await api('/api/email-send', { body: { kind, id, update: d.update, options: d.picked, to, cc, subject: d.subject, body: d.body, attach_pdf: attachPdf, new_thread: newThread, checked,
      attach_ids: (d.files ?? []).map((f: any) => f.id).filter((x: string) => !off.includes(x)), extra_ids: extraIds() } }); setSentTo(r.to); onLogged?.({ status: 'sent', to: r.to }); }
    catch (e: any) { if (e.code === 'CHECK_EMAIL') setCheck({ warnings: e.details?.warnings ?? [], again: () => send(true) }); else setErr(e.message); }
    setSending(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(`To: ${to.join(', ')}${cc.length ? `\nCC: ${cc.join(', ')}` : ''}\nSubject: ${d.subject}\n\n${d.body}`); setCopied(true); log(); } catch { setErr('Copy did not work — select the text and copy it by hand.'); }
  };
  return <>
    <button className={className} type="button" onClick={() => load()}>✉ {label}</button>
    {d && <div className="modal-bg"><div className="modal wide" role="dialog" aria-label="Email"><ModalX onClose={() => setD(null)} />
      <h2>Email</h2>
      {err && <div className="msg err">{err}</div>}
      {check && <div className="msg warn" role="alert"><b>Please check before it goes — this email may share what the other side must not see:</b>
        <ul style={{ margin: '6px 0' }}>{check.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        <div style={{ display: 'flex', gap: 8 }}><button className="btn small" onClick={() => setCheck(null)}>Edit the email</button>
          <button className="btn small danger" onClick={check.again}>It is fine — send anyway</button></div></div>}
      {sentTo && <div className="msg ok">Sent from your Outlook ({outlook?.ms_email}) to {sentTo.join(', ')}{d.attach && attachPdf ? `, with ${d.attach.name}` : ''}. It is in your Sent Items too.</div>}
      {!d.error && !sentTo && <>
        {canSend && <p className="muted small" style={{ margin: '0 0 8px' }}>Sends from your Outlook: <b>{outlook.ms_email}</b></p>}
        {outlook?.pilot && outlook?.configured && !outlook?.connected && <div className="msg warn small">Connect your Outlook (menu → My Outlook) to send from here.</div>}
        {d.note && <div className="msg warn small">{d.note}</div>}
        {d.options && <label className="f"><span>Which email?</span><select value={d.update} onChange={(e) => load(e.target.value)}>
          {d.options.map(([c, n]: [string, string]) => <option key={c} value={c}>{n}</option>)}</select></label>}
        {d.template && <p className="muted small" style={{ margin: '0 0 8px' }}>Template: {d.template.name} ({d.template.source === 'saved' ? 'your company\'s template' : 'standard text'})</p>}
        {d.route_options?.length > 1 && <div className="f"><span>Options in this email{d.version_no > 1 ? ` (version ${d.version_no})` : ''}</span>
          <div className="checks">{d.route_options.map((o: any) => <label key={o.id} className="check" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={d.picked.includes(o.id)} disabled={d.picked.length === 1 && d.picked.includes(o.id)} onChange={(e) => pickOpt(o.id, e.target.checked)} />
            <span>Option {o.option_no}: {o.name}{o.revised && <span className="badge" style={{ marginLeft: 6, background: '#D97706' }}>Revised in this version</span>}</span></label>)}</div>
          <span className="muted small">Only the ticked options go to the customer — in the email, the PDF and the answer buttons. {canSend ? '"See the file" shows the PDF.' : ''}</span></div>}
        {d.missing?.length > 0 && <div className="msg warn small">Not known yet — fill these in before sending: {d.missing.map((m: string) => `[${m}]`).join(', ')}</div>}
        <div className="f"><span>To</span>
          {d.recipients.some((r: any) => r.place !== 'cc') && <div className="checks">{d.recipients.filter((r: any) => r.place !== 'cc').map(row)}</div>}
          <input style={{ marginTop: 6 }} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="Other To address(es), separated by commas" /></div>
        <div className="f"><span>CC</span>
          {d.recipients.some((r: any) => r.place === 'cc') && <div className="checks">{d.recipients.filter((r: any) => r.place === 'cc').map(row)}</div>}
          <input style={{ marginTop: 6 }} value={extraCc} onChange={(e) => setExtraCc(e.target.value)} placeholder="Other CC address(es), separated by commas" />
          {d.file_id && <span className="muted small">Addresses you type here stay on this shipment's later emails. × takes someone off for good.</span>}</div>
        {/* 9 Dec: an email in an existing conversation keeps its subject; a new conversation can be started on purpose */}
        {d.thread && !newThread
          ? <div className="f"><span>Subject</span><div><b>{d.thread.subject}</b>
              <div className="muted small">Continues the conversation with {d.thread.with} ({d.thread.count} email{d.thread.count === 1 ? '' : 's'} so far) — same thread, same subject.{' '}
                <button type="button" className="linkish" onClick={() => setNewThread(true)}>Start a new conversation instead</button></div></div></div>
          : <label className="f"><span>Subject</span><input value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} />
              {d.thread && <span className="muted small">A new conversation. <button type="button" className="linkish" onClick={() => { setNewThread(false); setD({ ...d, subject: d.thread.subject }); }}>Continue the existing one</button></span>}</label>}
        <label className="f"><span>Message (you can change it here or in your email program)</span>
          <textarea rows={14} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} style={{ fontFamily: 'inherit' }} /></label>
        {d.attach && <div className="attach-row">
          {ticks ? <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={attachPdf} onChange={(e) => setAttachPdf(e.target.checked)} />
            📎 Attach <b>{d.attach.name}</b>{d.attach.href ? '' : ' (made by RFS CRM)'}{d.blocks && ' · the charges go as a table'}</label>
            : <span className="small">📎 For "Open in my email": <a href={d.attach.href ?? `/api/quotations/${id}?format=pdf${optQ}`}>download {d.attach.name}</a> and attach it.</span>}
          {ticks && <a className="small" href={d.attach.href ? `${d.attach.href}?view=1` : `/api/quotations/${id}?format=pdf&view=1${optQ}`} target="_blank" rel="noreferrer">See the file</a>}
        </div>}
        {d.files?.length > 0 && <div className="attach-row" style={{ display: 'block' }}>
          <div className="small"><b>📎 The customer's documents</b> {ticks ? '— untick what the agent does not need:' : '— for "Open in my email", download and attach them:'}</div>
          {d.files.map((f: any) => ticks
            ? <label key={f.id} className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={!off.includes(f.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== f.id) : [...off, f.id])} />
              {f.name}{f.size ? <span className="muted"> · {size(f.size)}</span> : null} <a className="muted" href={`/api/jf-files/${f.id}?view=1`} target="_blank" rel="noreferrer">see</a></label>
            : <div key={f.id} className="small"><a href={`/api/jf-files/${f.id}`}>{f.name}</a></div>)}
        </div>}
        {made && <div className="msg ok small"><b>{made}</b> has downloaded. Open it and it opens in Outlook, formatted and with the files attached — check it and press Send.</div>}
        {d.file_notes?.length > 0 && <div className="msg warn small">{d.file_notes.map((t: string, i: number) => <div key={i}>⚠ {t}</div>)}</div>}
        {d.upload_file_id && <div className="attach-row" style={{ display: 'block' }}>
          {added.map((f) => <label key={f.id} className="small" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={!off.includes(f.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== f.id) : [...off, f.id])} />
            📎 {f.name} <span className="muted">· {size(f.size)} · added by you</span></label>)}
          <label className="btn small" style={{ marginTop: 4 }}>{adding ? `Adding ${adding}…` : '📎 Add files'}
            <input type="file" multiple hidden disabled={!!adding} accept=".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.docx,.doc,.eml,.msg"
              onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} /></label>
          <span className="muted small"> PDF, pictures, Excel, Word or saved emails, up to 10 MB each. They are kept on the enquiry too.</span>
        </div>}
        {!rich && mailto.length > 1900 && <p className="muted small">This email is long. If your email program shows it cut short, use "Copy text" and paste it instead.</p>}
        {copied && <div className="msg ok small">Copied. Paste it into a new email.</div>}
      </>}
      <div className="actions"><button className="btn" onClick={() => setD(null)}>Close</button>
        {!d.error && !sentTo && <><button className="btn" onClick={copy}>Copy text</button>
          <button className={canSend ? 'btn' : 'btn primary'} disabled={to.length === 0} title={to.length ? '' : 'Choose or type at least one email address'} onClick={() => open()}>Open in my email</button>
          {canSend && <button className="btn primary" disabled={to.length === 0 || sending} title={to.length ? '' : 'Choose or type at least one email address'} onClick={() => send()}>{sending ? 'Sending…' : 'Send from my Outlook'}</button>}</>}</div>
    </div></div>}
  </>;
}
