/**
 * 8 Dec (point 5): Superadmin deletes an enquiry or a quotation. Nothing is erased: the record is hidden (deleted_at) with who,
 * when and why, its quotations go with an enquiry, every link stays whole (no orphans), and a Superadmin can restore it.
 * Records that bookings or accounting depend on are refused — those are cancelled, never deleted.
 */
import { Actor } from './auth';
import { ApiError, audit, bad, forbidden, notFound, one, q, tx } from './db';

const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const onlySuper = (a: Actor) => { if (!a.isSuperAdmin) throw forbidden('Only a Superadmin can delete or restore records'); };
type Kind = 'enquiry' | 'quotation';
const kindOf = (k: unknown): Kind => { if (k !== 'enquiry' && k !== 'quotation') throw bad('Choose an enquiry or a quotation'); return k; };

/** What would be deleted, what goes with it, and anything that stops it. */
export async function deleteImpact(actor: Actor, kindIn: unknown, id: string) {
  onlySuper(actor);
  const kind = kindOf(kindIn);
  if (!isUuid(id)) throw notFound(kind === 'enquiry' ? 'Enquiry' : 'Quotation');
  if (kind === 'quotation') {
    const x = await one(`select x.quote_no, x.status, x.version_no, x.job_file_id, c.name customer, f.enquiry_ref from quotations x join customers c on c.id = x.customer_id
      left join job_files f on f.id = x.job_file_id where x.id = $1 and x.deleted_at is null`, [id]);
    if (!x) throw notFound('Quotation');
    const n = await one(`select (select count(*)::int from quotation_versions where quotation_id = $1) versions,
      (select count(*)::int from email_messages where quotation_id = $1) emails`, [id]);
    return { kind, id, reference: x.quote_no, description: `${x.customer}${x.enquiry_ref ? ` · enquiry ${x.enquiry_ref}` : ''} · ${x.status}${x.version_no > 1 ? ` · revision ${x.version_no - 1}` : ''}`,
      effects: [`Its ${n.versions} saved version(s) and its options are hidden with it`, n.emails ? `${n.emails} email(s) stay on the enquiry's Emails tab, as history` : null,
        x.job_file_id ? 'The enquiry\'s stage is worked out again from its other quotations' : null].filter(Boolean),
      blockers: x.status === 'accepted' ? ['The customer confirmed this quotation — a booking depends on it. It can\'t be deleted.'] : [] };
  }
  const f = await one(`select f.enquiry_ref, f.shipping_ref, f.job_no, f.stage, f.status, c.name customer from job_files f join customers c on c.id = f.customer_id
    where f.id = $1 and f.deleted_at is null`, [id]);
  if (!f) throw notFound('Enquiry');
  const n = await one(`select (select count(*)::int from quotations where job_file_id = $1 and deleted_at is null) quotes,
      (select count(*)::int from vendor_requests where job_file_id = $1) rates, (select count(*)::int from email_messages where job_file_id = $1) emails,
      (select count(*)::int from jf_documents where job_file_id = $1 and deleted_at is null) docs,
      (select count(*)::int from shipment_charges where job_file_id = $1 and deleted_at is null) charges,
      (select count(*)::int from cost_sheets where job_file_id = $1) costs, (select count(*)::int from vendor_invoice_checks where job_file_id = $1) invoices,
      (select count(*)::int from transport_requests where job_file_id = $1 and deleted_at is null and status_code <> 'cancelled') trips,
      (select count(*)::int from pro_requests where job_file_id = $1 and deleted_at is null and status_code <> 'cancelled') pros`, [id]);
  const blockers = [
    ['customer_confirmed', 'handed_over'].includes(f.stage) || f.job_no ? 'The customer confirmed it / it has a Job No. — bookings and operations depend on it. Cancel it instead.' : null,
    n.charges || n.costs || n.invoices ? 'It has charges, a cost sheet or vendor invoices (accounting records). Cancel it instead.' : null,
    n.trips || n.pros ? 'It has transport or PRO jobs. Cancel those first.' : null,
  ].filter(Boolean) as string[];
  return { kind, id, reference: f.enquiry_ref ?? f.shipping_ref ?? f.job_no, description: `${f.customer} · ${f.stage ?? f.status}`,
    effects: [n.quotes ? `${n.quotes} quotation(s) are hidden with it` : null, n.rates ? `${n.rates} rate request(s) are hidden with it` : null,
      n.emails ? `${n.emails} email(s) and ${n.docs} document(s) stay saved, hidden with it` : null, 'Nothing is erased — a Superadmin can restore it'].filter(Boolean),
    blockers };
}

