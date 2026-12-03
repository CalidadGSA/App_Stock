-- Registro de informes publicados (subidos a SharePoint y enviados por correo a la sucursal).
--
-- Una fila por cada vez que se genera y publica un informe, con el resultado de cada paso: si la
-- subida o el correo fallan queda el error para reintentar o revisar. El archivo no se guarda acá:
-- queda en SharePoint (`sharepoint_url`).
--
-- `tipo` hoy es 'auditoria'; queda abierto para otros informes.
--
-- Se puede aplicar después del deploy: si la tabla no existe, la publicación funciona igual y solo
-- no queda registrada.
--   supabase/migrations/047_informes_publicados.sql

create table if not exists informes_publicados (
  id uuid primary key default gen_random_uuid(),
  tipo text not null,
  sucursal_id integer not null,
  fecha_informe date not null,
  -- Mes auditado (YYYY-MM): la carpeta de SharePoint. Puede ser anterior a fecha_informe.
  periodo text not null,
  archivo_nombre text not null,
  archivo_bytes integer,
  sharepoint_url text,
  sharepoint_ruta text,
  sharepoint_error text,
  correo_para text[] not null default '{}',
  correo_enviado boolean not null default false,
  correo_error text,
  generado_por integer,
  created_at timestamptz not null default now()
);

comment on table informes_publicados is
  'Informes generados en la app y publicados en SharePoint / enviados por correo a la sucursal.';

create index if not exists idx_informes_publicados_sucursal_fecha
  on informes_publicados(sucursal_id, fecha_informe desc);

create index if not exists idx_informes_publicados_periodo
  on informes_publicados(tipo, sucursal_id, periodo);

alter table informes_publicados enable row level security;
