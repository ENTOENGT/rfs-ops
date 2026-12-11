-- 10 Dec: a Coordinator sees only the customers the Salesman gave them (Split customers),
-- unless the Salesman lets them see all his customers.
-- Safe to run twice; only adds a column.
alter table salesman_coordinators add column if not exists sees_all boolean not null default false;

-- Every new customer of a Salesman starts with his first Coordinator, whichever screen adds it (bulk upload included)
create or replace function customer_salesmen_coordinator() returns trigger language plpgsql as $$
begin
  if new.coordinator_id is null then new.coordinator_id := (select coordinator_id from users where id = new.user_id); end if;
  return new;
end $$;
drop trigger if exists customer_salesmen_coordinator on customer_salesmen;
create trigger customer_salesmen_coordinator before insert on customer_salesmen for each row execute function customer_salesmen_coordinator();

insert into schema_migrations (name) values ('069_coordinator_sees_all.sql') on conflict do nothing;
