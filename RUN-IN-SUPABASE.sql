-- 12 Dec: trade agreements (CEPA) — each agreement's tariff schedule, uploaded on Commercials → HS codes.
-- The duty for each HS code by year (Year 1 … Year 10); today's rate is worked out from the date the Year 1 rates apply.
-- Safe to run twice; only adds tables.
create table if not exists trade_agreements (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,                 -- e.g. UAE–India CEPA
  partner_country text not null,             -- ISO code, e.g. IN
  direction text not null default 'into_uae' check (direction in ('into_uae', 'from_uae')),
  in_force date,                             -- the agreement started
  year1_from date,                           -- the "Year 1" column applies from this date (Year 2 a year later…)
  categories jsonb not null default '{}',    -- category → meaning, from the file
  file_name text, codes int not null default 0,
  loaded_at timestamptz, loaded_by text
);
create table if not exists trade_agreement_rates (
  agreement_id uuid not null references trade_agreements(id) on delete cascade,
  code text not null,                        -- 8 digits
  description text, base text, category text,
  years text[] not null default '{}',        -- Year 1 … Year 10 as written (a number, or "Prohibited" / "Special goods")
  primary key (agreement_id, code)
);
create index if not exists trade_agreement_rates_code on trade_agreement_rates (code);
alter table trade_agreements enable row level security;
alter table trade_agreement_rates enable row level security;

insert into schema_migrations (name) values ('070_trade_agreements.sql') on conflict do nothing;
