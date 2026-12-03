-- Vista «Generar informe»: informe de auditoría de stock y cumplimiento de procedimientos de la
-- sucursal (el Word «Auditoría de Stock y Cumplimiento de Procedimientos»), con puntaje, en PDF.
--
-- Permiso `inventario.informe_auditoria` para superadmin y admin, y para cualquier rol que hoy
-- tenga `inventario.auditoria` (los que hacen las auditorías).
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/042_permiso_informe_auditoria.sql

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('inventario.informe_auditoria', 'Generar informe de auditoría',
   'Informe de auditoría de stock y cumplimiento de procedimientos de la sucursal, con puntaje, en PDF',
   'inventario', 42)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'inventario.informe_auditoria'
from app_roles r
where r.codigo in ('superadmin', 'admin')
on conflict do nothing;

insert into app_role_permissions (role_id, permission_codigo)
select rp.role_id, 'inventario.informe_auditoria'
from app_role_permissions rp
where rp.permission_codigo = 'inventario.auditoria'
on conflict do nothing;

-- Operadores a los que se les sumó la auditoría a mano (por encima de su rol): también el informe.
insert into operador_permisos (idoperador, permission_codigo, concedido, motivo)
select op.idoperador, 'inventario.informe_auditoria', true, 'Migración 042: tiene inventario.auditoria'
from operador_permisos op
where op.permission_codigo = 'inventario.auditoria' and op.concedido = true
on conflict do nothing;
