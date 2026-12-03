-- Quién corrigió una línea de inventario y cuándo (Revisar diferencias / Resumen de diferencias).
--
-- La fecha de conteo (`fecha_registro`) no se toca al editar: define en qué día y mes cuenta la línea
-- para el informe mensual, los KPIs y los filtros. Lo de la edición queda aparte en estas columnas.
-- El operador del conteo sigue siendo el del control (`controles_inventario.usuario_id`).
--
-- APLICAR EN SUPABASE (SQL Editor) ANTES de desplegar la app (sin aplicar, las ediciones se guardan
-- igual pero sin registrar quién ni cuándo):
--   supabase/migrations/049_detalle_inventario_editado.sql

alter table controles_inventario_detalle
  add column if not exists editado_por integer,
  add column if not exists editado_at timestamptz;

comment on column controles_inventario_detalle.editado_por is
  'Operador (operadores.idoperador) que corrigió la línea por última vez.';
comment on column controles_inventario_detalle.editado_at is
  'Momento de la última corrección de la línea. La fecha de conteo sigue en fecha_registro.';
