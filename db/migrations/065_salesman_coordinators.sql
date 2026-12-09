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
