/**
 * 4 Dec (point 3): an email opened from the CRM without going to the Outlook website.
 *  - "View here": the email itself (from, to, date, the message, its files) shown inside the CRM — the page you were on stays.
 *  - "Open in Outlook app": a link the Outlook program on the computer opens (classic Outlook for Windows: outlook:<EntryID>).
 *  - The website link is kept only as the last way, when there is no Outlook program.
 * Only emails in YOUR mailbox (Outlook gives each person their own); someone else's email shows its copy saved in the CRM.
 */
import { Actor } from './auth';
import { ApiError, bad, notFound, one } from './db';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

async function myMessage(actor: Actor, p: { inbox_id?: string | null; email_id?: string | null }) {
  if (isUuid(p.inbox_id)) {
    const r = await one('select ms_message_id from outlook_inbox where id = $1 and user_id = $2', [p.inbox_id, actor.id]);
    if (!r) throw notFound('Email');
    return r.ms_message_id as string;
  }
  if (isUuid(p.email_id)) {
    const e = await one('select message_id from email_messages where id = $1', [p.email_id]);
    if (!e) throw notFound('Email');
    const { loadFile } = await import('./jobfiles');
    const f = await one('select job_file_id from email_messages where id = $1', [p.email_id]);
    if (f?.job_file_id) await loadFile(actor, f.job_file_id);                 // only someone who can open the shipment
    const r = e.message_id ? await one('select ms_message_id from outlook_inbox where internet_message_id = $1 and user_id = $2 limit 1', [e.message_id, actor.id]) : null;
    if (!r) throw new ApiError(404, 'NOT_IN_MY_MAILBOX', 'This email is not in your mailbox — its copy on the shipment is shown instead');
    return r.ms_message_id as string;
  }
  throw bad('Which email?');
}

/** The email for "View here", plus the links to the Outlook program and (last way) the website. */
export async function viewMessage(actor: Actor, p: { inbox_id?: string | null; email_id?: string | null }) {
  const id = await myMessage(actor, p);
  const { graph } = await import('./outlook');
  const enc = encodeURIComponent(id);
  const m: any = await graph(actor.id, `/me/messages/${enc}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,webLink,hasAttachments`);
  const files: any[] = m.hasAttachments ? ((await graph(actor.id, `/me/messages/${enc}/attachments?$select=id,name,size,contentType,isInline`).catch(() => null))?.value ?? []).filter((a: any) => !a.isInline) : [];
  return {
    subject: m.subject ?? '', from: m.from?.emailAddress ?? null, received_at: m.receivedDateTime ?? null,
    to: (m.toRecipients ?? []).map((r: any) => r.emailAddress), cc: (m.ccRecipients ?? []).map((r: any) => r.emailAddress),
    html: m.body?.contentType === 'html' ? String(m.body.content ?? '') : null, text: m.body?.contentType !== 'html' ? String(m.body?.content ?? '') : null,
    files: files.map((a) => ({ id: a.id, name: a.name, size: a.size, type: a.contentType })),
    desktop_link: await desktopLink(actor.id, id), web_link: m.webLink ?? null,
  };
}

/** classic Outlook (Windows) opens "outlook:" + the message's EntryID in hex — Outlook gives the EntryID for its own id. */
export async function desktopLink(userId: string, msId: string) {
  try {
    const { graph } = await import('./outlook');
    const r: any = await graph(userId, '/me/translateExchangeIds', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputIds: [msId], sourceIdType: 'restId', targetIdType: 'entryId' }) });
    const b64 = String(r?.value?.[0]?.targetId ?? '').replace(/-/g, '+').replace(/_/g, '/');
    if (!b64) return null;
    return `outlook:${Buffer.from(b64, 'base64').toString('hex').toUpperCase()}`;
  } catch { return null; }
}

/** One file of the email, downloaded through the CRM (stays in the CRM tab). */
export async function messageFile(actor: Actor, p: { inbox_id?: string | null; email_id?: string | null }, fileId: string) {
  const id = await myMessage(actor, p);
  const { graph } = await import('./outlook');
  const a: any = await graph(actor.id, `/me/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(fileId)}`);
  const buf = Buffer.from(String(a?.contentBytes ?? ''), 'base64');
  if (!buf.length) throw notFound('File');
  const name = String(a.name ?? 'file').replace(/[^\w.\- ()]/g, '_');
  return new Response(buf, { headers: { 'Content-Type': String(a.contentType || 'application/octet-stream'), 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'no-store' } });
}
