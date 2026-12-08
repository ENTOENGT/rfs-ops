'use client';
import { useState } from 'react';
import { api, fmtDateTime } from './api';
import { ModalX } from '@/components/ModalX';

/**
 * 4 Dec (point 3): open an email without leaving the CRM for the Outlook website.
 *  "View" shows it here (the page you are on stays); "Outlook app" opens it in the Outlook program on this computer.
 *  The website is only offered when the Outlook program cannot open it.
 */
export function MailOpen({ inboxId, emailId, webLink, className = 'small' }: { inboxId?: string; emailId?: string; webLink?: string | null; className?: string }) {
  const [m, setM] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const [web, setWeb] = useState(false);
  const q = inboxId ? `inbox_id=${inboxId}` : `email_id=${emailId}`;
  const get = async () => { if (m) return m; const r = await api(`/api/outlook/message?${q}`); setM(r); return r; };
  const view = async () => { setErr(''); setOpen(true); try { await get(); } catch (e: any) { setErr(e.message); } };
  // 5 Dec: the email comes down as an .eml file; opening it starts the Outlook program (this page stays)
  const [hint, setHint] = useState(false);
  const app = () => { setErr(''); setHint(true); setWeb(true); };
  const link = m?.web_link ?? webLink;
  return <span className={className} style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
    <button type="button" className="linkish" style={{ color: 'var(--navy-700)', margin: 0, padding: 0 }} onClick={view}>View email</button>
    <a href={`/api/outlook/message?${q}&eml=1`} download onClick={app} style={{ color: 'var(--navy-700)' }} title="Downloads the email; open the file and it opens in the Outlook program">Open in Outlook app</a>
    {hint && <span className="muted">Open the downloaded file — it opens in Outlook.</span>}
    {web && link && <a href={link} target="_blank" rel="noopener" className="muted" title="Only if the Outlook program did not open it">Outlook on the web</a>}
    {err && !open && <span className="flag">{err}</span>}
    {open && <div className="modal-bg">
      <div className="modal" role="dialog" aria-label="Email" style={{ maxWidth: 900, width: '95vw' }}><ModalX onClose={() => setOpen(false)} />
        <div style={{ display: 'flex', alignItems: 'start', gap: 10 }}><h2 style={{ margin: 0, flex: 1 }}>{m?.subject || 'Email'}</h2>
          <button className="btn small" onClick={() => setOpen(false)}>Close</button></div>
        {err && <div className="msg err small" style={{ marginTop: 8 }}>{err}</div>}
        {!m && !err && <p className="muted">Opening…</p>}
        {m && <>
          <p className="small" style={{ margin: '6px 0' }}><b>{m.from?.name || m.from?.address}</b> &lt;{m.from?.address}&gt; · {fmtDateTime(m.received_at)}<br />
            <span className="muted">To: {m.to.map((x: any) => x.address).join(', ')}{m.cc.length > 0 && ` · Cc: ${m.cc.map((x: any) => x.address).join(', ')}`}</span></p>
          {m.files.length > 0 && <p className="small" style={{ margin: '4px 0 8px' }}>📎 {m.files.map((f: any) => <a key={f.id} href={`/api/outlook/message?${q}&file=${encodeURIComponent(f.id)}`} target="_blank" rel="noreferrer" style={{ marginRight: 10 }}>{f.name}</a>)}</p>}
          {/* the message itself, in a closed box: no scripts, no forms, links open a new tab */}
          {m.html !== null ? <iframe title="Email" sandbox="allow-popups allow-popups-to-escape-sandbox" style={{ width: '100%', height: '60vh', border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }}
            srcDoc={`<base target="_blank">${m.html}`} />
            : <pre style={{ whiteSpace: 'pre-wrap', maxHeight: '60vh', overflow: 'auto' }}>{m.text}</pre>}
        </>}
      </div></div>}
  </span>;
}
