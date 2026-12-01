-- 053 (1 Dec, commit 4 part 5) — Commercials and Documentation are departments of their own (not under Operations);
-- the general "Operations (general)" team is switched off when nobody is in it. Safe to run twice; nothing is deleted.

-- 1. Two new sides.
alter table departments drop constraint if exists departments_side_chk;
alter table departments add constraint departments_side_chk check (side in ('admin', 'operations', 'commercial', 'documentation', 'transport', 'messenger', 'finance', 'pro', 'warehouse'));
alter table roles drop constraint if exists roles_side_chk;
alter table roles add constraint roles_side_chk check (side is null or side in ('admin', 'operations', 'commercial', 'documentation', 'transport', 'messenger', 'finance', 'pro', 'warehouse'));

-- 2. Commercials: the department and its roles (Salesman, Coordinator, Agent Coordinator, Commercials Manager).
update departments set side = 'commercial' where code = 'commercial';
update roles set side = 'commercial' where code in ('sales', 'coordinator', 'agent_coordinator', 'commercials_manager');

-- 3. Documentation: the department (renamed "Documentation") and its roles; its divisions are Import / Export / Land Handler and PRO.
update departments set side = 'documentation', name = 'Documentation' where code = 'documentations';
update roles set side = 'documentation' where code in ('documentation_manager', 'documentation_executive', 'pro_officer');

-- 4. "Operations (general)": only the catch-all for shipments no team covers. With nobody in it, it is switched off and those
--    shipments go to the Sea / Air / Land teams (courier → Air). With people still in it, nothing changes — move them, then
--    switch it off under Settings → Departments.
do $$
declare g uuid := (select id from departments where code = 'operations');
begin
  if g is not null and not exists (select 1 from users where department_id = g and is_active and deleted_at is null) then
    insert into handover_routes (direction, mode, department_id)
      select x.dir, x.mode, d.id from (values ('import', 'courier', 'air_import'), ('export', 'courier', 'air_export')) x(dir, mode, dept)
      join departments d on d.code = x.dept on conflict do nothing;
    update handover_routes set department_id = (select id from departments where code = 'sea_import') where department_id = g and direction = 'import' and mode is null;
    update handover_routes set department_id = (select id from departments where code = 'sea_export') where department_id = g and direction = 'export' and mode is null;
    update handover_routes set department_id = (select id from departments where code = 'land_import') where department_id = g and direction = 'domestic' and mode is null;
    update departments set is_active = false where id = g;
  end if;
end $$;

insert into schema_migrations (name) values ('053_departments_own.sql') on conflict do nothing;
