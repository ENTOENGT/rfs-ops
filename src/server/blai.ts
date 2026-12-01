/**
 * 27 Nov (migration 048, flow test point 25): the AI on the BL draft.
 *   check  — reads the latest draft (PDF / picture) against the shipment: shipper, consignee, notify, ports, vessel, containers,
 *            packages, weight, cargo. Each difference is listed for the person; nothing is changed.
 *   reply  — reads the customer's answer after the draft went to them: confirmed, or the corrections in their words. It waits as a
 *            suggestion; "Record" uses the normal BL steps in the person's name.
 */
import { Actor } from './auth';
import { bad, forbidden, notFound, one, pool, q, tx } from './db';
import { aiConfig, askWithTool } from './ai';
import { canEdit, loadFile } from './jobfiles';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const WITH_CUSTOMER = ['sent_to_customer', 'revised_sent'];

async function fileOk(actor: Actor, fileId: string) {
  if (!isUuid(fileId)) throw notFound('Job File');
  const f = await loadFile(actor, fileId);
  if (!canEdit(actor, f)) throw forbidden();
  return f;
}

/** What the BL panel shows: the AI check of the latest draft, and the customer's answer read by the AI. */
export async function blAiBox(actor: Actor, fileId: string) {
  const f = await fileOk(actor, fileId);
  const cur = await one('select id, version, ai_check, ai_checked_at, document_id from bl_drafts where job_file_id = $1 order by version desc limit 1', [fileId]);
  const replies = await q(`select s.id, s.status, s.summary, s.answers, e.from_name, e.from_addr, e.sent_at from ai_suggestions s join email_messages e on e.id = s.email_id
    where s.job_file_id = $1 and s.kind = 'bl_reply' and s.status = 'open' order by s.created_at desc limit 3`, [fileId]);
  return { configured: aiConfig().ready, bl_status: f.bl_status, draft: cur ?? null, replies };
}

const CHECK_TOOL = { name: 'bl_draft_check', description: 'Differences between the BL draft and the shipment record',
  input_schema: { type: 'object', properties: {
    is_bl_draft: { type: 'boolean', description: 'true when the document is a (draft) Bill of Lading or sea waybill; false for anything else (invoice, packing list, booking confirmation…)' },
    bl_no: { type: 'string', description: 'The B/L number on it, if shown.' },
    is_final: { type: 'boolean', description: 'true when it is the final / original / issued B/L (or sea waybill) — not marked draft, usually with an on-board date and place / date of issue; false for a draft' },
    differences: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, on_draft: { type: 'string' }, on_record: { type: 'string' } }, required: ['field'] },
      description: 'Each field where the draft and our record clearly differ (a typo in a name, another port, other container numbers, a different count or weight). Leave out what only differs in spelling of capitals or punctuation.' },
    not_on_draft: { type: 'array', items: { type: 'string' }, description: 'Important BL fields that are empty on the draft (shipper, consignee, notify party, ports, vessel, containers / seals, packages, weight, description).' },
    summary: { type: 'string', description: 'One short sentence.' },
  }, required: ['differences'] } };

/** The AI reads one draft (PDF / picture block) against the shipment: is it a BL draft, its number, and the differences. */
async function readDraft(f: any, block: any) {
  const conts = await q('select container_no, size_type, seal_no from job_file_containers where job_file_id = $1 and deleted_at is null order by container_no', [f.id]);
  const record = [['Shipper', f.shipper], ['Consignee', f.consignee], ['Notify party', f.notify_party], ['Port of loading', f.port_of_loading], ['Port of discharge', f.port_of_discharge],
    ['Vessel / voyage', [f.vessel_flight, f.voyage].filter(Boolean).join(' ')], ['Booking no.', f.booking_reference], ['Packages', f.packages], ['Gross weight (kg)', f.gross_weight_kg],
    ['Volume (CBM)', f.volume_cbm], ['Cargo', f.cargo_description], ['Containers', conts.map((k: any) => [k.container_no, k.size_type, k.seal_no && `seal ${k.seal_no}`].filter(Boolean).join(' ')).join('; ')]]
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
  const { input: x } = await askWithTool(`You check a document for Reliance Freight Systems, a freight forwarder in Dubai. First say whether it is a (draft) Bill of Lading / sea waybill.
If it is, compare it with our shipment record: list only real differences and empty important fields. Use only what the document shows; never guess.`,
    [block, { type: 'text', text: `OUR SHIPMENT RECORD\n${record || '(little is recorded)'}` }], CHECK_TOOL as any, 1200, 9500);
  const clean = (v: unknown, n = 200) => String(v ?? '').slice(0, n);
  return {
    is_bl: x?.is_bl_draft !== false, is_final: x?.is_final === true, bl_no: clean(x?.bl_no, 60) || null,
    differences: (Array.isArray(x?.differences) ? x.differences : []).slice(0, 15).map((d: any) => ({ field: clean(d.field, 60), on_draft: clean(d.on_draft), on_record: clean(d.on_record) })),
    not_on_draft: (Array.isArray(x?.not_on_draft) ? x.not_on_draft : []).slice(0, 10).map((v: any) => clean(v, 80)),
    summary: clean(x?.summary, 300),
  };
}
const blockOf = (buf: Buffer, type: string) => (type.includes('pdf') ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } }
  : { type: 'image', source: { type: 'base64', media_type: type.replace('jpg', 'jpeg'), data: buf.toString('base64') } });

