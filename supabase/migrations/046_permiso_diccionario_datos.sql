-- Diccionario de datos (Sistema → Diccionario de datos): de dónde sale cada indicador de los
-- informes y KPIs, con su definición y la consulta.
--
-- Permiso `sistema.diccionario_datos` para superadmin y admin.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/046_permiso_diccionario_datos.sql

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('sistema.diccionario_datos', 'Diccionario de datos',
   'Ver de dónde sale cada indicador de los informes y KPIs, con su definición y consulta', 'sistema', 320)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'sistema.diccionario_datos'
from app_roles r
where r.codigo in ('superadmin', 'admin')
on conflict do nothing;
