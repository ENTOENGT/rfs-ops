-- 8 Dec brief. Safe to run twice; nothing is deleted.
-- (3) quotation follow-ups: the next follow-up date a person planned, a note, and when the team was told it is due
alter table quotations add column if not exists next_followup_on date;
alter table quotations add column if not exists followup_note text;
alter table quotations add column if not exists followup_told_on date;
create index if not exists quotations_followup_idx on quotations (next_followup_on) where next_followup_on is not null and deleted_at is null;

-- (5) Superadmin delete: who deleted, why (the record is only hidden and can be restored)
alter table job_files add column if not exists deleted_by uuid references users(id);
alter table job_files add column if not exists delete_reason text;
alter table quotations add column if not exists deleted_by uuid references users(id);
alter table quotations add column if not exists delete_reason text;

insert into schema_migrations (name) values ('062_followups_delete.sql') on conflict do nothing;