/** Delete (hide) — the reference is typed again as the second confirmation, with a reason. */
export async function deleteRecord(actor: Actor, b: any) {
  onlySuper(actor);
  const kind = kindOf(b?.kind), id = String(b?.id ?? '');
  const imp = await deleteImpact(actor, kind, id);
  if (imp.blockers.length) throw new ApiError(409, 'DELETE_BLOCKED', imp.blockers.join(' '));
  if (String(b?.confirm ?? '').trim().toUpperCase() !== String(imp.reference).toUpperCase()) throw bad(`Type ${imp.reference} to confirm`);
  const reason = String(b?.reason ?? '').trim();
  if (reason.length < 5) throw bad('Write why it is deleted');
  await tx(async (c) => {
    if (kind === 'quotation') {
      const x = await one('update quotations set deleted_at = now(), deleted_by = $2, delete_reason = $3 where id = $1 and deleted_at is null returning job_file_id', [id, actor.id, reason], c);
      if (!x) throw notFound('Quotation');
      if (x.job_file_id) {
        await (await import('./jobfiles')).event(c, actor, x.job_file_id, { kind: 'note', title: `Quotation ${imp.reference} deleted by the Superadmin`, new_value: reason });
        await (await import('./commercial')).quoteStage(c, actor, x.job_file_id);
      }
    } else {
      const done = await c.query('update job_files set deleted_at = now(), deleted_by = $2, delete_reason = $3 where id = $1 and deleted_at is null', [id, actor.id, reason]);
      if (!done.rowCount) throw notFound('Enquiry');
      // its quotations go with it, marked so they come back with it
      await c.query(`update quotations set deleted_at = now(), deleted_by = $2, delete_reason = $3 where job_file_id = $1 and deleted_at is null`, [id, actor.id, `With enquiry ${imp.reference}: ${reason}`]);
    }
    await audit(c, actor, { entity_type: kind === 'enquiry' ? 'job_file' : 'quotation', entity_id: id, action: 'Deleted (hidden) by the Superadmin', field: imp.reference, old_value: imp.description, new_value: reason });
  });
  return { ok: true, reference: imp.reference };
}

/** The deleted enquiries and quotations (newest first), for the Superadmin to review or restore. */
export async function listDeleted(actor: Actor) {
  onlySuper(actor);
  return { rows: await q(`select * from (
      select 'enquiry' kind, f.id, coalesce(f.enquiry_ref, f.shipping_ref, f.job_no) reference, c.name customer, f.deleted_at, u.full_name deleted_by, f.delete_reason
        from job_files f join customers c on c.id = f.customer_id left join users u on u.id = f.deleted_by where f.deleted_at is not null and f.deleted_by is not null
      union all
      select 'quotation', x.id, x.quote_no, c.name, x.deleted_at, u.full_name, x.delete_reason from quotations x join customers c on c.id = x.customer_id left join users u on u.id = x.deleted_by
        where x.deleted_at is not null and x.deleted_by is not null and not exists (select 1 from job_files f where f.id = x.job_file_id and f.deleted_at is not null)
    ) d order by deleted_at desc limit 200`) };
}

export async function restoreRecord(actor: Actor, b: any) {
  onlySuper(actor);
  const kind = kindOf(b?.kind), id = String(b?.id ?? '');
  if (!isUuid(id)) throw notFound('Record');
  await tx(async (c) => {
    if (kind === 'enquiry') {
      const f = await one('update job_files set deleted_at = null, deleted_by = null, delete_reason = null where id = $1 and deleted_at is not null returning coalesce(enquiry_ref, shipping_ref, job_no) ref', [id], c);
      if (!f) throw notFound('Deleted enquiry');
      await c.query(`update quotations set deleted_at = null, deleted_by = null, delete_reason = null where job_file_id = $1 and delete_reason like 'With enquiry %'`, [id]);
      await audit(c, actor, { entity_type: 'job_file', entity_id: id, action: 'Restored by the Superadmin', field: f.ref });
    } else {
      const x = await one(`update quotations x set deleted_at = null, deleted_by = null, delete_reason = null where x.id = $1 and x.deleted_at is not null
        and not exists (select 1 from job_files f where f.id = x.job_file_id and f.deleted_at is not null) returning quote_no, job_file_id`, [id], c);
      if (!x) throw notFound('Deleted quotation (restore its enquiry first)');
      if (x.job_file_id) await (await import('./commercial')).quoteStage(c, actor, x.job_file_id);
      await audit(c, actor, { entity_type: 'quotation', entity_id: id, action: 'Restored by the Superadmin', field: x.quote_no });
    }
  });
  return { ok: true };
}
