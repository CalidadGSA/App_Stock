-- Motivo predefinido del inventario ocasional (Robo, Error de conteo, Error de facturación,
-- Error de carga, Mala entrega, Otro). La descripción libre sigue en `descripcion` (opcional;
-- obligatoria con «Otro»). Los ocasionales anteriores quedan con motivo NULL y su texto en
-- `descripcion`, como hasta ahora.
--
-- APLICAR EN SUPABASE (SQL Editor) ANTES de desplegar la app (sin aplicar, los ocasionales se
-- crean igual pero el motivo queda escrito al principio de la descripción):
--   supabase/migrations/050_motivo_inventario_ocasional.sql

alter table controles_inventario
  add column if not exists motivo text;

alter table controles_inventario
  drop constraint if exists chk_ci_motivo;

alter table controles_inventario
  add constraint chk_ci_motivo
  check (
    motivo is null
    or motivo in (
      'Robo',
      'Error de conteo',
      'Error de facturación',
      'Error de carga',
      'Mala entrega',
      'Otro'
    )
  );

create index if not exists idx_ci_motivo on controles_inventario(motivo) where motivo is not null;

comment on column controles_inventario.motivo is
  'Motivo predefinido del inventario ocasional. NULL en otros tipos y en ocasionales anteriores a la migración 050.';
