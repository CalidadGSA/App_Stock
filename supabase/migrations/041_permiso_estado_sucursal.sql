-- Vista «Estado» de la sucursal: envíos interfarmacia sin recibir, vales pendientes de entrega
-- (antes estaban en KPIs mensuales) y quiebres de stock.
--
-- Permiso `estado.sucursal` para los mismos roles que ven KPIs mensuales: superadmin, admin y
-- responsable de sucursal. Además se le da a cualquier rol que hoy tenga `kpis.mensuales`, para
-- que nadie pierda la vista de los pendientes de entrega.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/041_permiso_estado_sucursal.sql

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('estado.sucursal', 'Estado de la sucursal',
   'Envíos interfarmacia sin recibir, vales pendientes de entrega y quiebres de stock', 'general', 13)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'estado.sucursal'
from app_roles r
where r.codigo in ('superadmin', 'admin', 'responsable_de_sucursal')
on conflict do nothing;

insert into app_role_permissions (role_id, permission_codigo)
select rp.role_id, 'estado.sucursal'
from app_role_permissions rp
where rp.permission_codigo = 'kpis.mensuales'
on conflict do nothing;
