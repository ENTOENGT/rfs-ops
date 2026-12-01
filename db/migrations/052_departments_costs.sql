-- 052 (1 Dec, commit 4 part 4) — departments, final cost sheet, Accounts. Safe to run twice; nothing is removed.

-- 1. Point 19: Land Import / Land Export teams, and road shipments go to them at handover.
insert into departments (code, name, side) values ('land_import', 'Land-Import', 'operations'), ('land_export', 'Land-Export', 'operations') on conflict (code) do nothing;
update departments set is_active = true where code in ('sea_import', 'sea_export', 'air_import', 'air_export', 'land_import', 'land_export') and is_active is not true;
insert into handover_routes (direction, mode, department_id)
  select x.dir, 'road', d.id from (values ('import', 'land_import'), ('export', 'land_export')) x(dir, dept) join departments d on d.code = x.dept
on conflict do nothing;

-- 2. Point 20: Documentation divisions (Import / Export / Land Handler, PRO) — on the user and on the shipment.
alter table users drop constraint if exists users_division_chk;
alter table users add constraint users_division_chk check (division is null or division in ('imports', 'exports', 'cross_trade', 'import_handler', 'export_handler', 'land_handler', 'pro'));
alter table job_files add column if not exists docs_division text;
alter table job_files add column if not exists clearance_ref text;

-- 3. Point 22: extra costs after the quotation — never added to the agreed cost; each with department, reason and proof.
create table if not exists shipment_charges (
  id uuid primary key default gen_random_uuid(),
  job_file_id uuid not null references job_files(id),
  department text not null check (department in ('vendor', 'other_party', 'operations', 'documentation', 'transport')),
  description text not null,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null,
  exchange_rate numeric(14,6) not null,            -- to AED, at the time it was entered (editable by Accounts)
  reason text not null,
  document_id uuid references jf_documents(id),
  recoverable boolean not null default false,       -- to bill the customer (needs the customer's approval)
  sell_amount numeric(14,2),                        -- what the customer is billed for it (in AED)
  customer_status text not null default 'not_applicable' check (customer_status in ('not_applicable', 'pending', 'approved', 'declined')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decision_note text, decided_by uuid references users(id), decided_at timestamptz,
  created_by uuid references users(id), created_at timestamptz not null default now(),
  updated_by uuid references users(id), updated_at timestamptz,
  deleted_at timestamptz
);
create index if not exists shipment_charges_file on shipment_charges (job_file_id) where deleted_at is null;
alter table shipment_charges enable row level security;

-- 4. Point 23: the consolidated cost and selling sheet sent to Accounts — each submission kept as it was sent.
create table if not exists cost_sheets (
  id uuid primary key default gen_random_uuid(),
  job_file_id uuid not null references job_files(id),
  version integer not null,
  status text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected', 'returned')),
  snapshot jsonb not null,
  vat_pct numeric(5,2),
  submitted_by uuid references users(id), submitted_at timestamptz not null default now(),
  decided_by uuid references users(id), decided_at timestamptz, note text,
  unique (job_file_id, version)
);
alter table cost_sheets enable row level security;

insert into permissions (code, module, name, sensitivity, action) values
  ('costs.approve', 'Shipment costs', 'Approve or reject extra costs added by Operations, Documentation and Transport', 'cost', 'approve'),
  ('costs.accounts', 'Shipment costs', 'Review, approve, reject or return the shipment cost sheet (Accounts)', 'cost', 'approve')
on conflict (code) do nothing;
insert into role_permissions (role_id, permission_code)
  select r.id, p from roles r, unnest(array['costs.approve', 'costs.accounts']) p where r.code = 'finance'
on conflict do nothing;
insert into role_permissions (role_id, permission_code)
  select r.id, 'costs.approve' from roles r where r.code in ('operations_manager', 'documentation_manager')
on conflict do nothing;

insert into schema_migrations (name) values ('052_departments_costs.sql') on conflict do nothing;
