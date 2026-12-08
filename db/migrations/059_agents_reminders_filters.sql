-- 7 Dec brief. Safe to run twice; nothing is removed or changed in existing rows.
-- Points 5 and 14: where a vendor / agent and a customer are based (country, city), and the customer type — for the
-- country-wise agent picker and the filters on the Customers and Vendors pages.
alter table vendors add column if not exists country_code text;
alter table vendors add column if not exists city text;
alter table customers add column if not exists country_code text;
alter table customers add column if not exists city text;
alter table customers add column if not exists customer_type text;
alter table customers drop constraint if exists customers_type_chk;
alter table customers add constraint customers_type_chk check (customer_type is null or customer_type in ('direct', 'forwarder', 'walk_in', 'other'));
create index if not exists vendors_country_idx on vendors (country_code) where deleted_at is null;
create index if not exists customers_country_idx on customers (country_code) where deleted_at is null;

-- Point 11: following up an agent who has not answered a rate request — at most two reminders, each only when someone presses
-- "Send reminder" after the owner was told (2 working hours after the request, then 3 after the first reminder).
alter table vendor_requests add column if not exists chase_from timestamptz;          -- when the request (or the last reminder) went out
alter table vendor_requests add column if not exists reminders_sent int not null default 0;
alter table vendor_requests add column if not exists reminder_due_told int not null default 0;   -- how many "reminder due" notices were sent
alter table vendor_requests add column if not exists reminders_off boolean not null default false;
alter table vendor_requests add column if not exists reminders_off_by text;

insert into schema_migrations (name) values ('059_agents_reminders_filters.sql') on conflict do nothing;
