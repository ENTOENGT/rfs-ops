-- 7 Dec (point 8): what could not be taken from an email's attachments (too big, a type not kept, not in a connected inbox),
-- so the email composer warns instead of leaving a file out silently. Safe to run twice.
alter table email_messages add column if not exists attachment_notes jsonb;

insert into schema_migrations (name) values ('058_email_files.sql') on conflict do nothing;
