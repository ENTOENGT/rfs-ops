-- 7 Dec (point 3): the sizes the CRM checks cargo against — containers (FCL), loose cargo in a shared container (LCL) and aircraft
-- (AIR). Each row says where its figures come from and when they were last checked; people with Settings rights change them.
-- The starting rows are typical published values, marked NOT verified: check them against your carriers' own spec sheets and set
-- "verified on". Airline-specific rows are added by your team (nothing is assumed for an airline). Safe to run twice.
create table if not exists cargo_limits (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('container', 'lcl', 'air')),
  code text not null,                         -- 20GP, 40HC, LCL, LOWER_DECK, an airline + aircraft…
  name text not null,
  inner_length_cm numeric(8,1), inner_width_cm numeric(8,1), inner_height_cm numeric(8,1),
  door_width_cm numeric(8,1), door_height_cm numeric(8,1),
  capacity_cbm numeric(8,2), max_piece_kg numeric(10,1), max_payload_kg numeric(10,1),
  airline text,                               -- air only: empty = any airline (a general limit)
  source text, verified_on date, note text,
  is_active boolean not null default true,
  updated_by text, updated_at timestamptz not null default now()
);
create unique index if not exists cargo_limits_code_uq on cargo_limits (kind, code, coalesce(airline, ''));
alter table cargo_limits enable row level security;

insert into cargo_limits (kind, code, name, inner_length_cm, inner_width_cm, inner_height_cm, door_width_cm, door_height_cm, capacity_cbm, max_payload_kg, source, note) values
  ('container', '20GP', '20 ft standard (dry)', 590, 235, 239, 234, 228, 33.2, 28000, 'Typical ISO container values — not verified yet', 'Check against your shipping line''s spec sheet'),
  ('container', '40GP', '40 ft standard (dry)', 1203, 235, 239, 234, 228, 67.7, 26600, 'Typical ISO container values — not verified yet', 'Check against your shipping line''s spec sheet'),
  ('container', '40HC', '40 ft high cube', 1203, 235, 269, 234, 258, 76.4, 26500, 'Typical ISO container values — not verified yet', 'Check against your shipping line''s spec sheet'),
  ('container', '45HC', '45 ft high cube', 1356, 235, 269, 234, 258, 86.0, 27600, 'Typical ISO container values — not verified yet', 'Not every line or port takes 45 ft'),
  ('container', '20RF', '20 ft reefer', 545, 229, 225, 229, 226, 28.0, 27000, 'Typical ISO container values — not verified yet', 'Inside sizes vary by reefer unit'),
  ('container', '40RH', '40 ft reefer high cube', 1158, 229, 250, 229, 250, 66.5, 29000, 'Typical ISO container values — not verified yet', 'Inside sizes vary by reefer unit'),
  ('container', '20OT', '20 ft open top', 589, 234, 235, 234, 228, 32.5, 28000, 'Typical ISO container values — not verified yet', 'Taller cargo can stand out of the top (out of gauge)'),
  ('container', '40OT', '40 ft open top', 1203, 234, 235, 234, 228, 65.9, 26500, 'Typical ISO container values — not verified yet', 'Taller cargo can stand out of the top (out of gauge)')
on conflict do nothing;
insert into cargo_limits (kind, code, name, inner_length_cm, inner_width_cm, inner_height_cm, max_piece_kg, source, note) values
  ('lcl', 'LCL', 'Loose cargo in a shared container (CFS)', 580, 230, 220, 2000, 'RFS check values — set by your team', 'Bigger or heavier pieces need the CFS / line to confirm (special handling)')
on conflict do nothing;
insert into cargo_limits (kind, code, name, inner_length_cm, inner_width_cm, inner_height_cm, max_piece_kg, source, note) values
  ('air', 'LOWER_DECK', 'Lower deck of a wide-body passenger aircraft (general)', 300, 240, 160, 1000, 'General industry figure — not verified yet', 'Every airline and aircraft differs: confirm with the airline'),
  ('air', 'MAIN_DECK', 'Main deck of a freighter aircraft (general)', 600, 300, 300, 5000, 'General industry figure — not verified yet', 'Only on freighters; confirm with the airline')
on conflict do nothing;

-- the customer's own sizes as first received (an enquiry from an email), kept apart from corrections made later
alter table job_files add column if not exists cargo_original jsonb;

insert into schema_migrations (name) values ('060_cargo_limits.sql') on conflict do nothing;
