-- Descartar facturas cargadas con diferencia (vista «Estado»).
--
-- A veces está bien cargar una compra con diferencia entre lo facturado y lo recibido. La factura
-- se marca como descartada (con motivo, quién y cuándo) y deja de contar en «Facturas cargadas con
-- diferencia». Se puede restaurar (se borra la fila).
--
-- `clave` identifica el comprobante en el ERP: '<origen>-<sucursal ERP>-<IDComprobante>', con
-- origen 'onze' (sucursales, onze_center) o 'plexdr' (Droguería Marrone, sucursal ERP 901).
--
-- Permiso `estado.descartar_cargadas_diferencia`: superadmin, admin y responsable de sucursal
-- (el responsable solo puede descartar las de su sucursal; lo controla la app).
--
-- APLICAR EN SUPABASE (SQL Editor) ANTES de desplegar la app:
--   supabase/migrations/045_descartar_facturas_cargadas_con_diferencia.sql

create table if not exists facturas_carga_descartadas (
  clave text primary key check (clave ~ '^(onze|plexdr)-[0-9]+-[0-9]+$'),
  sucursal_id integer not null,
  comprobante text,
  motivo text not null check (length(btrim(motivo)) >= 3),
  descartada_por integer,
  descartada_at timestamptz not null default now()
);

comment on table facturas_carga_descartadas is
  'Facturas cargadas con diferencia que se dieron por buenas: no cuentan en la vista Estado.';

create index if not exists idx_fcd_sucursal on facturas_carga_descartadas(sucursal_id);

alter table facturas_carga_descartadas enable row level security;

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('estado.descartar_cargadas_diferencia', 'Descartar facturas cargadas con diferencia',
   'Dar por buena una factura cargada con diferencia para que no cuente en la vista Estado', 'general', 14)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'estado.descartar_cargadas_diferencia'
from app_roles r
where r.codigo in ('superadmin', 'admin', 'responsable_de_sucursal')
on conflict do nothing;
