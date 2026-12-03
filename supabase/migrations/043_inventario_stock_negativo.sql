-- Inventario stock negativo: un control que trae hasta 50 productos activos con stock negativo
-- en la sucursal, de una categoría macro (Farma, Bienestar o Psicotrópicos), con las mismas reglas
-- de categoría que el inventario diario (`categoriastock`; la droguería, por `proveedormarrone`).
--
-- - Tipo nuevo `stock_negativo` en controles_inventario. Origen 'Sucursal': sus diferencias
--   cuentan como de sucursal. No suma al avance de los diarios (vecesinventariado).
-- - Se puede cerrar sin terminar: lo no contado se quita al cerrar.
-- - Permiso `inventario.stock_negativo` para todos los roles.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/043_inventario_stock_negativo.sql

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
      'laboratorio',
      'stock_negativo'
    )
  );

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('inventario.stock_negativo', 'Inventario stock negativo',
   'Abrir un inventario con hasta 50 productos activos con stock negativo de una categoría macro',
   'inventario', 35)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

-- Todos los roles.
insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'inventario.stock_negativo'
from app_roles r
on conflict do nothing;
