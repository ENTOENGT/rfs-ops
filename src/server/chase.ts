/**
 * 7 Dec (point 11): following up an agent who has not answered a rate request — two reminders at most, never sent by themselves.
 *
 *  1. The rate request email goes out: the clock starts (vendor_requests.chase_from).
 *  2. 2 working hours later, still no email from the agent: the people handling the enquiry are told, and the rate row offers
 *     "Send reminder 1" (the person checks and sends it, in the same subject so it stays in the conversation).
 *  3. 3 working hours after reminder 1, still nothing: told again, "Send reminder 2".
 *  4. After reminder 2 nothing more happens.
 * Any email from the agent, a rate saved by hand, a cancelled request, a confirmed / lost enquiry, or "Stop reminders" ends it.
 * Working hours: UAE, Monday to Friday, 09:00–18:00 Dubai time (the UAE weekend is Saturday and Sunday).
 */
import { Db, one, pool, q } from './db';
import { PRE_CONFIRM } from '../lib/commercialRules';

const DUBAI_OFFSET = 4 * 60;                               // minutes; the UAE has no summer time
const DAY_START = 9 * 60, DAY_END = 18 * 60;
export const CHASE_AFTER = [120, 180];                     // working minutes before reminder 1, then reminder 2

/** Working minutes between two moments (UAE hours, Monday–Friday). */
export function workMinutes(from: Date, to: Date): number {
  if (to <= from) return 0;
  let total = 0;
  const local = (d: Date) => new Date(d.getTime() + DUBAI_OFFSET * 60000);   // the Dubai wall clock, read with the UTC getters
  let t = local(from); const end = local(to);
  while (t < end) {
    const dow = t.getUTCDay();                                          // 0 Sunday … 6 Saturday
    const dayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    if (dow !== 0 && dow !== 6) {
      const a = Math.max(t.getTime(), dayStart + DAY_START * 60000), b = Math.min(end.getTime(), dayStart + DAY_END * 60000);
      if (b > a) total += (b - a) / 60000;
    }
    t = new Date(dayStart + 86400000);
  }
  return Math.floor(total);
}

/** Where a rate request stands in the follow-up: 'off' (ended or stopped), 'waiting', 'due' (a reminder may be sent now), 'done'. */
export function chaseState(r: { status: string; chase_from: any; reminders_sent: number; reminder_due_told: number; reminders_off: boolean; replied?: boolean }) {
  if (r.status !== 'requested' || r.reminders_off || r.replied || !r.chase_from) return 'off';
  if (r.reminders_sent >= 2) return 'done';
  return r.reminder_due_told > r.reminders_sent ? 'due' : 'waiting';
}

/** Run every 2 minutes (with the inbox check): tell the owners when a reminder becomes due. Never sends an email itself. */
export async function runAgentChase(now = new Date()) {
  const rows = await q(`select r.id, r.request_no, r.job_file_id, r.chase_from, r.reminders_sent, r.reminder_due_told, v.name vendor_name
      from vendor_requests r join vendors v on v.id = r.vendor_id join job_files f on f.id = r.job_file_id
     where r.service = 'rate' and r.status = 'requested' and not r.reminders_off and r.chase_from is not null and r.reminders_sent < 2
       and r.reminder_due_told <= r.reminders_sent and f.deleted_at is null and coalesce(f.stage, 'enquiry') = any($1)
       and not exists (select 1 from email_messages e where e.vendor_request_id = r.id and e.direction = 'in')   -- any email from the agent ends it
     limit 50`, [PRE_CONFIRM]);
  let told = 0;
  for (const r of rows) {
    if (workMinutes(new Date(r.chase_from), now) < CHASE_AFTER[r.reminders_sent]) continue;
    const won = await q(`update vendor_requests set reminder_due_told = reminders_sent + 1 where id = $1 and reminder_due_told <= reminders_sent and reminders_sent = $2 returning id`, [r.id, r.reminders_sent]);
    if (!won.length) continue;                                           // told already (another run at the same moment)
    const { notifyGroup } = await import('./notify');
    await notifyGroup(pool(), null, r.job_file_id, 'reminder_due',
      `${r.vendor_name} has not answered ${r.request_no} in ${r.reminders_sent ? '3 working hours since reminder 1' : '2 working hours'} — send reminder ${r.reminders_sent + 1} of 2`, { vendorRequestId: r.id, by: 'RFS CRM' });
    told++;
  }
  return { told };
}

/** The rate request email went out (or a reminder): start / restart the clock. */
export async function chaseSent(db: Db, requestId: string, reminder: boolean) {
  if (reminder) await db.query(`update vendor_requests set reminders_sent = reminders_sent + 1, chase_from = now() where id = $1`, [requestId]);
  else await db.query(`update vendor_requests set chase_from = coalesce(chase_from, now()) where id = $1 and service = 'rate'`, [requestId]);
}

/**
 * 8 Dec (point 2): a reminder sent by a person is never blocked by the automatic 2h / 3h schedule. Returns its number (every
 * reminder to this agent on this request, by hand or due, counts) and whether it is the due automatic one — only that one
 * moves the automatic sequence on; a reminder sent earlier by hand leaves the schedule as it is.
 */
export async function reminderFor(requestId: string, db?: Db) {
  const r = await one(`select r.status, r.chase_from, r.reminders_sent, r.reminder_due_told, r.reminders_off,
      exists (select 1 from email_messages e where e.vendor_request_id = r.id and e.direction = 'in') replied,
      (select count(*)::int from email_messages e where e.vendor_request_id = r.id and e.direction = 'out' and e.template_key = 'agent_reminder' and e.status = 'sent') sent_before
    from vendor_requests r where r.id = $1`, [requestId], db);
  return { no: (r?.sent_before ?? 0) + 1, due: !!r && chaseState(r) === 'due' };
}

/** 8 Dec (point 3): a quotation follow-up planned for today (or missed) — the people handling the enquiry are told once. */
export async function runQuoteFollowups() {
  const rows = await q(`update quotations x set followup_told_on = (now() at time zone 'Asia/Dubai')::date
     where x.next_followup_on <= (now() at time zone 'Asia/Dubai')::date and x.followup_told_on is null and x.status in ('approved', 'sent')
       and x.deleted_at is null and x.job_file_id is not null
     returning x.id, x.quote_no, x.job_file_id, x.followup_note`);
  const { notifyGroup } = await import('./notify');
  for (const r of rows) await notifyGroup(pool(), null, r.job_file_id, 'reminder_due', `Follow up quotation ${r.quote_no} with the customer${r.followup_note ? ` — ${r.followup_note}` : ''}`,
    { quotationId: r.id, by: 'RFS CRM' });
  return { told: rows.length };
}
