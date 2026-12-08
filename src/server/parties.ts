/**
 * Point 3 (1 Dec): after the customer confirms, the shipper / consignee details the booking needs.
 *  - Asked by itself, once, from the coordinator's Outlook — only what is still missing (partiesMissing).
 *  - The customer's reply is read by the AI: what they give goes onto the shipment (never over a detail we already have),
 *    and everyone on the file is told. What is still missing stays on the Next step.
 */
import { Actor } from './auth';
import { one, pool, q } from './db';
import { aiConfig, askWithTool } from './ai';
import { partiesMissing } from '../lib/commercialRules';

const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Confirmed shipments still missing a party and not asked yet (the last 3 days). */
export async function partiesToAsk(n: number) {
  const rows = await q(`select f.id, f.direction, f.shipper, f.consignee, f.notify_party, coalesce(f.coordinator_id, f.cs_handler_id) uid from job_files f
     where f.stage = 'customer_confirmed' and f.parties_mail_at is null and f.parties_mail_error is null and f.deleted_at is null
       and f.updated_at > now() - interval '3 days' and coalesce(f.coordinator_id, f.cs_handler_id) is not null order by f.updated_at desc limit 20`);
  return rows.filter((f: any) => partiesMissing(f).length).slice(0, n);
}

/** The "details needed" email, from this person's Outlook, in the customer's thread. Once; the reason is kept if it cannot go. */
export async function partiesMail(actor: Actor, fileId: string) {
  const f = await one('select id, direction, shipper, consignee, notify_party, parties_mail_at from job_files where id = $1', [fileId]);
  if (!f || f.parties_mail_at || !partiesMissing(f).length) return { sent: false };
  const fail = async (why: string) => { await q('update job_files set parties_mail_error = $2 where id = $1', [fileId, why.slice(0, 300)]); return { sent: false, why }; };
  try {
    const { canSend } = await import('./outlook');
    if (!(await canSend(actor.id))) return fail('Outlook is not connected — use "Email customer" → "Shipper / consignee details needed".');
    const { emailDraft, emailSend } = await import('./emails');
    const update = 'shipment_update:parties_needed';
    const d = await emailDraft(actor, { kind: 'job_file', id: fileId, update });
    const pick = (place: 'to' | 'cc') => d.recipients.filter((r) => r.picked && (r.place ?? 'to') === place).map((r) => r.email);
    if (!pick('to').length) return fail('The customer has no email saved — add one under Customers → contacts.');
    await emailSend(actor, { kind: 'job_file', id: fileId, update, to: pick('to'), cc: pick('cc'), subject: d.subject, body: d.body });
    await q('update job_files set parties_mail_at = now(), parties_mail_error = null where id = $1', [fileId]);
    return { sent: true };
  } catch (e: any) { return fail(`Not sent: ${String(e?.message ?? e)}`); }
}

/** Customer emails on a confirmed shipment that still misses a party, not read yet (5 days). */
export async function partyReplies(n: number) {
  const rows = await q(`select e.id, f.id file_id, f.direction, f.shipper, f.consignee, f.notify_party, coalesce(e.created_by, f.coordinator_id) uid
     from email_messages e join job_files f on f.id = e.job_file_id
    where f.stage in ('customer_confirmed', 'booking_requested') and e.direction = 'in' and e.vendor_request_id is null
      and e.created_at > now() - interval '5 days' and e.created_at > coalesce(f.parties_mail_at, f.updated_at - interval '1 day')
      and not exists (select 1 from vendors v where lower(v.email) = lower(e.from_addr))
      and not exists (select 1 from shipment_reminders r where r.job_file_id = f.id and r.kind = 'parties_' || e.id)
    order by e.created_at desc limit 20`);
  return rows.filter((r: any) => partiesMissing(r).length).slice(0, n);
}