/** "Check with AI": the latest draft against the shipment. */
export async function checkBlDraft(actor: Actor, fileId: string) {
  const f = await fileOk(actor, fileId);
  if (!aiConfig().ready) throw bad('The AI is not set up');
  const cur = await one(`select b.id, b.version, d.storage_path, d.mime_type, d.file_name from bl_drafts b join jf_documents d on d.id = b.document_id
    where b.job_file_id = $1 and d.deleted_at is null order by b.version desc limit 1`, [fileId]);
  if (!cur) throw bad('Save the BL draft first');
  const type = String(cur.mime_type).toLowerCase();
  if (!/pdf|image\/(png|jpe?g|gif|webp)/.test(type)) throw bad('The AI can read a PDF or a picture of the draft');
  const { fileStore } = await import('./storage');
  const r = await readDraft(f, blockOf(await fileStore().read(cur.storage_path), type));
  const { is_bl, is_final, bl_no, ...result } = r;
  await q('update bl_drafts set ai_check = $2, ai_checked_at = now() where id = $1', [cur.id, JSON.stringify({ ...result, version: cur.version })]);
  return blAiBox(actor, fileId);
}

/**
 * 30 Nov: the agent emails the BL draft. For a shipment waiting for its draft (or a revised one), vendor emails with a PDF / picture are
 * opened once in the background: when the AI says it is a BL draft, it is saved as the next draft version (the normal "BL draft received"
 * step, in the coordinator's name) and checked against the shipment straight away.
 */
