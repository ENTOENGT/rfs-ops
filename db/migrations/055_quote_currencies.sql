-- 4 Dec (points 9 and 10): a quotation line the customer sees in another currency (local charges in AED, freight in USD),
-- whether the customer also sees one total in the quotation's currency, and which options went out with each email.
-- Safe to run twice; adds columns only.
alter table quotation_lines add column if not exists sell_currency text;
alter table quotation_lines add column if not exists sell_original numeric(14,2);
alter table quotation_lines add column if not exists sell_fx numeric(18,6);
alter table quotations add column if not exists show_consolidated boolean not null default true;
alter table quotations add column if not exists sent_options uuid[];
alter table quotations add column if not exists sent_version int;
insert into schema_migrations (name) values ('055_quote_currencies.sql') on conflict do nothing;
