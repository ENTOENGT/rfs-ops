/**
 * Point 18 (1 Dec): documents that arrive by email are saved on the right shipment by themselves.
 *  - Only emails already filed on a shipment (so never linked to another one).
 *  - The type comes from the file name and who sent it: customer (invoice, packing list, MSDS, DG declaration…) or
 *    vendor (MBL, HBL, vendor invoice, arrival notice, DO…). Unknown files stay "Correspondence".
 *  - The same file again (same content) is not saved twice. A changed file with the same type and name is a new version:
 *    the old one is kept (replaced_at), never overwritten.
 * The BL / pre-alert readers get the first go (30 minutes); what they saved is recognised by its content.
 */
import { createHash, randomUUID } from 'crypto';
import { Db, one, pool, q } from './db';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const MIME_EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx' };

/** The type from the file name, for the side that sent it. */
export function classifyDoc(name: string, side: 'customer' | 'vendor'): string {
  const n = name.toLowerCase().replace(/[_\-.]+/g, ' ');
  const rules: [RegExp, string, string][] = [   // pattern, customer type, vendor type
    [/\b(msds|sds|safety data)\b/, 'msds', 'msds'],
    [/\b(dg|dgd|dangerous goods|imo) ?(dec|declaration|form)?\b/, 'dg_declaration', 'dg_declaration'],
    [/\bpacking ?list|\bpl\b/, 'packing_list', 'packing_list'],
    [/\b(commercial )?invoice|\binv\b|\bdebit ?note\b/, 'commercial_invoice', 'vendor_invoice'],
    [/\bhbl\b|house ?b ?l|house bill/, 'other', 'hbl'],
    [/\bmbl\b|master ?b ?l|\bb ?l\b|bill of lading|lading|seaway ?bill|waybill/, 'other', 'bill_of_lading'],
    [/\bawb\b|air ?way ?bill|\bmawb\b|\bhawb\b/, 'other', 'air_waybill'],
    [/arrival ?notice|\ban\b/, 'other', 'arrival_notice'],
    [/delivery ?order|\bdo\b/, 'other', 'delivery_order'],
    [/certificate of origin|\bcoo\b/, 'certificate_of_origin', 'certificate_of_origin'],
    [/pre ?alert/, 'other', 'prealert'],
  ];
  for (const [re, c, v] of rules) if (re.test(n)) { const t = side === 'customer' ? c : v; if (t !== 'other') return t; }
  return 'correspondence';
}
const baseName = (n: string) => n.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/\b(v|rev|revised|version|final|draft|copy)\s*\d*\b/g, '').replace(/[\s_\-().]+/g, '');

/** Save one file on a shipment: skipped when the same content is there, a new version when the same type + name changed. */
export async function saveDoc(db: Db, x: { fileId: string; name: string; mime: string; buf: Buffer; emailId?: string | null; by: string; side: 'customer' | 'vendor'; docType?: string; description?: string }) {
  const hash = createHash('sha256').update(x.buf).digest('hex');
  const dup = await one(`select id, doc_type, version from jf_documents where job_file_id = $1 and content_hash = $2 and deleted_at is null limit 1`, [x.fileId, hash], db);
  if (dup) return { id: dup.id as string, duplicate: true, version: dup.version as number, doc_type: dup.doc_type as string };
  const type = x.docType ?? classifyDoc(x.name, x.side);
  const name = x.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150);
  const prev = type === 'correspondence' ? null : (await q(`select id, file_name, version from jf_documents where job_file_id = $1 and doc_type = $2 and deleted_at is null and replaced_at is null`, [x.fileId, type], db))
    .find((d: any) => baseName(d.file_name) === baseName(name)) ?? null;
  const ext = MIME_EXT[x.mime] ?? 'pdf';
  const key = `jobfiles/${x.fileId}/${randomUUID()}.${ext}`;
  const { fileStore } = await import('./storage');
  await fileStore().write(key, x.buf, x.mime);
  if (prev) await db.query('update jf_documents set replaced_at = now() where id = $1', [prev.id]);
  const d = await one(`insert into jf_documents (job_file_id, doc_type, file_name, storage_path, mime_type, size_bytes, version, replaces_id, description, uploaded_by, email_id, content_hash, side)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id, version`,
    [x.fileId, type, name, key, x.mime, x.buf.length, prev ? prev.version + 1 : 1, prev?.id ?? null, x.description ?? null, x.by, x.emailId ?? null, hash, x.side], db);
  return { id: d.id as string, duplicate: false, version: d.version as number, doc_type: type };
}

