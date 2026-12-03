-- El cierre de un inventario diario suma la vuelta al producto aunque haya cambiado de
-- categoría macro mientras el inventario estaba abierto.
--
-- Antes, `incrementar_veces_inventariado` buscaba el producto con la categoría del inventario
-- (sucursal + categoría + trimestre + producto). Si el producto se había reclasificado en el
-- medio (p. ej. de Farma a Bienestar al pasar a `categoriastock`), no lo encontraba y la vuelta
-- se perdía: el producto volvía a quedar pendiente y se contaba dos veces. Por eso la
-- reclasificación (035) dejaba quietos los productos que estaban en un inventario abierto.
--
-- Ahora se busca por sucursal + trimestre + producto, que identifica una sola fila (la base no
-- repite un producto en dos categorías de la misma sucursal). Si algún día hubiera dos, se
-- prefiere la de la categoría del inventario, como antes.
--
-- Con eso la reclasificación ya no necesita retener nada: 035 se reemplaza por una versión que
-- mueve también los productos que están en inventarios abiertos.
--
-- No requiere deploy: la app llama a las mismas funciones con los mismos parámetros.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/036_incrementar_veces_sin_depender_de_macro.sql

create or replace function public.incrementar_veces_inventariado(
  p_sucursal_id     integer,
  p_categoria_macro text,
  p_trimestre       text,
  p_id_productos    bigint[]
)
returns void
language sql
security definer
set search_path = public
as $$
  update base_productos b
  set vecesinventariado = b.vecesinventariado + 1
  where b.idsucursal = p_sucursal_id
    and b.trimestre = p_trimestre
    and b.idproducto = any(p_id_productos)
    and (
      lower(b.categoriamacro) = lower(p_categoria_macro)
      or not exists (
        select 1
        from base_productos o
        where o.idsucursal = b.idsucursal
          and o.trimestre = b.trimestre
          and o.idproducto = b.idproducto
          and lower(o.categoriamacro) = lower(p_categoria_macro)
      )
    );
$$;

create or replace function public.reclasificar_base_productos(
  p_trimestre  text,
  p_idsucursal integer,
  p_filas      jsonb  -- [{ "idproducto": 123, "categoriamacro": "Farma", "orden": 1 }, ...]
)
returns jsonb
language plpgsql
as $$
declare
  v_actualizadas integer;
begin
  -- Dos corridas a la vez sobre la misma sucursal se esperan entre sí.
  perform pg_advisory_xact_lock(hashtext('reclasificar_base_productos'), p_idsucursal);

  update base_productos b
  set categoriamacro = f.categoriamacro,
      orden          = f.orden
  from jsonb_to_recordset(p_filas) as f(idproducto bigint, categoriamacro text, orden integer)
  where b.trimestre = p_trimestre
    and b.idsucursal = p_idsucursal
    and b.idproducto = f.idproducto
    and (b.categoriamacro is distinct from f.categoriamacro or b.orden is distinct from f.orden);
  get diagnostics v_actualizadas = row_count;

  return jsonb_build_object('actualizadas', v_actualizadas, 'salteadas', 0);
end;
$$;

-- Ya no se usa: la droguería sigue clasificada por proveedormarrone y no se reclasifica.
drop function if exists public.reclasificar_base_productos_drogueria(text, jsonb);