export async function blDraftMails(n: number) {
  return q(`select e.id, e.job_file_id, coalesce(e.created_by, f.coordinator_id) uid from email_messages e join job_files f on f.id = e.job_file_id
    where e.direction = 'in' and e.vendor_request_id is not null and coalesce(e.attachment_count, 0) > 0 and e.message_id is not null
      and f.enquiry_ref is not null and coalesce(f.mode, '') not in ('air', 'road')
      and (f.bl_status in ('awaiting', 'correction_sent', 'correction_required') or (f.bl_status = 'customer_confirmed' and f.final_bl_no is null))
      and e.created_at > now() - interval '5 days'
      and not exists (select 1 from jf_documents d where d.email_id = e.id and d.doc_type in ('bl_draft', 'bill_of_lading'))
      and not exists (select 1 from shipment_reminders r where r.job_file_id = f.id and r.kind = 'bl_mail_' || e.id)   -- opened once (its own mark: the booking reader counts tries too)
    order by e.created_at desc limit $1`, [n]);
}
export async function readBlDraftMail(actor: Actor, emailId: string) {
  if (!aiConfig().ready || !isUuid(emailId)) return { saved: false };
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e?.job_file_id || !e.message_id) return { saved: false };
  await q(`insert into shipment_reminders (job_file_id, kind) values ($1, $2) on conflict do nothing`, [e.job_file_id, `bl_mail_${e.id}`]);
  const f = await fileOk(actor, e.job_file_id);
  const box = await one('select user_id, ms_message_id from outlook_inbox where internet_message_id = $1 and ($2::uuid is null or user_id = $2) limit 1', [e.message_id, e.created_by]);
  if (!box) return { saved: false, why: 'not in a connected mailbox' };
  const { graph } = await import('./outlook');
  const list: any[] = ((await graph(box.user_id, `/me/messages/${encodeURIComponent(box.ms_message_id)}/attachments?$select=id,name,contentType,size,isInline`).catch(() => null))?.value ?? [])
    .filter((a: any) => !a.isInline && Number(a.size) <= 8 * 1024 * 1024 && /pdf|image\/(png|jpe?g)/i.test(String(a.contentType ?? '')));
  // the file most likely to be the draft first ("BL", "draft", "bill of lading" in its name)
  list.sort((a, z) => Number(/b\/?l|draft|lading|waybill/i.test(z.name)) - Number(/b\/?l|draft|lading|waybill/i.test(a.name)));
  for (const a of list.slice(0, 2)) {
    const full: any = await graph(box.user_id, `/me/messages/${encodeURIComponent(box.ms_message_id)}/attachments/${encodeURIComponent(a.id)}`).catch(() => null);
    const buf = Buffer.from(String(full?.contentBytes ?? ''), 'base64');
    if (!buf.length) continue;
    const type = String(a.contentType).toLowerCase();
    const r = await readDraft(f, blockOf(buf, type));
    if (!r.is_bl) continue;
    const final = f.bl_status === 'customer_confirmed';           // after the customer's OK, the next BL from the agent is the final one
    if (final && !r.is_final) continue;
    const { fileStore } = await import('./storage');
    const { randomUUID } = await import('crypto');
    const key = `jobfiles/${f.id}/${randomUUID()}.${type.includes('pdf') ? 'pdf' : type.includes('png') ? 'png' : 'jpg'}`;
    await fileStore().write(key, buf, type);
    const doc = await one(`insert into jf_documents (job_file_id, doc_type, file_name, storage_path, mime_type, size_bytes, version, description, uploaded_by, email_id, content_hash, side)
      values ($1, $9, $2, $3, $4, $5, 1, $6, $7, $8, $10, 'vendor') returning id`,
      [f.id, String(a.name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150), key, type, buf.length,
        `${final ? 'Final BL' : 'BL draft'} from the email of ${e.from_name || e.from_addr} (read by AI)`, actor.id, e.id, final ? 'bill_of_lading' : 'bl_draft',
        (await import('crypto')).createHash('sha256').update(buf).digest('hex')]);   // point 18: the same file is not saved again
    const { blAction } = await import('./routing');
    const { is_bl, is_final, bl_no, ...result } = r;
    const tell = (evt: string, detail: string) => import('./notify').then((n) => n.notifyGroup(pool(), null, f.id, evt, detail.slice(0, 160))).catch(() => {});
    const diffs = result.differences.length ? `${result.differences.length} difference${result.differences.length > 1 ? 's' : ''} with the shipment: ${result.differences.map((d: any) => d.field).join(', ')}` : 'no differences with the shipment';
    if (final) {
      // the final BL: its number and file go on the shipment (the normal "Final BL received" step)
      const no = r.bl_no || (await one('select bl_no from bl_drafts where job_file_id = $1 order by version desc limit 1', [f.id]))?.bl_no;
      if (!no) return { saved: false, why: 'no BL number on the final BL' };
      await blAction(actor, f.id, { step: 'final', bl_no: no, document_id: doc.id });
      await tell('bl_final', `Final BL ${no} received and saved by the AI — ${diffs}`);
      return { saved: true, final: true, bl_no: no, differences: result.differences.length };
    }
    await blAction(actor, f.id, { step: 'receive', document_id: doc.id, bl_no: r.bl_no || undefined });
    const cur = await one('select id, version from bl_drafts where job_file_id = $1 order by version desc limit 1', [f.id]);
    await q('update bl_drafts set ai_check = $2, ai_checked_at = now() where id = $1', [cur.id, JSON.stringify({ ...result, version: cur.version })]);
    await tell(cur.version > 1 ? 'bl_revised' : 'bl_draft_received', `${cur.version > 1 ? 'Revised BL draft' : 'BL draft'} v${cur.version} saved by the AI from ${e.from_name || e.from_addr} — ${diffs}`);
    return { saved: true, version: cur.version, differences: result.differences.length };
  }
  return { saved: false };
}

const REPLY_TOOL = { name: 'bl_customer_answer', description: 'What the customer answered about the BL draft we sent',
  input_schema: { type: 'object', properties: {
    answer: { type: 'string', enum: ['confirmed', 'corrections', 'other'], description: 'confirmed = the draft is OK / approved; corrections = they want something changed; other = anything else' },
    corrections: { type: 'string', description: 'When corrections: every change they ask for, in their words, one per line.' },
    quote: { type: 'string', description: 'The few words that show their answer (max 160 characters).' },
    summary: { type: 'string', description: 'One short sentence.' },
    release_method: { type: 'string', enum: ['original', 'telex', 'seaway', 'express', 'other', 'not_said'], description: 'Point 15: how they want the BL released, ONLY if they say it (original BLs, telex / surrender, sea waybill, express). not_said otherwise.' },
  }, required: ['answer'] } };

