-- 9 Dec: contacts as in the old system's Party Maintenance (Salute, Name, Office phone, Mobile, Email, Designation — no fax):
-- customer contacts get Salute and Office phone; agents get contacts of their own. Safe to run twice; nothing is deleted.

alter table customer_contacts add column if not exists salutation text;
alter table customer_contacts add column if not exists phone text;

create table if not exists vendor_contacts (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references vendors(id),
  salutation text,                              -- Mr / Ms / Mrs / Dr
  full_name text not null,
  role text,                                    -- designation
  phone text,                                   -- office
  mobile text,
  email text,
  remarks text,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists vendor_contacts_vendor_idx on vendor_contacts (vendor_id) where deleted_at is null;
alter table vendor_contacts enable row level security;

-- an email from / to an agent's contact belongs to that agent's conversation (migration 063)
create or replace function email_party(p_file uuid, p_dir text, p_from text, p_to text, p_vr uuid, p_conv text, p_self uuid default null,
  out party text, out vendor_id uuid) language plpgsql stable as $$
declare
  a text; d text; addrs text[]; cust uuid; pub text[] := array['gmail.com','googlemail.com','yahoo.com','hotmail.com','outlook.com','live.com','icloud.com','aol.com','msn.com'];
begin
  party := null; vendor_id := null;
  if p_vr is not null then
    select r.vendor_id into vendor_id from vendor_requests r where r.id = p_vr;
    if vendor_id is not null then party := 'agent'; return; end if;
  end if;
  select f.customer_id into cust from job_files f where f.id = p_file;
  addrs := array(select distinct lower(trim(x)) from unnest(regexp_split_to_array(coalesce(case when p_dir = 'in' then p_from else p_to end, ''), '[,;]')) x
    where trim(x) like '%@%');
  -- exact addresses
  foreach a in array addrs loop
    select v.id into vendor_id from vendors v
      where lower(v.email) = a
         or exists (select 1 from vendor_contacts k where k.vendor_id = v.id and k.deleted_at is null and lower(k.email) = a)
         or exists (select 1 from vendor_teams t where t.vendor_id = v.id and (lower(t.email) = a
           or a = any (array(select lower(trim(y)) from unnest(regexp_split_to_array(coalesce(t.cc_emails, ''), '[,;]')) y))))
      order by exists (select 1 from vendor_requests r where r.vendor_id = v.id and r.job_file_id = p_file) desc limit 1;
    if vendor_id is not null then party := 'agent'; return; end if;
    if exists (select 1 from customers c where c.id = cust and lower(c.email) = a)
       or exists (select 1 from customer_contacts k where k.customer_id = cust and lower(k.email) = a)
       or exists (select 1 from job_file_email_people p where p.job_file_id = p_file and p.side = 'customer' and lower(p.email) = a) then
      party := 'customer'; return;
    end if;
  end loop;
  -- the same Outlook conversation as an earlier email of this enquiry
  if p_conv is not null then
    select e.party, e.party_vendor_id into party, vendor_id from email_messages e
      where e.job_file_id = p_file and e.conversation_id = p_conv and e.party in ('customer', 'agent') and e.id is distinct from p_self
      order by coalesce(e.sent_at, e.created_at) limit 1;
    if party is not null then return; end if;
  end if;
  -- the same company domain
  foreach a in array addrs loop
    d := split_part(a, '@', 2);
    continue when d = '' or d = any (pub);
    select v.id into vendor_id from vendors v
      where lower(split_part(v.email, '@', 2)) = d
         or exists (select 1 from vendor_teams t where t.vendor_id = v.id and lower(split_part(t.email, '@', 2)) = d)
         or exists (select 1 from vendor_contacts k where k.vendor_id = v.id and k.deleted_at is null and lower(split_part(k.email, '@', 2)) = d)
      order by exists (select 1 from vendor_requests r where r.vendor_id = v.id and r.job_file_id = p_file) desc limit 1;
    if vendor_id is not null then party := 'agent'; return; end if;
    if exists (select 1 from customers c where c.id = cust and lower(split_part(c.email, '@', 2)) = d)
       or exists (select 1 from customer_contacts k where k.customer_id = cust and lower(split_part(k.email, '@', 2)) = d) then
      party := 'customer'; return;
    end if;
  end loop;
  party := 'other';
end $$;

insert into schema_migrations (name) values ('064_contacts.sql') on conflict do nothing;
-- 9 Dec: one Salesman can have several Coordinators.
-- users.coordinator_id stays as the Salesman's MAIN Coordinator; this table lists all of them (main included).
-- Safe to run twice; only adds a table and copies the existing mapping.
create table if not exists salesman_coordinators (
  salesman_id uuid not null references users(id),
  coordinator_id uuid not null references users(id),
  added_at timestamptz not null default now(),
  primary key (salesman_id, coordinator_id)
);
create index if not exists salesman_coordinators_coord_idx on salesman_coordinators (coordinator_id);
alter table salesman_coordinators enable row level security;

insert into salesman_coordinators (salesman_id, coordinator_id)
  select id, coordinator_id from users where coordinator_id is not null
on conflict do nothing;

-- history line for the other Coordinators
alter table user_assignments drop constraint if exists user_assignments_field_check;
alter table user_assignments add constraint user_assignments_field_check
  check (field in ('coordinator', 'coordinators', 'division', 'manager', 'designation', 'role', 'department'));

insert into schema_migrations (name) values ('065_salesman_coordinators.sql') on conflict do nothing;
-- 9 Dec: the agent rate library — every agent rate received, by port (POL → POD), across all enquiries.
-- Given to nobody by default: the Super Admin ticks it for the chosen users (Users → the user → extra rights).
-- Safe to run twice; only adds one permission.
insert into permissions (code, module, name, sensitivity, action) values
  ('rates.library', 'Rates', 'Agent rate library: see every agent rate by port, across all enquiries', 'cost', 'view')
on conflict (code) do nothing;

insert into schema_migrations (name) values ('066_rate_library.sql') on conflict do nothing;
