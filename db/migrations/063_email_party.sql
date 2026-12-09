-- 9 Dec: email threading. Every email on an enquiry belongs to ONE conversation partner: the customer, one agent (vendor),
-- or someone else. The CRM continues that partner's own thread and never mixes them.
-- Safe to run twice; only adds columns, a function and a trigger, and fills the new columns of the emails already there.

alter table email_messages add column if not exists party text;
alter table email_messages add column if not exists party_vendor_id uuid references vendors(id);
alter table email_messages drop constraint if exists email_messages_party_check;
alter table email_messages add constraint email_messages_party_check check (party is null or party in ('customer', 'agent', 'other'));
create index if not exists em_party_idx on email_messages (job_file_id, party, party_vendor_id);

-- Who an email is with. In order: the agent's rate request it belongs to; an exact address (agents and their teams, the
-- customer, its contacts, the people on this enquiry's customer emails); the earlier emails of the same Outlook conversation;
-- the same company domain (never Gmail and the like). Else 'other'.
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
      order by exists (select 1 from vendor_requests r where r.vendor_id = v.id and r.job_file_id = p_file) desc limit 1;
    if vendor_id is not null then party := 'agent'; return; end if;
    if exists (select 1 from customers c where c.id = cust and lower(split_part(c.email, '@', 2)) = d)
       or exists (select 1 from customer_contacts k where k.customer_id = cust and lower(split_part(k.email, '@', 2)) = d) then
      party := 'customer'; return;
    end if;
  end loop;
  party := 'other';
end $$;

-- Worked out when an email is saved (unless the CRM already says who it is with), and again when it is linked to a rate request.
create or replace function email_party_set() returns trigger language plpgsql as $$
declare r record;
begin
  if new.job_file_id is null then return new; end if;
  if tg_op = 'INSERT' and new.party is not null then return new; end if;
  if tg_op = 'UPDATE' and new.vendor_request_id is not distinct from old.vendor_request_id and new.party is not null then return new; end if;
  select * into r from email_party(new.job_file_id, new.direction, new.from_addr, new.to_addrs, new.vendor_request_id, new.conversation_id, new.id);
  new.party := r.party; new.party_vendor_id := r.vendor_id;
  return new;
end $$;
drop trigger if exists email_party_trg on email_messages;
create trigger email_party_trg before insert or update of vendor_request_id, party on email_messages
  for each row execute function email_party_set();

-- the emails already there, oldest first (so a conversation's later emails follow its first one)
do $$
declare e record; r record;
begin
  for e in select id, job_file_id, direction, from_addr, to_addrs, vendor_request_id, conversation_id from email_messages
      where party is null and job_file_id is not null order by coalesce(sent_at, created_at) loop
    select * into r from email_party(e.job_file_id, e.direction, e.from_addr, e.to_addrs, e.vendor_request_id, e.conversation_id, e.id);
    update email_messages set party = r.party, party_vendor_id = r.vendor_id where id = e.id;
  end loop;
end $$;

insert into schema_migrations (name) values ('063_email_party.sql') on conflict do nothing;
