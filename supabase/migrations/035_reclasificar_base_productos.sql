-- Reclasificación de la categoría macro de una base de productos ya generada.
--
-- Se usa para pasar un trimestre en curso a la clasificación por `padron_final.categoriastock`
-- sin regenerarlo (lo que perdería `vecesinventariado`). El script
-- scripts/reclasificar-base-categoriastock.ts calcula la categoría y el orden nuevos de cada
-- fila y llama a estas funciones: una vez por sucursal, para que cada sucursal cambie de una
-- sola vez y nunca quede a medias.
--
-- Un producto que está en un inventario abierto de la sucursal NO cambia de categoría: al
-- cerrar, `incrementar_veces_inventariado` lo busca con la categoría del inventario y no lo
-- encontraría. Queda como estaba y se mueve al volver a correr el script cuando se cierre.
-- (La droguería no tiene ese problema: su base no lleva la categoría en la clave.)
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/035_reclasificar_base_productos.sql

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
  v_salteadas    integer;
begin
  -- Dos corridas a la vez sobre la misma sucursal se esperan entre sí.
  perform pg_advisory_xact_lock(hashtext('reclasificar_base_productos'), p_idsucursal);

  with filas as (
    select f.idproducto, f.categoriamacro, f.orden
    from jsonb_to_recordset(p_filas) as f(idproducto bigint, categoriamacro text, orden integer)
  ),
  en_inventario_abierto as (
    select distinct btrim(d.producto_id_sistema) as idproducto
    from controles_inventario c
    join controles_inventario_detalle d on d.control_id = c.id
    where c.estado = 'en_progreso'
      and c.sucursal_id = p_idsucursal
  )
  select count(*) into v_salteadas
  from filas f
  join base_productos b
    on b.trimestre = p_trimestre and b.idsucursal = p_idsucursal and b.idproducto = f.idproducto
  where lower(b.categoriamacro) <> lower(f.categoriamacro)
    and f.idproducto::text in (select idproducto from en_inventario_abierto);

  with filas as (
    select f.idproducto, f.categoriamacro, f.orden
    from jsonb_to_recordset(p_filas) as f(idproducto bigint, categoriamacro text, orden integer)
  ),
  en_inventario_abierto as (
    select distinct btrim(d.producto_id_sistema) as idproducto
    from controles_inventario c
    join controles_inventario_detalle d on d.control_id = c.id
    where c.estado = 'en_progreso'
      and c.sucursal_id = p_idsucursal
  )
  update base_productos b
  set categoriamacro = f.categoriamacro,
      orden          = f.orden
  from filas f
  where b.trimestre = p_trimestre
    and b.idsucursal = p_idsucursal
    and b.idproducto = f.idproducto
    and (b.categoriamacro is distinct from f.categoriamacro or b.orden is distinct from f.orden)
    and not (
      lower(b.categoriamacro) <> lower(f.categoriamacro)
      and f.idproducto::text in (select idproducto from en_inventario_abierto)
    );
  get diagnostics v_actualizadas = row_count;

  return jsonb_build_object('actualizadas', v_actualizadas, 'salteadas', v_salteadas);
end;
$$;

create or replace function public.reclasificar_base_productos_drogueria(
  p_trimestre text,
  p_filas     jsonb  -- [{ "idproducto": 123, "categoriamacro": "Farma", "orden": 1 }, ...]
)
returns jsonb
language plpgsql
as $$
declare
  v_actualizadas integer;
begin
  perform pg_advisory_xact_lock(hashtext('reclasificar_base_productos_drogueria'));

  update base_productos_drogueria b
  set categoriamacro = f.categoriamacro,
      orden          = f.orden
  from jsonb_to_recordset(p_filas) as f(idproducto bigint, categoriamacro text, orden integer)
  where b.trimestre = p_trimestre
    and b.idproducto = f.idproducto
    and (b.categoriamacro is distinct from f.categoriamacro or b.orden is distinct from f.orden);
  get diagnostics v_actualizadas = row_count;

  return jsonb_build_object('actualizadas', v_actualizadas, 'salteadas', 0);
end;
$$;

-- Solo el servidor (service_role): cambia la base de todo un trimestre.
revoke execute on function public.reclasificar_base_productos(text, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.reclasificar_base_productos_drogueria(text, jsonb) from public, anon, authenticated;
grant execute on function public.reclasificar_base_productos(text, integer, jsonb) to service_role;
grant execute on function public.reclasificar_base_productos_drogueria(text, jsonb) to service_role;
