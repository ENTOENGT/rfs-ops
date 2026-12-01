-- 049 (1 Dec, commit 4 part 1) — quotation approval rules, negotiation. Safe to run twice; nothing is removed.

-- 1. Point 1: the Salesman approves only a margin below 5% or a total above AED 100,000 (changeable in Settings).
insert into settings (key, value) values ('quote_salesman_margin_pct', '5'), ('quote_salesman_value_aed', '100000') on conflict (key) do nothing;

-- 2. Point 11: the rate we ask the vendor for, worked out from their own rate (not the customer's selling target).
alter table vendor_requests add column if not exists target_cost numeric(14,2);
alter table vendor_requests add column if not exists target_currency text;

insert into schema_migrations (name) values ('049_quotation_rules.sql') on conflict do nothing;
