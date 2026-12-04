-- 4 Dec: origin charges as their own block; the options the person picked to send with this version of the quotation — the same set is used for the preview,
-- the download, the print copy and the emailed PDF. Safe to run twice; adds columns only.
alter table quotations add column if not exists pick_options uuid[];
alter table quotations add column if not exists pick_version int;
-- 4 Dec: a quotation line can also be an origin charge (shown in its own block, in the agent's currency)
alter table quotation_lines drop constraint if exists quotation_lines_section_chk;
alter table quotation_lines add constraint quotation_lines_section_chk check (section in ('freight', 'local', 'origin'));
insert into schema_migrations (name) values ('056_quote_pick.sql') on conflict do nothing;
