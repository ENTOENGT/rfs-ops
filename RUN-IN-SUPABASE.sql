-- 8 Dec: an enquiry follows its most advanced live quotation. Before this, making (or cancelling) one more quotation pulled the
-- enquiry back to "Quotation draft" even while another quotation was still with the customer. This moves those enquiries
-- forward again (never back) and notes it in the enquiry's history. Safe to run twice.
with fix as (
  select f.id, f.stage old,
    case when bool_or(x.status = 'sent') then 'sent_to_customer' when bool_or(x.status = 'pending_approval') then 'pending_approval' end new
  from job_files f join quotations x on x.job_file_id = f.id and x.deleted_at is null and x.status in ('pending_approval', 'sent')
  where f.stage in ('rates_received', 'quotation_draft', 'pending_approval') and f.deleted_at is null
  group by f.id, f.stage
), moved as (
  update job_files f set stage = fix.new, updated_at = now() from fix
  where f.id = fix.id and fix.new is not null and fix.new <> fix.old
    and not (fix.old = 'pending_approval' and fix.new = 'pending_approval')
  returning f.id, fix.old, fix.new
)
insert into job_file_events (job_file_id, kind, title, field, old_value, new_value, remarks, user_id, user_name)
select id, 'status', 'Stage corrected', 'Stage', old, new, 'Follows the most advanced live quotation (8 Dec fix)', null, 'System' from moved;

insert into schema_migrations (name) values ('061_quote_stage_fix.sql') on conflict do nothing;
