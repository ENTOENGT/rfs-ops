-- 5 Dec: "Awaiting Cargo Details" — an enquiry whose missing details were asked from the customer waits here until they come.
-- What was asked and when is kept on the enquiry, so the same detail is not asked twice. Safe to run twice; no data is removed.
alter table job_files drop constraint if exists job_files_stage_chk;
alter table job_files add constraint job_files_stage_chk check (stage is null or stage in (
  'enquiry', 'cargo_awaited', 'rates_requested', 'rates_received', 'quotation_draft', 'pending_approval', 'sent_to_customer',
  'customer_confirmed', 'booking_requested', 'booking_confirmed', 'prealert_awaited', 'prealert_received',
  'prealert_verified', 'handed_over', 'lost', 'cancelled'));
alter table job_files add column if not exists cargo_asked jsonb not null default '[]'::jsonb;
insert into schema_migrations (name) values ('057_cargo_awaited.sql') on conflict do nothing;