const TOOL = { name: 'parties', description: 'The parties the customer gives for the booking.', input_schema: { type: 'object', properties: {
  shipper: { type: 'string', description: 'Shipper / supplier: the company that ships the goods — company, full address and its own contact, as the customer wrote it FOR THE SHIPPER. Empty if not given. A contact person / phone the customer gives just to coordinate (e.g. "contact Mr Ali 050…") is NOT the shipper: put it in contacts.' },
  consignee: { type: 'string', description: 'Consignee: company, address, contact, phone. Empty if not given.' },
  notify_party: { type: 'string', description: 'Notify party. "Same as consignee" when they say so. Empty if not given.' },
  // 7 Dec (point 2): people to contact go in their own fields, never in the shipper / consignee
  contacts: { type: 'array', description: 'Contact people the customer gives that are not a party by themselves, each with its role.', items: { type: 'object', properties: {
    role: { type: 'string', enum: ['pickup', 'delivery', 'customer', 'unclear'], description: 'pickup = the person at the collection place; delivery = the person receiving; customer = their own contact for this shipment; unclear when they do not say' },
    name: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' } } } },
} } };

export async function readParties(actor: Actor, emailId: string) {
  if (!aiConfig().ready || !isUuid(emailId)) return { read: false };
  const e = await one('select * from email_messages where id = $1', [emailId]);
  if (!e?.job_file_id) return { read: false };
  await q(`insert into shipment_reminders (job_file_id, kind) values ($1, $2) on conflict do nothing`, [e.job_file_id, `parties_${e.id}`]);   // read once
  const f = await one('select id, direction, shipper, consignee, notify_party from job_files where id = $1', [e.job_file_id]);
  const want = partiesMissing(f);
  if (!want.length) return { read: false };
  const { emailText, } = await import('./agent');
  const { ownWords } = await import('../lib/opsRules');
  const text = ownWords(await emailText(e)).slice(0, 8000);
  const { input } = await askWithTool(`You read a customer's email for Reliance Freight Systems, a freight forwarder in Dubai. We asked them for: ${want.map((w) => w.ask).join('; ')}.
Copy only what THEY wrote for each party (company, address, contact, phone). Never guess; leave a party empty when it is not in their email. Our own quoted text is not an answer.`,
    `From: ${e.from_name ?? ''} <${e.from_addr ?? ''}>\nSubject: ${e.subject ?? ''}\n\n${text}`, TOOL as any, 800);
  const got: Record<string, string> = {};
  for (const w of want) { const v = String(input?.[w.key] ?? '').trim().slice(0, 600); if (v.length >= 5 || (w.key === 'notify_party' && /same/i.test(v))) got[w.key] = v; }
  const db = pool();
  const { jfEvent } = await import('./commercial');
  // contacts: pickup / delivery go into those contact boxes (when empty); their own contact and unclear ones are noted for the person
  const people = (Array.isArray(input?.contacts) ? input.contacts : []).slice(0, 6).map((x: any) => ({ role: String(x?.role ?? 'unclear'),
    text: [x?.name, x?.phone, x?.email].map((v: unknown) => String(v ?? '').trim()).filter(Boolean).join(' · ').slice(0, 160) })).filter((x: any) => x.text);
  const placed: string[] = [];
  for (const pc of people) {
    const col = pc.role === 'pickup' ? 'pickup_contact' : pc.role === 'delivery' ? 'delivery_contact' : null;
    if (col && (await q(`update job_files set ${col} = $2, updated_at = now() where id = $1 and coalesce(trim(${col}), '') = '' returning id`, [f.id, pc.text])).length) {
      await jfEvent(db, null, f.id, { kind: 'edit', title: 'Read by AI from the customer\'s email', field: col.replace('_', ' '), new_value: pc.text }); placed.push(col.replace('_', ' '));
    } else await jfEvent(db, null, f.id, { kind: 'note', title: pc.role === 'customer' ? 'Customer contact for this shipment (from their email)' : 'Contact person in the customer\'s email — confirm their role', new_value: pc.text });
  }
  if (!Object.keys(got).length) return { read: true, saved: placed };
  for (const [k, v] of Object.entries(got)) {
    // never over a detail someone already typed (the file may have changed while the AI read)
    const r = await q(`update job_files set ${k} = $2, updated_at = now() where id = $1 and coalesce(trim(${k}), '') = '' returning id`, [f.id, v]);
    if (r.length) await jfEvent(db, null, f.id, { kind: 'edit', title: 'Read by AI from the customer\'s email', field: k.replace('_', ' '), new_value: v });
  }
  const left = partiesMissing((await one('select direction, shipper, consignee, notify_party from job_files where id = $1', [f.id])) ?? {});
  const { notifyGroup } = await import('./notify');
  await notifyGroup(db, null, f.id, 'customer_response', `${Object.keys(got).map((k) => k.replace('_', ' ')).join(', ')} received from the customer (saved by the AI)${left.length ? ` — still missing: ${left.map((x) => x.key.replace('_', ' ')).join(', ')}` : ' — ready to book'}`);
  return { read: true, saved: Object.keys(got), missing: left.map((x) => x.key) };
}
