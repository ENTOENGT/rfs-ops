/**
 * G3 step 1 (migration 029) — connecting a pilot user's own Outlook mailbox through Microsoft sign-in.
 *
 *  - Settings (Netlify environment, never in the code): MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, APP_URL.
 *  - Delegated permissions only: RFS CRM reaches only the mailbox of the person who signed in.
 *  - Sign-in uses a one-time "state" and PKCE, kept in a short httpOnly cookie, so a stolen link cannot connect a mailbox.
 *  - The Microsoft tokens are encrypted (AES-256-GCM) before they are saved, and never sent to the browser.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { SignJWT, jwtVerify } from 'jose';
import { Actor } from './auth';
import { ApiError, audit, forbidden, notFound, one, pool, q } from './db';

export const SCOPES = 'openid profile email offline_access User.Read Mail.ReadWrite Mail.Send';
export const STATE_COOKIE = 'ol_state';
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Tests replace the network with a fake Microsoft. */
let net: typeof fetch = (...a) => fetch(...a);
export const setNetwork = (f: typeof fetch) => { net = f; };

export function config() {
  const tenant = process.env.MS_TENANT_ID, client = process.env.MS_CLIENT_ID, secret = process.env.MS_CLIENT_SECRET;
  const app = (process.env.APP_URL || 'https://rfsops.netlify.app').replace(/\/$/, '');
  return { ready: !!(tenant && client && secret), tenant, client, secret, redirect: `${app}/api/outlook/callback`, app };
}
function mustConfig() {
  const c = config();
  if (!c.ready) throw new ApiError(503, 'NOT_SET_UP', 'The Outlook connection is not set up yet (Microsoft details missing in the hosting settings)');
  return { tenant: c.tenant as string, client: c.client as string, secret: c.secret as string, redirect: c.redirect, app: c.app };
}

