/**
 * 9 Dec — email threads. On one enquiry there is ONE conversation with the customer and ONE with each agent, kept apart.
 * Every saved email knows who it is with (email_messages.party / party_vendor_id, worked out by the database — migration 063).
 * A new email goes on the thread of the party it is sent to: the earlier emails of that thread (to reply to), the chain of
 * their ids (References) and the thread's original subject ("RE: " + it).
 */
import { Db, one, q } from './db';

export type Party = { party: 'customer' | 'agent' | 'other'; vendor_id: string | null };
export type Thread = Party & {
  earlier: string[];                   // message ids, newest first — the reply continues the first one found in the sender's mailbox
  references: string[];                // message ids, oldest first — the chain the reply carries when it is built by hand
  subject: string;                     // the thread's original subject, without RE: / FW:
  last: { from: string | null; at: string | null; subject: string | null; text: string | null } | null;
};

/** "RE: FW: Rate request" → "Rate request" */
export const baseSubject = (s: unknown) => String(s ?? '').replace(/^\s*((re|fw|fwd|aw|wg|tr|rv|sv|vs|antw)\s*(\[\d+\])?\s*:\s*)+/i, '').trim();

/** Who an email to these addresses (or about this rate request) is with, on this enquiry. */
export async function partyFor(fileId: string, to: string[], vendorRequestId?: string | null, db?: Db): Promise<Party> {
  const r = await one(`select party, vendor_id from email_party($1, 'out', null, $2, $3, null)`, [fileId, to.join(', '), vendorRequestId ?? null], db);
  return { party: r?.party ?? 'other', vendor_id: r?.vendor_id ?? null };
}

/** The thread with this party on this enquiry (null when there is no email with them yet). "Other" people: by their address. */
export async function threadFor(fileId: string, p: Party, to: string[] = [], db?: Db): Promise<Thread | null> {
  const cols = `message_id, subject, from_addr, from_name, body_excerpt, coalesce(sent_at, created_at) at`;
  const addrs = to.map((a) => a.trim().toLowerCase()).filter(Boolean);
  const rows = p.party === 'other'
    ? (addrs.length ? await q(`select ${cols} from email_messages where job_file_id = $1 and party = 'other' and message_id is not null and status in ('sent', 'received')
        and (lower(coalesce(from_addr, '')) = any($2) or exists (select 1 from unnest($2::text[]) a where lower(coalesce(to_addrs, '')) like '%' || a || '%'))
        order by coalesce(sent_at, created_at)`, [fileId, addrs], db) : [])
    : await q(`select ${cols} from email_messages where job_file_id = $1 and party = $2 and party_vendor_id is not distinct from $3
        and message_id is not null and status in ('sent', 'received') order by coalesce(sent_at, created_at)`, [fileId, p.party, p.vendor_id], db);
  if (!rows.length) return null;
  const ids = [...new Set(rows.map((r: any) => r.message_id as string))];
  const l = rows[rows.length - 1];
  return { ...p, earlier: [...ids].reverse().slice(0, 10), references: ids.slice(-10), subject: baseSubject(rows[0].subject) || baseSubject(l.subject),
    last: { from: l.from_name ? `${l.from_name} <${l.from_addr}>` : l.from_addr, at: l.at ? new Date(l.at).toUTCString() : null, subject: l.subject, text: l.body_excerpt } };
}

/** The thread of the email clicked for Reply: that email's party — and that very email first, so the reply answers it. */
export async function threadOfEmail(emailId: string, db?: Db): Promise<Thread | null> {
  const e = await one('select job_file_id, message_id, party, party_vendor_id, from_addr, to_addrs, direction from email_messages where id = $1', [emailId], db);
  if (!e?.job_file_id) return null;
  const who = e.direction === 'in' ? [e.from_addr] : String(e.to_addrs ?? '').split(/[,;]/);
  const t = await threadFor(e.job_file_id, { party: e.party ?? 'other', vendor_id: e.party_vendor_id ?? null }, who.filter(Boolean), db);
  if (!t || !e.message_id) return t;
  return { ...t, earlier: [e.message_id, ...t.earlier.filter((x) => x !== e.message_id)] };
}
