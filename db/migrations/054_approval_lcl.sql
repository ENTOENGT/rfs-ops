-- 054 (4 Dec, commit 5 part A) — LCL Management for the LCL team only. Safe to run twice; nothing is deleted.

-- 1. LCL Team Leader and LCL Manager roles in the LCL department (the LCL Team role stays as it is).
insert into roles (code, name, description, is_system, side, is_manager, department_id)
  select x.code, x.name, x.descr, true, 'operations', x.mgr, d.id
  from (values ('lcl_team_leader', 'LCL Team Leader', 'Leads the LCL team: everything in LCL Management, and adds people to the LCL team.', false),
               ('lcl_manager', 'LCL Manager', 'Manages LCL Management and the LCL team.', true)) x(code, name, descr, mgr)
  join departments d on d.code = 'lcl'
on conflict (code) do nothing;
insert into role_permissions (role_id, permission_code)
  select r.id, p from roles r, unnest(array['lcl.view', 'lcl.manage', 'lcl.receive', 'lcl.stuff']) p where r.code in ('lcl_team', 'lcl_team_leader', 'lcl_manager')
on conflict do nothing;
insert into role_permissions (role_id, permission_code)
  select r.id, p from roles r, unnest(array['users.manage_department', 'roles.manage_department']) p where r.code in ('lcl_team_leader', 'lcl_manager')
on conflict do nothing;

-- 2. No other department sees LCL Management: the LCL rights are taken off every role that is not an LCL role.
--    (People who must work in LCL are added to the LCL team by the administrator.)
delete from role_permissions rp using roles r
 where rp.role_id = r.id and rp.permission_code like 'lcl.%' and r.code not in ('lcl_team', 'lcl_team_leader', 'lcl_manager');

insert into schema_migrations (name) values ('054_approval_lcl.sql') on conflict do nothing;
