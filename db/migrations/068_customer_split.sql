-- 10 Dec: every customer of a Salesman belongs to one of his Coordinators.
-- Customers not split yet go to the Salesman's first Coordinator; he then splits them on Commercials → Split customers.
-- Safe to run twice; only fills empty values.
update customer_salesmen o set coordinator_id = u.coordinator_id
  from users u where u.id = o.user_id and o.coordinator_id is null and o.removed_at is null and u.coordinator_id is not null;

insert into schema_migrations (name) values ('068_customer_split.sql') on conflict do nothing;
