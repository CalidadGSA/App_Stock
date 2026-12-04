-- (Re)crea la base `gestionstock` en DigitalOcean, a correr como doadmin conectado a `defaultdb`
-- ANTES de restaurar el dump de Supabase. Borra la base existente: usar solo en copia/ensayo/corte.
--
--   psql -d defaultdb -v ON_ERROR_STOP=1 -f scripts/migracion-do/crear-base.sql
--   pg_restore -d gestionstock --no-owner --no-privileges -j4 supabase_public.dump
--   psql -d gestionstock -v ON_ERROR_STOP=1 -f scripts/migracion-do/post-restore.sql
--
-- Collation: Supabase usa el proveedor ICU con locale en-US; el default del cluster de DO es libc
-- en_US.UTF-8, que ordena distinto los textos con puntuación (p. ej. '_x' antes o después de 'nube').
-- Para que los ORDER BY por texto den lo mismo que hoy, la base se crea con ICU en-US.

drop database if exists gestionstock with (force);

create database gestionstock
  template template0
  encoding 'UTF8'
  locale_provider icu
  icu_locale 'en-US'
  locale 'en_US.UTF-8';
