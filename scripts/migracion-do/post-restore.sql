-- Ajustes de la base `gestionstock` en DigitalOcean, a correr como doadmin DESPUÉS de cada
-- restauración del dump de Supabase (copia inicial, ensayo y día del corte). Es idempotente.
--
--   psql -d gestionstock -v ON_ERROR_STOP=1 -f scripts/migracion-do/post-restore.sql
--
-- Requiere que exista el rol gestionstock_app (se crea una sola vez, con contraseña SCRAM).

-- 1) Zona horaria: Supabase usaba America/Argentina/Buenos_Aires; el cluster de DO viene en GMT.
alter database gestionstock set timezone to 'America/Argentina/Buenos_Aires';

-- 2) RLS: en Supabase 33 tablas lo tenían activado sin políticas (la app entraba con service_role,
--    que lo saltea). Acá la app entra con gestionstock_app, que no es dueño de las tablas: con RLS
--    activo leería cero filas sin error.
do $$
declare t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
  loop
    execute format('alter table public.%I disable row level security', t.relname);
  end loop;
end $$;

-- 3) Clave primaria de base_productos (en Supabase no tenía). Trimestre + sucursal + producto no
--    se repite; además reemplaza al índice (trimestre, idsucursal), que queda como prefijo de la PK.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conrelid = 'public.base_productos'::regclass and contype = 'p'
  ) then
    alter table public.base_productos
      add constraint base_productos_pkey primary key (trimestre, idsucursal, idproducto);
    drop index if exists public.idx_bp_trimestre_sucursal;
  end if;
end $$;

-- 4) Permisos del usuario de la app: solo esta base, solo el esquema public.
revoke all on database gestionstock from public;
grant connect, temporary on database gestionstock to gestionstock_app;
grant usage on schema public to gestionstock_app;
grant select, insert, update, delete on all tables in schema public to gestionstock_app;
grant usage, select, update on all sequences in schema public to gestionstock_app;
grant execute on all functions in schema public to gestionstock_app;
alter default privileges for role doadmin in schema public
  grant select, insert, update, delete on tables to gestionstock_app;
alter default privileges for role doadmin in schema public
  grant usage, select, update on sequences to gestionstock_app;
alter default privileges for role doadmin in schema public
  grant execute on functions to gestionstock_app;

analyze public.base_productos;
