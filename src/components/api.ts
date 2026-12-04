'use client';
export class ApiErr extends Error { constructor(public status: number, public code: string, msg: string, public details?: any) { super(msg); } }

/**
 * 4 Dec (point 7): while an action runs, the button that started it shows a spinner and cannot be pressed twice; then a short
 * "done" or "failed" effect. Only for actions that change something (a body or a method), never for page loads.
 */
function busyButton(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.activeElement as HTMLElement | null;
  return el && (el.classList.contains('btn') || el.classList.contains('linkish')) && !el.classList.contains('is-busy') ? el : null;
}
function settle(el: HTMLElement | null, ok: boolean) {
  if (!el) return;
  el.classList.remove('is-busy'); el.removeAttribute('aria-busy');
  if (!el.isConnected) return;
  const c = ok ? 'is-done' : 'is-failed';
  el.classList.add(c); setTimeout(() => el.classList.remove(c), 900);
}

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const btn = init?.body || (init?.method && init.method !== 'GET') ? busyButton() : null;
  if (btn) { btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true'); }
  try { const r = await call<T>(path, init); settle(btn, true); return r; } catch (e) { settle(btn, false); throw e; }
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error ?? {};
    if (res.status === 401 && typeof window !== 'undefined' && !location.pathname.startsWith('/login'))
      location.href = '/login?next=' + encodeURIComponent(location.pathname);
    if (e.code === 'PASSWORD_CHANGE_REQUIRED' && typeof window !== 'undefined') location.href = '/change-password';
    throw new ApiErr(res.status, e.code ?? 'ERROR', e.message ?? 'Request failed', e.details);
  }
  return data as T;
}

export const fmtMoney = (v: string | null | undefined, cur = 'AED') =>
  v == null ? '—' : `${cur} ${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtDate = (v?: string | null) =>
  v ? new Date(v.length === 10 ? v + 'T00:00:00' : v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
export const fmtDateTime = (v?: string | null) =>
  v ? new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
export const slot = (a?: string | null, b?: string | null) => (a ? `${a.slice(0, 5)}${b ? '–' + b.slice(0, 5) : ''}` : '—');

/**
 * Point 5 (1 Dec): after "Fill in", go to what was filled — the first row whose heading is one of these labels (page shown, not
 * the top) — and light it up for a moment. Nothing happens when it is not on the page.
 */
export function flashField(labels: string[], wait = 450) {
  if (typeof document === 'undefined' || !labels.length) return;
  setTimeout(() => {
    const want = labels.map((l) => l.toLowerCase());
    const el = [...document.querySelectorAll<HTMLElement>('dt, label.f > span, h2, h3')].find((x) => want.includes((x.textContent ?? '').replace(/\s*\*$/, '').trim().toLowerCase()));
    if (!el) return;
    const box = el.tagName === 'SPAN' ? el.parentElement! : el;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const all = [box, ...(box.tagName === 'DT' && box.nextElementSibling ? [box.nextElementSibling as HTMLElement] : [])];
    all.forEach((x) => x.classList.add('ai-flash'));
    setTimeout(() => all.forEach((x) => x.classList.remove('ai-flash')), 3000);
  }, wait);
}
