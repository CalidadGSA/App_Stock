-- Inventario por laboratorio: un control que trae todos los productos activos de Farma de un
-- laboratorio, ordenados alfabéticamente, para controlar su stock hasta donde se quiera.
--
-- - Tipo nuevo `laboratorio` en controles_inventario.
-- - Permiso `inventario.laboratorio` (superadmin y admin).
--
-- Se puede cerrar sin terminar: al cerrar se quitan las líneas no contadas, así solo cuenta lo
-- inventariado. Tiene origen 'Auditoria': sus diferencias cuentan como de auditoría en los KPIs
-- y no vuelven a aparecer en las auditorías de stock. No cuenta para el avance de los
-- inventarios diarios (no suma vecesinventariado: eso lo hace solo el cierre de los diarios).
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/040_inventario_por_laboratorio.sql

alter table controles_inventario
  drop constraint if exists controles_inventario_tipo_check;

alter table controles_inventario
  add constraint controles_inventario_tipo_check
  check (
    tipo in (
      'diario',
      'ocasional_sucursal',
      'ocasional_auditoria',
      'auditoria',
      'auditoria_integral',
      'laboratorio'
    )
  );

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('inventario.laboratorio', 'Inventario por laboratorio',
   'Abrir un inventario con todos los productos activos de Farma de un laboratorio', 'inventario', 45)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'inventario.laboratorio'
from app_roles r
where r.codigo in ('superadmin', 'admin')
on conflict do nothing;
