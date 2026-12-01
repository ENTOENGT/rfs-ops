-- 051 (1 Dec, commit 4 part 3) — after booking: BL release, shipment changes, pre-alert AI check, vendor invoice, documents.
-- Safe to run twice; nothing is removed.

-- 1. Point 15: how the BL is released, as the customer confirmed it (never assumed), and when it went to the agent.
alter table job_files add column if not exists bl_release_method text;
alter table job_files drop constraint if exists job_files_bl_release_check;
alter table job_files add constraint job_files_bl_release_check check (bl_release_method is null or bl_release_method in ('original', 'telex', 'seaway', 'express', 'other'));
alter table job_files add column if not exists bl_release_note text;
alter table job_files add column if not exists bl_release_by uuid references users(id);
alter table job_files add column if not exists bl_release_at timestamptz;
alter table job_files add column if not exists bl_release_asked_at timestamptz;
alter table job_files add column if not exists bl_release_sent_at timestamptz;

-- 2. Point 16: a change from the line / agent the customer has not been told yet (old → new, reason, source).
alter table job_files add column if not exists customer_change jsonb;
alter table job_files add column if not exists customer_change_sent_at timestamptz;

-- 3. Point 18: documents saved from emails — the same file is recognised by its content; customer or vendor side.
alter table jf_documents add column if not exists content_hash text;
alter table jf_documents add column if not exists side text;
create index if not exists jf_documents_hash on jf_documents (job_file_id, content_hash);

-- 4. Point 17: the AI's check of the pre-alert against the booking.
alter table prealerts add column if not exists ai_check jsonb;
alter table prealerts add column if not exists ai_checked_at timestamptz;

-- 5. Point 17: the vendor's invoice against the agreed rate — never accepted by itself; the agreed rate stays as it was.
create table if not exists vendor_invoice_checks (
  id uuid primary key default gen_random_uuid(),
  job_file_id uuid not null references job_files(id),
  vendor_request_id uuid references vendor_requests(id),
  document_id uuid references jf_documents(id),
  invoice_no text,
  currency text not null,
  agreed_total numeric(14,2) not null,
  invoiced_total numeric(14,2),
  difference numeric(14,2),
  lines jsonb not null default '[]',
  issues jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'queried')),
  note text,
  decided_by uuid references users(id), decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists vendor_invoice_checks_file on vendor_invoice_checks (job_file_id, created_at);
alter table vendor_invoice_checks enable row level security;

insert into schema_migrations (name) values ('051_after_booking.sql') on conflict do nothing;