// ---------------------------------------------------------------- encryption of the saved tokens
function key() {
  const s = process.env.OUTLOOK_TOKEN_KEY || process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (32+ characters)');
  return createHash('sha256').update(`rfs-ops/outlook/${s}`).digest();
}
export function seal(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
export function unseal(box: string) {
  const [iv, tag, enc] = box.split('.').map((x) => Buffer.from(x, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
const stateKey = () => createHash('sha256').update(`rfs-ops/outlook-state/${process.env.SESSION_SECRET}`).digest();

// ---------------------------------------------------------------- who may connect
async function isPilot(userId: string) {
  return !!(await one('select outlook_pilot from users where id = $1 and is_active and deleted_at is null', [userId]))?.outlook_pilot;
}

/** The Super Admin switches the pilot on or off for one person. Switching off also disconnects their mailbox. */
export async function setPilot(actor: Actor, userId: string, on: boolean) {
  if (!actor.isSuperAdmin && !actor.has('users.manage')) throw forbidden('Only the Super Admin chooses the Outlook pilot users');
  if (!isUuid(userId)) throw notFound('User');
  const u = await one('select full_name, outlook_pilot from users where id = $1 and deleted_at is null', [userId]);
  if (!u) throw notFound('User');
  if (u.outlook_pilot === on) return { ok: true };
  await q('update users set outlook_pilot = $2 where id = $1', [userId, on]);
  if (!on) await q('delete from outlook_connections where user_id = $1', [userId]);
  await audit(pool(), actor, { entity_type: 'user', entity_id: userId, action: on ? 'Outlook pilot switched on' : 'Outlook pilot switched off', new_value: u.full_name, sensitivity: 'admin' });
  return { ok: true };
}

export async function status(actor: Actor) {
  const c = await one('select ms_email, ms_name, connected_at, last_sync_at, last_error from outlook_connections where user_id = $1', [actor.id]);
  // 25 Nov: the count on the Outlook button at the top — emails waiting to be filed (new enquiries among them)
  const w = c ? await one(`select count(*)::int waiting, count(*) filter (where ai_kind = 'new_enquiry')::int new_enquiries
      from outlook_inbox where user_id = $1 and status = 'unmatched' and ai_kind is distinct from 'other'`, [actor.id]) : null;
  return { configured: config().ready, pilot: await isPilot(actor.id), connected: !!c, waiting: w?.waiting ?? 0, new_enquiries: w?.new_enquiries ?? 0, ...(c ?? {}) };
}

// ---------------------------------------------------------------- sign-in with Microsoft
/** Step 1 of the sign-in: the Microsoft page to send the person to, and the one-time cookie that proves it was them. */
export async function startConnect(actor: Actor) {
  const c = mustConfig();
  if (!(await isPilot(actor.id))) throw forbidden('Outlook is only for the pilot users for now. Ask the Super Admin.');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const nonce = randomBytes(16).toString('base64url');
  const cookie = await new SignJWT({ n: nonce, v: verifier }).setProtectedHeader({ alg: 'HS256' }).setSubject(actor.id)
    .setIssuedAt().setExpirationTime('10m').sign(stateKey());
  const url = new URL(`https://login.microsoftonline.com/${c.tenant}/oauth2/v2.0/authorize`);
  for (const [k, v] of Object.entries({ client_id: c.client, response_type: 'code', redirect_uri: c.redirect, response_mode: 'query', scope: SCOPES,
    state: nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account', login_hint: actor.email ?? '' })) url.searchParams.set(k, v);
  return { url: url.toString(), cookie };
}

async function tokenCall(params: Record<string, string>) {
  const c = mustConfig();
  const res = await net(`https://login.microsoftonline.com/${c.tenant}/oauth2/v2.0/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.client, client_secret: c.secret, redirect_uri: c.redirect, scope: SCOPES, ...params }).toString(),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new ApiError(502, 'MS_SIGN_IN', `Microsoft refused the sign-in${j.error_description ? `: ${String(j.error_description).split('\n')[0].slice(0, 200)}` : ''}`);
  return j as { access_token: string; refresh_token?: string; expires_in: number; scope?: string };
}

/** Step 2 of the sign-in: Microsoft sends the person back with a code; it is checked against the cookie and swapped for tokens. */
export async function finishConnect(actor: Actor, p: { code?: string | null; state?: string | null; error?: string | null; error_description?: string | null }, cookie: string | undefined) {
  if (p.error) throw new ApiError(400, 'MS_SIGN_IN', p.error === 'access_denied' ? 'The Microsoft sign-in was cancelled' : `Microsoft: ${String(p.error_description ?? p.error).split('\n')[0].slice(0, 200)}`);
  if (!cookie || !p.code || !p.state) throw new ApiError(400, 'MS_SIGN_IN', 'The sign-in link has expired. Please press Connect again.');
  let s: any;
  try { s = (await jwtVerify(cookie, stateKey())).payload; } catch { throw new ApiError(400, 'MS_SIGN_IN', 'The sign-in link has expired. Please press Connect again.'); }
  if (s.sub !== actor.id || s.n !== p.state) throw new ApiError(400, 'MS_SIGN_IN', 'This sign-in was started by someone else. Please press Connect again.');
  if (!(await isPilot(actor.id))) throw forbidden('Outlook is only for the pilot users for now');
  const t = await tokenCall({ grant_type: 'authorization_code', code: p.code, code_verifier: s.v });
  if (!t.refresh_token) throw new ApiError(502, 'MS_SIGN_IN', 'Microsoft did not allow staying connected (offline access). Ask IT to check the permissions.');
  const me = await net('https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', { headers: { Authorization: `Bearer ${t.access_token}` } });
  const m: any = await me.json().catch(() => ({}));
  if (!me.ok || !m.id) throw new ApiError(502, 'MS_GRAPH', 'Could not read the Microsoft account');
  const email = String(m.mail || m.userPrincipalName || '').toLowerCase();
  await q(`insert into outlook_connections (user_id, ms_user_id, ms_email, ms_name, refresh_token_enc, access_token_enc, access_expires_at, scope, connected_at, last_error, updated_at)
      values ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7), $8, now(), null, now())
    on conflict (user_id) do update set ms_user_id = excluded.ms_user_id, ms_email = excluded.ms_email, ms_name = excluded.ms_name,
      refresh_token_enc = excluded.refresh_token_enc, access_token_enc = excluded.access_token_enc, access_expires_at = excluded.access_expires_at,
      scope = excluded.scope, connected_at = now(), delta_link = null, last_error = null, updated_at = now()`,
    [actor.id, m.id, email, m.displayName ?? null, seal(t.refresh_token), seal(t.access_token), Math.max(60, Number(t.expires_in) - 120), t.scope ?? SCOPES]);
  await audit(pool(), actor, { entity_type: 'user', entity_id: actor.id, action: 'Outlook connected', new_value: email, sensitivity: 'admin' });
  return { ok: true, email };
}

export async function disconnect(actor: Actor, userId?: string) {
  const id = userId || actor.id;
  if (id !== actor.id && !actor.isSuperAdmin && !actor.has('users.manage')) throw forbidden();
  const c = await one('delete from outlook_connections where user_id = $1 returning ms_email', [id]);
  if (c) await audit(pool(), actor, { entity_type: 'user', entity_id: id, action: 'Outlook disconnected', old_value: c.ms_email, sensitivity: 'admin' });
  return { ok: true };
}

// ---------------------------------------------------------------- calling Microsoft for a connected person (used by the next steps)
/** A valid access token for this person, refreshed when it is about to run out. */
export async function accessToken(userId: string) {
  const c = await one('select * from outlook_connections where user_id = $1', [userId]);
  if (!c) throw new ApiError(409, 'NOT_CONNECTED', 'Outlook is not connected');
  if (c.access_token_enc && c.access_expires_at && new Date(c.access_expires_at).getTime() > Date.now() + 60_000) return unseal(c.access_token_enc);
  try {
    const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: unseal(c.refresh_token_enc) });
    await q(`update outlook_connections set access_token_enc = $2, access_expires_at = now() + make_interval(secs => $3),
        refresh_token_enc = coalesce($4, refresh_token_enc), last_error = null, updated_at = now() where user_id = $1`,
      [userId, seal(t.access_token), Math.max(60, Number(t.expires_in) - 120), t.refresh_token ? seal(t.refresh_token) : null]);
    return t.access_token;
  } catch (e: any) {
    await q('update outlook_connections set last_error = $2, updated_at = now() where user_id = $1', [userId, 'Microsoft asked to sign in again — press Connect']);
    throw new ApiError(409, 'RECONNECT', 'Please connect Outlook again (Microsoft asked to sign in again)');
  }
}

/** One Microsoft Graph call for this person. */
export async function graph(userId: string, path: string, init: RequestInit = {}) {
  const token = await accessToken(userId);
  let res: Response;
  try {
    res = await net(path.startsWith('https://') ? path : `https://graph.microsoft.com/v1.0${path}`, {
      ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch { throw new ApiError(502, 'MS_UNREACHABLE', 'Could not reach Microsoft just now. Try again in a minute.'); }
  if (res.status === 202 || res.status === 204) return null;
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(502, 'MS_GRAPH', `Outlook: ${j?.error?.message ?? res.statusText}`.slice(0, 300));
  return j;
}

/** The raw answer (not JSON) — used for the email file itself (.eml) that the Outlook program opens. */
export async function graphRaw(userId: string, path: string) {
  const token = await accessToken(userId);
  let res: Response;
  try { res = await net(`https://graph.microsoft.com/v1.0${path}`, { headers: { Authorization: `Bearer ${token}` } }); }
  catch { throw new ApiError(502, 'MS_UNREACHABLE', 'Could not reach Microsoft just now. Try again in a minute.'); }
  if (!res.ok) throw new ApiError(502, 'MS_GRAPH', `Outlook: ${res.statusText}`.slice(0, 300));
  return Buffer.from(await res.arrayBuffer());
}

// ---------------------------------------------------------------- Step 2: sending from the person's own Outlook
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Is this person's Outlook ready to send? (pilot user + connected) */
export async function canSend(userId: string) {
  if (!config().ready || !(await isPilot(userId))) return false;
  return !!(await one('select 1 from outlook_connections where user_id = $1', [userId]));
}

/**
 * Send one email from this person's own mailbox. It lands in their Sent Items like any email they write.
 * Plain text only; the addresses are checked here again.
 */
export async function sendMail(userId: string, m: { to: string[]; cc?: string[]; subject: string; body: string; html?: string;
  attachments?: { name: string; contentType: string; contentBytes: string }[]; replyTo?: string | null;
  /** 8 Dec (point 6): the earlier emails of this conversation, newest first — the reply continues the first one found in this mailbox.
   *  9 Dec: or the whole thread (earlier ids, the References chain, its original subject, its last email) — when none of its emails
   *  is in this mailbox, the reply is built by hand so it still continues the thread for the customer / agent. */
  thread?: string[] | { earlier: string[]; references: string[]; subject: string; last?: { from: string | null; at: string | null; subject: string | null; text: string | null } | null } | null }) {
  if (!(await isPilot(userId))) throw forbidden('Outlook is only for the pilot users for now');
  const clean = (l?: string[]) => [...new Set((l ?? []).map((x) => String(x).trim().toLowerCase()).filter((x) => EMAIL_RE.test(x)))].slice(0, 20);
  const to = clean(m.to), cc = clean(m.cc).filter((x) => !to.includes(x));
  if (!to.length) throw new ApiError(400, 'VALIDATION', 'Choose or type at least one email address');
  const subject = String(m.subject ?? '').trim().slice(0, 300);
  if (!subject) throw new ApiError(400, 'VALIDATION', 'The email needs a subject');
  const addr = (a: string) => ({ emailAddress: { address: a } });
  // 26 Nov: the sender's signature picture goes under every email, once (as a picture inside the email, not a file)
  const sig = await one('select mime, data, width, height from user_signatures where user_id = $1', [userId]);
  let html = m.html;
  const files: any[] = (m.attachments ?? []).map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.name, contentType: a.contentType, contentBytes: a.contentBytes }));
  if (sig && !(html ?? '').includes('cid:rfs-signature')) {
    if (!html) { const { toHtml } = await import('./emails'); html = toHtml(String(m.body ?? '')); }
    const w = Math.min(sig.width, 600), h = Math.round(sig.height * (w / sig.width));
    html += `<p style="margin:16px 0 0"><img src="cid:rfs-signature" width="${w}" height="${h}" alt="Signature" style="display:block;border:0"></p>`;
    files.push({ '@odata.type': '#microsoft.graph.fileAttachment', name: `signature.${sig.mime === 'image/png' ? 'png' : 'jpg'}`, contentType: sig.mime,
      contentBytes: Buffer.from(sig.data).toString('base64'), isInline: true, contentId: 'rfs-signature' });
  }
  // 27 Nov / 8 Dec: a reply in the same Outlook conversation when one of its earlier emails is in this mailbox; else a new email
  const t = Array.isArray(m.thread) ? { earlier: m.thread, references: [...m.thread].reverse(), subject: null as string | null, last: null } : m.thread ?? null;
  const earlier = [...new Set((t?.earlier ?? (m.replyTo ? [m.replyTo] : [])).filter(Boolean))].slice(0, 10);
  const body = html ?? (await import('./emails')).toHtml(String(m.body ?? ''));
  const thread = earlier.length ? await replyInThread(userId, earlier, { to: to.map(addr), cc: cc.map(addr), html: body, files }) : null;
  const from = (await one('select ms_email from outlook_connections where user_id = $1', [userId]))?.ms_email as string | null;
  if (thread) return { to, cc, subject: thread.subject ?? subject, from, threaded: true, message_id: thread.message_id, conversation_id: thread.conversation_id, in_reply_to: thread.in_reply_to };
  // 9 Dec: the thread has emails, but none is in this person's mailbox (another colleague received / sent them) — the reply is
  // built by hand: "RE: <original subject>", In-Reply-To the latest email, References the whole chain, the last email quoted below
  if (earlier.length && t?.subject) {
    const built = await replyByHand(userId, { from, to, cc, subject: `RE: ${t.subject}`, html: body, files, inReplyTo: earlier[0],
      references: [...new Set([...(t.references ?? []), earlier[0]])].slice(-10), last: t.last ?? null }).catch(() => null);
    if (built) return { to, cc, subject: `RE: ${t.subject}`, from, threaded: true, message_id: built.message_id, conversation_id: built.conversation_id, in_reply_to: earlier[0] };
  }
  // 8 Dec: made as a draft, then sent — so the CRM knows this email's own id and the next email can continue its conversation
  const draft = await graph(userId, '/me/messages', { method: 'POST', body: JSON.stringify({
    subject, body: html ? { contentType: 'HTML', content: html.slice(0, 300_000) } : { contentType: 'Text', content: String(m.body ?? '').slice(0, 100_000) },
    toRecipients: to.map(addr), ccRecipients: cc.map(addr),
    // 23 Nov: files sent with it (the quotation PDF) — Outlook takes up to 3 MB this way
    ...(files.length ? { attachments: files } : {}) }) });
  if (!draft?.id) throw new ApiError(502, 'MS_GRAPH', 'Outlook did not accept the email. Try again in a minute.');
  await graph(userId, `/me/messages/${encodeURIComponent(draft.id)}/send`, { method: 'POST', body: '{}' });
  return { to, cc, subject, from, message_id: (draft.internetMessageId as string | undefined) ?? null, conversation_id: (draft.conversationId as string | undefined) ?? null, in_reply_to: null };
}

/**
 * 9 Dec: a reply made by hand, for when the earlier email is not in this mailbox. The whole email is written out (MIME) with the
 * headers that keep a thread together in every email program — In-Reply-To and References — and the thread's own subject.
 * Made as a draft from that MIME (Outlook keeps the headers and tells us the new email's ids), then sent.
 */
async function replyByHand(userId: string, m: { from: string | null; to: string[]; cc: string[]; subject: string; html: string; files: any[]; inReplyTo: string;
  references: string[]; last: { from: string | null; at: string | null; subject: string | null; text: string | null } | null }) {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const quoted = m.last?.text ? `<br><hr style="border:none;border-top:1px solid #ccc"><p style="margin:0;font-size:12px;color:#555"><b>From:</b> ${esc(m.last.from ?? '')}<br>`
    + `${m.last.at ? `<b>Sent:</b> ${esc(m.last.at)}<br>` : ''}<b>Subject:</b> ${esc(m.last.subject ?? '')}</p><div style="font-size:12px;color:#555;white-space:pre-wrap">${esc(m.last.text)}</div>` : '';
  const mime = mimeOf({ ...m, html: `${m.html}${quoted}` });
  const draft = await graph(userId, '/me/messages', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: Buffer.from(mime).toString('base64') });
  if (!draft?.id) return null;
  await graph(userId, `/me/messages/${encodeURIComponent(draft.id)}/send`, { method: 'POST', body: '{}' });
  return { message_id: (draft.internetMessageId as string | undefined) ?? null, conversation_id: (draft.conversationId as string | undefined) ?? null };
}

/** One email written out as MIME: the HTML (with the signature picture inside it), the files attached, and the thread headers. */
export function mimeOf(m: { from: string | null; to: string[]; cc: string[]; subject: string; html: string; files: any[]; inReplyTo?: string; references?: string[] }) {
  const enc = (t: string) => (/^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t).toString('base64')}?=`);
  const wrap = (b64: string) => b64.replace(/.{76}/g, '$&\r\n');
  const id = Math.random().toString(36).slice(2), mix = `rfs_mix_${id}`, rel = `rfs_rel_${id}`;
  const inline = m.files.filter((f) => f.isInline), attached = m.files.filter((f) => !f.isInline);
  const name = (f: any) => enc(String(f.name ?? 'file').replace(/["\r\n]/g, ''));
  const head = [...(m.from ? [`From: ${m.from}`] : []), `To: ${m.to.join(', ')}`, ...(m.cc.length ? [`Cc: ${m.cc.join(', ')}`] : []),
    `Subject: ${enc(m.subject.replace(/[\r\n]+/g, ' '))}`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0',
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`] : []), ...(m.references?.length ? [`References: ${m.references.join(' ')}`] : []),
    `Content-Type: multipart/mixed; boundary="${mix}"`];
  const lines = [...head, '', `--${mix}`, `Content-Type: multipart/related; boundary="${rel}"`, '',
    `--${rel}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap(Buffer.from(`<html><body>${m.html}</body></html>`).toString('base64')),
    ...inline.flatMap((f) => [`--${rel}`, `Content-Type: ${f.contentType}; name="${name(f)}"`, 'Content-Transfer-Encoding: base64', `Content-ID: <${f.contentId}>`,
      `Content-Disposition: inline; filename="${name(f)}"`, '', wrap(f.contentBytes)]),
    `--${rel}--`,
    ...attached.flatMap((f) => [`--${mix}`, `Content-Type: ${f.contentType}; name="${name(f)}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${name(f)}"`, '', wrap(f.contentBytes)]),
    `--${mix}--`, ''];
  return lines.join('\r\n');
}

/**
 * 27 Nov: reply to an earlier email so the customer / vendor sees one thread: find it in this mailbox by its internet message id,
 * make the reply draft (Outlook adds "RE:" and the earlier mails below), put our text on top, add the files, send.
 * null when the earlier email is not in this person's mailbox (then a new email is sent).
 */
async function replyInThread(userId: string, earlier: string[], m: { to: any[]; cc: any[]; html: string; files: any[] }) {
  let id: string | undefined, internetId = '';
  for (const e of earlier) {                       // newest first: the latest email of the conversation that is in this mailbox
    const found = await graph(userId, `/me/messages?$filter=${encodeURIComponent(`internetMessageId eq '${e.replace(/'/g, "''")}'`)}&$select=id&$top=1`).catch(() => null);
    id = found?.value?.[0]?.id; internetId = e;
    if (id) break;
  }
  if (!id) return null;
  const draft = await graph(userId, `/me/messages/${encodeURIComponent(id)}/createReply`, { method: 'POST', body: '{}' });
  if (!draft?.id) return null;
  const did = encodeURIComponent(draft.id);
  await graph(userId, `/me/messages/${did}`, { method: 'PATCH', body: JSON.stringify({ toRecipients: m.to, ccRecipients: m.cc,
    body: { contentType: 'HTML', content: `${m.html.slice(0, 300_000)}<br>${String(draft.body?.content ?? '')}` } }) });
  for (const f of m.files) await graph(userId, `/me/messages/${did}/attachments`, { method: 'POST', body: JSON.stringify(f) });
  await graph(userId, `/me/messages/${did}/send`, { method: 'POST', body: '{}' });
  return { subject: draft.subject as string | undefined, message_id: (draft.internetMessageId as string | undefined) ?? null,
    conversation_id: (draft.conversationId as string | undefined) ?? null, in_reply_to: internetId };
}

// ------------------------------------------------------------ 26 Nov: the user's own signature picture
const SIG_MAX = 400_000;
/** The signature picture as a data URL for the preview (or null). */
export async function mySignature(actor: Actor) {
  const r = await one('select mime, data, width, height, updated_at from user_signatures where user_id = $1', [actor.id]);
  return { signature: r ? { url: `data:${r.mime};base64,${Buffer.from(r.data).toString('base64')}`, width: r.width, height: r.height, updated_at: r.updated_at } : null };
}
/** { data_url: 'data:image/png;base64,…', width, height } — PNG or JPEG, up to 400 KB; { remove: true } takes it off. */
export async function saveSignature(actor: Actor, b: any) {
  if (b?.remove) { await q('delete from user_signatures where user_id = $1', [actor.id]); return mySignature(actor); }
  const m = String(b?.data_url ?? '').match(/^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new ApiError(400, 'VALIDATION', 'Choose a JPG or PNG picture');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > SIG_MAX) throw new ApiError(400, 'VALIDATION', 'The picture is too big — up to 400 KB');
  // the file must really be a PNG / JPEG (its first bytes), whatever its name says
  const png = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if (!png && !jpg) throw new ApiError(400, 'VALIDATION', 'This is not a JPG or PNG picture');
  const w = Math.round(Number(b.width)), h = Math.round(Number(b.height));
  if (!(w >= 1 && w <= 2000 && h >= 1 && h <= 2000)) throw new ApiError(400, 'VALIDATION', 'The picture size could not be read');
  await q(`insert into user_signatures (user_id, mime, data, width, height) values ($1, $2, $3, $4, $5)
    on conflict (user_id) do update set mime = excluded.mime, data = excluded.data, width = excluded.width, height = excluded.height, updated_at = now()`,
    [actor.id, png ? 'image/png' : 'image/jpeg', bytes, w, h]);
  return mySignature(actor);
}
