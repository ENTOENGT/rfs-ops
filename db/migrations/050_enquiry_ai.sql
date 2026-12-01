-- 050 (1 Dec, commit 4 part 2) — enquiry AI. Safe to run twice; nothing is removed.

-- 1. Point 9: the short cargo description the AI made for vendor emails (kept with the text it was made from).
alter table job_files add column if not exists cargo_short text;
alter table job_files add column if not exists cargo_short_of text;

-- 2. Point 3: the "shipper / consignee details needed" email after the customer confirms — sent once, or why it could not go.
alter table job_files add column if not exists parties_mail_at timestamptz;
alter table job_files add column if not exists parties_mail_error text;

insert into schema_migrations (name) values ('050_enquiry_ai.sql') on conflict do nothing;
