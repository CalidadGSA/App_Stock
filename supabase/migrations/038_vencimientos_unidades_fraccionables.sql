-- Unidades sueltas en los controles de vencimientos (productos fraccionables).
--
-- `cantidad` sigue siendo la cantidad de cajas (envases cerrados). `cantidad_unidades` son las
-- unidades sueltas de un envase abierto: se carga solo si el producto es fraccionable. Una línea
-- puede tener solo cajas, solo unidades o las dos.
--
-- Las devoluciones copian las unidades de la línea que se devuelve.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/038_vencimientos_unidades_fraccionables.sql

alter table controles_vencimientos_detalle
  add column if not exists cantidad_unidades integer not null default 0;

alter table devoluciones_vencimientos_detalle
  add column if not exists cantidad_unidades integer not null default 0;

comment on column controles_vencimientos_detalle.cantidad is
  'Cajas (envases cerrados). Las unidades sueltas van en cantidad_unidades.';
comment on column controles_vencimientos_detalle.cantidad_unidades is
  'Unidades sueltas de un envase abierto (solo productos fraccionables).';
comment on column devoluciones_vencimientos_detalle.cantidad_unidades is
  'Unidades sueltas devueltas (copiadas de controles_vencimientos_detalle).';
