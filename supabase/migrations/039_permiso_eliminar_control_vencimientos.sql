-- Permiso para eliminar un control de vencimientos cargado por error (con todos sus productos).
--
-- Lo tiene el superadmin. El administrador NO lo trae por defecto: se le da a quien corresponda
-- desde la pantalla de operadores (permisos por operador, migración 034).
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/039_permiso_eliminar_control_vencimientos.sql

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('vencimientos.eliminar', 'Eliminar controles de vencimientos',
   'Borrar un control de vencimientos cargado por error, con todos sus productos', 'vencimientos', 135)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'vencimientos.eliminar'
from app_roles r
where r.codigo = 'superadmin'
on conflict do nothing;
