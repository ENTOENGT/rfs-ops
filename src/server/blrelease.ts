/**
 * Point 15 (1 Dec): how the BL is released — Original BL, Telex release, Sea waybill (or another way). Never assumed:
 *  - the "Final BL confirmation" email to the customer asks for it (bl_release_asked_at);
 *  - their answer is recorded by hand on the BL tab, or read by the AI from their reply;
 *  - the instruction goes to the agent with the "BL release instruction" email (bl_release_sent_at);
 *  - still not answered after 2 days: everyone handling the shipment is reminded (reminders.ts).
 */
import { Actor } from './auth';
import { ApiError, bad, Db, one, pool, q, tx } from './db';
import { aiConfig, askWithTool } from './ai';
import { BL_RELEASE } from '../lib/commercialRules';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const releaseName = (k: string | null | undefined) => BL_RELEASE.find(([x]) => x === k)?.[1] ?? k ?? '';

/** Record the customer's choice (a person, or the AI with the email it came from). */
export async function recordRelease(db: Db, actor: Actor | null, fileId: string, b: { method?: unknown; note?: unknown; source?: string }) {
  const method = String(b.method ?? '');
  if (!BL_RELEASE.some(([k]) => k === method)) throw bad('Choose how the BL is released');
  const note = String(b.note ?? '').trim().slice(0, 500) || null;
  if (method === 'other' && !note) throw bad('Say how the BL is released');
  const f = await one('select bl_status, bl_release_method from job_files where id = $1 for update', [fileId], db);
  if (!f) throw new ApiError(404, 'NOT_FOUND', 'Shipment not found');
  if (f.bl_status !== 'customer_confirmed') throw new ApiError(409, 'BL_STATE', 'The release method is asked after the customer confirms the BL draft');
  await db.query(`update job_files set bl_release_method = $2, bl_release_note = $3, bl_release_by = $4, bl_release_at = now(), bl_release_sent_at = null, updated_at = now() where id = $1`,
    [fileId, method, note, actor?.id ?? null]);
  const { jfEvent } = await import('./commercial');
  await jfEvent(db, actor, fileId, { kind: 'edit', title: 'BL release method', field: 'BL release', old_value: releaseName(f.bl_release_method) || null,
    new_value: releaseName(method) + (note ? ` — ${note}` : ''), remarks: b.source ?? 'Confirmed by the customer' });
  const { notifyGroup } = await import('./notify');
  await notifyGroup(db, actor, fileId, 'bl_release', `${releaseName(method)}${b.source ? ` (${b.source})` : ''} — send the instruction to the agent`);
}

export async function blReleaseAction(actor: Actor, fileId: string, b: any) {
  const { loadFile, canEdit, getJobFile } = await import('./jobfiles');
  const f = await loadFile(actor, fileId);
  if (!canEdit(actor, f)) throw new ApiError(403, 'FORBIDDEN', 'You cannot change this shipment');
  await tx((c) => recordRelease(c, actor, fileId, { method: b.method, note: b.note, source: String(b.source ?? '').trim().slice(0, 200) || 'Confirmed by the customer (recorded by hand)' }));
  return getJobFile(actor, fileId);
}

// ---------------------------------------------------------------- the customer's reply, read by the AI
export async function releaseReplies(n: number) {
  return q(`select e.id, coalesce(e.created_by, f.coordinator_id) uid from email_messages e join job_files f on f.id = e.job_file_id
     where f.bl_status = 'customer_confirmed' and f.bl_release_method is null and f.bl_release_asked_at is not null and e.created_at > f.bl_release_asked_at
       and e.direction = 'in' and e.vendor_request_id is null and e.created_at > now() - interval '7 days'
       and not exists (select 1 from vendors v where lower(v.email) = lower(e.from_addr))
       and not exists (select 1 from shipment_reminders r where r.job_file_id = f.id and r.kind = 'release_' || e.id)
     order by e.created_at desc limit $1`, [n]);
}
const TOOL = { name: 'bl_release', description: 'How the customer wants the Bill of Lading released', input_schema: { type: 'object', properties: {
  method: { type: 'string', enum: ['original', 'telex', 'seaway', 'express', 'other', 'not_said'], description: 'original = original BLs; telex = telex / surrender release; seaway = sea waybill; express = express release; not_said when they do not say' },
  note: { type: 'string', description: 'Their words about it (short), e.g. "3 originals to our bank"' } }, required: ['method'] } };

export async function readRelease(actor: Actor, emailId: string) {
  if (!aiConfig().ready || !isUuid(emailId)) return { read: false };
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e?.job_file_id) return { read: false };
  await q(`insert into shipment_reminders (job_file_id, kind) values ($1, $2) on conflict do nothing`, [e.job_file_id, `release_${e.id}`]);
  const { emailText } = await import('./agent');
  const { ownWords } = await import('../lib/opsRules');
  const { input } = await askWithTool(`You read a customer's email to Reliance Freight Systems, a freight forwarder. We asked how they want the Bill of Lading released (Original BL, Telex release or Sea waybill). Answer only from what THEY wrote; our quoted email is not an answer.`,
    `Subject: ${e.subject ?? ''}\n\n${ownWords(await emailText(e)).slice(0, 6000)}`, TOOL as any, 300);
  const m = String(input?.method ?? '');
  if (!BL_RELEASE.some(([k]) => k === m)) return { read: true, method: null };
  await tx((c) => recordRelease(c, null, e.job_file_id, { method: m, note: input?.note, source: `read by the AI from ${e.from_name || e.from_addr}'s email` }));
  return { read: true, method: m };
}

/** The reminder: asked 2 days ago, no answer — once per day it is asked. */
export async function releaseLate(db: Db = pool()) {
  return q(`select id, to_char(bl_release_asked_at, 'YYYY-MM-DD') asked from job_files where bl_status = 'customer_confirmed' and bl_release_method is null
     and bl_release_asked_at < now() - interval '2 days' and deleted_at is null`, [], db);
}