/** For the background reader: customer emails received after the draft went to them, not read yet. */
export async function blReplies(n: number) {
  return q(`select e.id, f.id file_id, coalesce(e.created_by, f.coordinator_id) uid from email_messages e join job_files f on f.id = e.job_file_id
      join lateral (select sent_at from bl_drafts b where b.job_file_id = f.id order by b.version desc limit 1) b on true
    where f.bl_status = any($2) and e.direction = 'in' and e.vendor_request_id is null and b.sent_at is not null and e.created_at > b.sent_at
      and e.created_at > now() - interval '5 days' and e.ai_bg_tries < 2
      and not exists (select 1 from ai_suggestions s where s.email_id = e.id and s.kind = 'bl_reply')
      and not exists (select 1 from vendors v where lower(v.email) = lower(e.from_addr))
    order by e.created_at desc limit $1`, [n, WITH_CUSTOMER]);
}

export async function readBlReply(actor: Actor, emailId: string) {
  if (!aiConfig().ready || !isUuid(emailId)) return { read: false };
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e?.job_file_id) return { read: false };
  const { emailText } = await import('./agent');
  const body = (await emailText(e)).slice(0, 8000);
  const { input: x, model } = await askWithTool(`You read a customer's email to Reliance Freight Systems, a freight forwarder in Dubai. We sent them a draft Bill of Lading to check.
Decide what THEY answered (our earlier email is often quoted below — ignore it). Use only what they wrote; never guess.`,
    `Their email — subject: ${e.subject ?? ''}\n\n${body || '(no text)'}`, REPLY_TOOL as any, 700, 9000);
  const answer = ['confirmed', 'corrections'].includes(x?.answer) ? x.answer : 'other';
  const answers = { answer, corrections: String(x?.corrections ?? '').slice(0, 2000) || null, quote: String(x?.quote ?? '').slice(0, 200) || null };
  await q(`insert into ai_suggestions (job_file_id, email_id, kind, status, summary, answers, model, read_by) values ($1, $2, 'bl_reply', $3, $4, $5, $6, $7)`,
    [e.job_file_id, emailId, answer === 'other' ? 'nothing' : 'open', String(x?.summary ?? '').slice(0, 300), JSON.stringify(answers), model, actor.id]);
  if (answer === 'other') return { read: true, answer };
  // 30 Nov: recorded by itself (the normal BL step), and everyone handling the shipment is told — the coordinator too
  const sug = await one(`select id from ai_suggestions where email_id = $1 and kind = 'bl_reply'`, [emailId]);
  const done = await blReplyAction(actor, e.job_file_id, { action: 'record', id: sug.id }).then(() => true).catch(() => false);
  // point 15: they also said how the BL is released
  if (done && answer === 'confirmed' && ['original', 'telex', 'seaway', 'express'].includes(x?.release_method))
    await tx((c) => import('./blrelease').then((r) => r.recordRelease(c, null, e.job_file_id, { method: x.release_method, source: `read by the AI from ${e.from_name || e.from_addr}'s email` }))).catch(() => {});
  const what = answer === 'confirmed' ? 'the customer confirmed the BL draft' : `the customer asks for corrections — ${answers.corrections ?? ''}`;
  await (await import('./notify')).notifyGroup(pool(), null, e.job_file_id, answer === 'confirmed' ? 'bl_confirmed' : 'bl_correction',
    `${what}${done ? ' (recorded by the AI)' : ' — open the BL tab to record it'}`.slice(0, 160)).catch(() => {});
  return { read: true, answer, recorded: done };
}

/** "Record" / "Dismiss" on the customer's answer read by the AI. */
export async function blReplyAction(actor: Actor, fileId: string, b: any) {
  await fileOk(actor, fileId);
  if (!isUuid(b?.id)) throw notFound('Suggestion');
  const s = await one(`select s.*, e.from_name, e.from_addr, e.sent_at from ai_suggestions s join email_messages e on e.id = s.email_id
    where s.id = $1 and s.job_file_id = $2 and s.kind = 'bl_reply'`, [b.id, fileId]);
  if (!s || s.status !== 'open') throw bad('This answer is already handled');
  if (b.action !== 'dismiss') {
    const { blAction } = await import('./routing');
    const who = s.from_name ? `${s.from_name} <${s.from_addr}>` : s.from_addr;
    const when = new Date(s.sent_at ?? Date.now()).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (s.answers.answer === 'confirmed') await blAction(actor, fileId, { step: 'confirm', evidence_note: `Confirmed by email from ${who} on ${when}: "${s.answers.quote ?? 'OK'}"` });
    else await blAction(actor, fileId, { step: 'correction', correction_notes: String(b.notes ?? s.answers.corrections ?? '').trim() || `See the email from ${who} on ${when}` });
  }
  await q(`update ai_suggestions set status = $2, decided_by = $3, decided_at = now() where id = $1`, [s.id, b.action === 'dismiss' ? 'dismissed' : 'applied', actor.id]);
  return blAiBox(actor, fileId);
}
