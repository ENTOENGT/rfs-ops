'use client';
import { ReactNode, useEffect, useState } from 'react';

/**
 * 11 Dec: the AI panels on the Rates & quotation tab and the quotation page can be closed (×) — a small round AI button then
 * waits at the side of the screen and opens them again. The panels stay mounted while closed, so nothing they hold is lost;
 * they open as before every time the page is first opened, and stay closed while working on it (tab changes included).
 */
const closedFor = new Set<string>();   // shortcut: kept for this browser tab only, upgrade to a saved preference if asked

export function AiDock({ id, children }: { id: string; children: ReactNode }) {
  const [closed, setClosed] = useState(() => closedFor.has(id));
  const [leaving, setLeaving] = useState(false);
  useEffect(() => { setClosed(closedFor.has(id)); }, [id]);
  const close = () => {
    setLeaving(true);
    setTimeout(() => { closedFor.add(id); setClosed(true); setLeaving(false); }, 160);
  };
  const open = () => { closedFor.delete(id); setClosed(false); };
  return <>
    <div className={`ai-dock${leaving ? ' ai-dock-out' : ''}`} hidden={closed}>
      <button type="button" className="ai-dock-x" aria-label="Close the AI suggestions" title="Close the AI suggestions" onClick={close}>×</button>
      <div className="ai-dock-inner">{children}</div>
    </div>
    {closed && <button type="button" className="ai-fab" aria-label="Show the AI suggestions" title="Show the AI suggestions" onClick={open}><span className="ai-fab-core"><svg className="ai-fab-bolt" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg>AI</span></button>}
  </>;
}
