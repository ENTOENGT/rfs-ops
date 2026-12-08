'use client';
import { useState } from 'react';
import { ModalX } from './ModalX';

/** 8 Dec (point 4): the reason / note box for quotation actions — an in-page dialog, so no browser pop-up can block the button. */
export function AskDialog({ title, label, optional, check, okText = 'OK', onOk, onClose }: {
  title: string; label: string; optional?: boolean; check?: string; okText?: string;
  onOk: (text: string, checked: boolean) => Promise<void> | void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await onOk(text.trim(), checked); } finally { setBusy(false); } };
  return <div className="modal-bg"><div className="modal" role="dialog" aria-label={title} style={{ maxWidth: 520 }}>
    <ModalX onClose={onClose} />
    <h2>{title}</h2>
    <label className="f"><span>{label}</span><textarea rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} /></label>
    {check && <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> {check}</label>}
    <div className="actions"><button className="btn" onClick={onClose}>Back</button>
      <button className="btn primary" disabled={busy || (!optional && !text.trim())} onClick={go}>{busy ? 'Saving…' : okText}</button></div>
  </div></div>;
}