/** The files of an email filed on a shipment, from the mailbox it came to (PDF, pictures, Excel, Word; up to 8 MB each). */
export async function mailFiles(e: { message_id: string | null; created_by: string | null }) {
  return (await mailFilesWhy(e)).files;
}
/** 7 Dec (point 8): the files, and the ones that could not be taken with the reason — so nobody is left without a file silently. */
export async function mailFilesWhy(e: { message_id: string | null; created_by: string | null }) {
  const files: { name: string; mime: string; buf: Buffer }[] = [], skipped: { name: string; why: string }[] = [];
  if (!e.message_id) return { files, skipped: [{ name: 'attachments', why: 'the email has no message id' }] };
  const box = await one('select user_id, ms_message_id from outlook_inbox where internet_message_id = $1 and ($2::uuid is null or user_id = $2) limit 1', [e.message_id, e.created_by])
    ?? await one('select user_id, ms_message_id from outlook_inbox where internet_message_id = $1 limit 1', [e.message_id]);
  if (!box) return { files, skipped: [{ name: 'attachments', why: 'the email is not in a connected Outlook inbox' }] };
  const { graph } = await import('./outlook');
  const base = `/me/messages/${encodeURIComponent(box.ms_message_id)}/attachments`;
  let all: any[];
  try { all = ((await graph(box.user_id, `${base}?$select=id,name,contentType,size,isInline`))?.value ?? []).filter((a: any) => !a.isInline); }
  catch (err: any) { return { files, skipped: [{ name: 'attachments', why: `Outlook did not give them (${String(err?.message ?? err).slice(0, 80)})` }] }; }
  for (const a of all) {
    const name = String(a.name ?? 'attachment');
    if (Number(a.size) > 8 * 1024 * 1024) { skipped.push({ name, why: 'bigger than 8 MB' }); continue; }
    if (!MIME_EXT[String(a.contentType ?? '').toLowerCase()]) { skipped.push({ name, why: `this type of file (${a.contentType || 'unknown'}) is not kept` }); continue; }
    if (files.length >= 10) { skipped.push({ name, why: 'more than 10 files in one email' }); continue; }
    const full: any = await graph(box.user_id, `${base}/${encodeURIComponent(a.id)}`).catch(() => null);
    const buf = Buffer.from(String(full?.contentBytes ?? ''), 'base64');
    if (buf.length) files.push({ name, mime: String(a.contentType).toLowerCase(), buf }); else skipped.push({ name, why: 'could not be downloaded from Outlook' });
  }
  return { files, skipped };
}

/** Emails on a shipment with files not saved yet (from 30 minutes to 5 days old). */
export async function docMails(n: number) {
  return q(`select e.id from email_messages e join job_files f on f.id = e.job_file_id
     where e.direction = 'in' and coalesce(e.attachment_count, 0) > 0 and e.message_id is not null and e.source = 'mailbox' and f.deleted_at is null
       and e.created_at between now() - interval '5 days' and now() - interval '30 minutes'
       and not exists (select 1 from shipment_reminders r where r.job_file_id = f.id and r.kind = 'docs_' || e.id)
     order by e.created_at desc limit $1`, [n]);
}

export async function saveMailDocs(emailId: string) {
  if (!isUuid(emailId)) return { saved: 0 };
  const e = await one('select e.*, f.coordinator_id from email_messages e join job_files f on f.id = e.job_file_id where e.id = $1', [emailId]);
  if (!e) return { saved: 0 };
  await q(`insert into shipment_reminders (job_file_id, kind) values ($1, $2) on conflict do nothing`, [e.job_file_id, `docs_${e.id}`]);   // once
  const vendor = !!e.vendor_request_id || !!(await one('select 1 from vendors where lower(email) = lower($1)', [e.from_addr ?? '']));
  const db = pool();
  const saved: string[] = [], versions: string[] = [];
  const got = await mailFilesWhy(e);
  // what could not be taken is noted on the email, so the email composer warns about it
  await q(`update email_messages set attachment_notes = $2 where id = $1`, [e.id, got.skipped.length ? JSON.stringify(got.skipped) : null]);
  for (const a of got.files) {
    const r = await saveDoc(db, { fileId: e.job_file_id, name: a.name, mime: a.mime, buf: a.buf, emailId: e.id, by: e.created_by ?? e.coordinator_id, side: vendor ? 'vendor' : 'customer',
      description: `From the email of ${e.from_name || e.from_addr} (saved by itself)` });
    if (!r.duplicate) (r.version > 1 ? versions : saved).push(`${a.name}${r.version > 1 ? ` (v${r.version})` : ''}`);
  }
  if (saved.length || versions.length) {
    const { jfEvent } = await import('./commercial');
    await jfEvent(db, null, e.job_file_id, { kind: 'document', title: `Document${saved.length + versions.length > 1 ? 's' : ''} saved from ${vendor ? 'the vendor' : 'the customer'}'s email`, new_value: [...saved, ...versions].join(', ') });
    await (await import('./notify')).notifyGroup(db, null, e.job_file_id, 'document_saved', `${[...saved, ...versions].join(', ')} — from ${e.from_name || e.from_addr}`.slice(0, 160)).catch(() => {});
  }
  return { saved: saved.length, versions: versions.length, skipped: got.skipped };
}

/**
 * 7 Dec (point 8): the customer's files are saved the moment someone writes an email on the enquiry — not 30 minutes later by the
 * background job — so they are there to attach. Only emails not done yet; a few at a time.
 */
export async function fetchCustomerFiles(fileId: string) {
  const mails = await q(`select e.id from email_messages e where e.job_file_id = $1 and e.direction = 'in' and coalesce(e.attachment_count, 0) > 0
      and e.message_id is not null and e.vendor_request_id is null and e.created_at > now() - interval '60 days'
      and not exists (select 1 from shipment_reminders r where r.job_file_id = e.job_file_id and r.kind = 'docs_' || e.id)
    order by e.created_at desc limit 3`, [fileId]);
  for (const m of mails) await saveMailDocs(m.id).catch(() => {});
}
