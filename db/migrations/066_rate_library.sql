-- 9 Dec: the agent rate library — every agent rate received, by port (POL → POD), across all enquiries.
-- Given to nobody by default: the Super Admin ticks it for the chosen users (Users → the user → extra rights).
-- Safe to run twice; only adds one permission.
insert into permissions (code, module, name, sensitivity, action) values
  ('rates.library', 'Rates', 'Agent rate library: see every agent rate by port, across all enquiries', 'cost', 'view')
on conflict (code) do nothing;

insert into schema_migrations (name) values ('066_rate_library.sql') on conflict do nothing;
