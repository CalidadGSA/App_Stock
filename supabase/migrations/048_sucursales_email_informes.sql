-- Correo al que se envían los informes de cada sucursal (Administración → Correos de sucursales).
--
-- Columna propia porque `sucursales.email` la pisa la sincronización con el ERP. Si está vacía,
-- el informe va al `email` del ERP. Admite varias direcciones separadas por coma.
--
-- Permiso `admin.correos_sucursales` para superadmin y admin.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/048_sucursales_email_informes.sql

alter table sucursales add column if not exists email_informes text;

comment on column sucursales.email_informes is
  'Correo(s) para enviar los informes a la sucursal, separados por coma. Vacío: se usa email (ERP).';

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('admin.correos_sucursales', 'Correos de sucursales',
   'Cargar a qué correo se envían los informes de cada sucursal', 'administracion', 248)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'admin.correos_sucursales'
from app_roles r
where r.codigo in ('superadmin', 'admin')
on conflict do nothing;
