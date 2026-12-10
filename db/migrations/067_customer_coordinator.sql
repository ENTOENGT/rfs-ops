-- 10 Dec: a Salesman with several Coordinators gives each customer its own Coordinator,
-- and while that Coordinator is away, another one covers that customer until a date.
-- Safe to run twice; only adds columns.
alter table customer_salesmen add column if not exists coordinator_id uuid references users(id);
alter table customer_salesmen add column if not exists cover_coordinator_id uuid references users(id);
alter table customer_salesmen add column if not exists cover_until date;

insert into schema_migrations (name) values ('067_customer_coordinator.sql') on conflict do nothing;
