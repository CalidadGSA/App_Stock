-- Las métricas de diferencias de los informes dejan afuera los productos baratos.
--
-- La app manda la lista de productos a excluir (precio actual < 100 en padron_final, que vive
-- en otra base y por eso no se puede consultar desde acá) en `p_excluir_productos`. Solo se
-- excluyen de lo que mide diferencias: los productos inventariados se siguen contando todos.
--
-- El parámetro tiene default, así que llamarlas sin él da lo mismo que antes. Mientras esta
-- migración no esté aplicada, la app reintenta sin el parámetro (sin excluir) y lo avisa en el log.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/037_metricas_diferencias_excluir_productos.sql

-- ── Estadísticas del informe mensual ─────────────────────────────────────────
drop function if exists public.admin_estadisticas_mensual_sucursal(timestamptz, timestamptz);

create function public.admin_estadisticas_mensual_sucursal(
  p_desde timestamptz,
  p_hasta timestamptz,
  p_excluir_productos text[] default '{}'
)
returns table (
  sucursal_id integer,
  nombrefantasia text,
  productos_inventariados bigint,
  vencidos_cargados bigint,
  vencidos_costo numeric,
  vencidos_vendidas_unidades numeric,
  inventario_lineas_con_diferencia bigint
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '90s'
as $$
  with excluidos as (
    select distinct btrim(x) as pid from unnest(p_excluir_productos) as x
  ),
  vc as (
    select cv.sucursal_id as sid, count(*)::bigint as n
    from controles_vencimientos_detalle d
    inner join controles_vencimientos cv on cv.id = d.control_id
    where coalesce(d.eliminado, 0) = 0
      and d.fecha_registro >= p_desde
      and d.fecha_registro < p_hasta
    group by cv.sucursal_id
  ),
  vv as (
    select v.sucursal_id as sid, coalesce(sum(v.cantidad_vendida), 0)::numeric as u
    from vencimientos_detalle_ventas v
    where v.created_at >= p_desde
      and v.created_at < p_hasta
    group by v.sucursal_id
  ),
  inv as (
    select ci.sucursal_id as sid, count(*)::bigint as n
    from controles_inventario_detalle d
    inner join controles_inventario ci on ci.id = d.control_id
    where ci.estado = 'cerrado'
      and coalesce(d.con_diferencias, 0) = 1
      and ci.fecha_fin is not null
      and ci.fecha_fin >= p_desde
      and ci.fecha_fin < p_hasta
      and not exists (select 1 from excluidos e where e.pid = btrim(d.producto_id_sistema))
    group by ci.sucursal_id
  ),
  inv_prod as (
    select ci.sucursal_id as sid, count(distinct d.producto_id_sistema)::bigint as n
    from controles_inventario_detalle d
    inner join controles_inventario ci on ci.id = d.control_id
    where ci.estado = 'cerrado'
      and ci.fecha_fin is not null
      and ci.fecha_fin >= p_desde
      and ci.fecha_fin < p_hasta
    group by ci.sucursal_id
  )
  select
    s.sucursal as sucursal_id,
    coalesce(nullif(trim(s.nombrefantasia::text), ''), 'Sin nombre'::text) as nombrefantasia,
    coalesce(ip.n, 0::bigint) as productos_inventariados,
    coalesce(vc.n, 0::bigint),
    0::numeric,
    coalesce(vv.u, 0::numeric),
    coalesce(inv.n, 0::bigint)
  from sucursales s
  left join inv_prod ip on ip.sid = s.sucursal
  left join vc on vc.sid = s.sucursal
  left join vv on vv.sid = s.sucursal
  left join inv on inv.sid = s.sucursal
  order by s.nombrefantasia asc nulls last;
$$;

comment on function public.admin_estadisticas_mensual_sucursal(timestamptz, timestamptz, text[]) is
  'Agregados por sucursal: inventariados, vencidos cargados (registro), vendidas y líneas con diferencia (sin p_excluir_productos). vencidos_costo queda en 0: lo calcula la app con costos de onze_center.';

grant execute on function public.admin_estadisticas_mensual_sucursal(timestamptz, timestamptz, text[])
  to service_role, authenticated;

-- ── Productos distintos con diferencia, por sucursal ──────────────────────────
drop function if exists public.admin_productos_con_diferencia_por_sucursal(timestamptz, timestamptz, boolean);

create function public.admin_productos_con_diferencia_por_sucursal(
  p_desde timestamptz,
  p_hasta timestamptz,
  p_auditoria boolean default false,
  p_excluir_productos text[] default '{}'
)
returns table (
  sucursal_id integer,
  productos bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with excluidos as (
    select distinct btrim(x) as pid from unnest(p_excluir_productos) as x
  )
  select
    ci.sucursal_id,
    count(distinct d.producto_id_sistema)::bigint as productos
  from controles_inventario_detalle d
  inner join controles_inventario ci on ci.id = d.control_id
  where ci.estado = 'cerrado'
    and coalesce(d.con_diferencias, 0) = 1
    and ci.fecha_fin is not null
    and ci.fecha_fin >= p_desde
    and ci.fecha_fin <= p_hasta
    and d.producto_id_sistema is not null
    and btrim(d.producto_id_sistema) <> ''
    and not exists (select 1 from excluidos e where e.pid = btrim(d.producto_id_sistema))
    and (
      trim(coalesce(ci.origen, '')) = 'Auditoria'
      or lower(trim(coalesce(ci.tipo, ''))) in (
        'auditoria', 'ocasional_auditoria', 'auditoria_integral', 'auditoria_sorpresa'
      )
    ) = p_auditoria
  group by ci.sucursal_id;
$$;

grant execute on function public.admin_productos_con_diferencia_por_sucursal(timestamptz, timestamptz, boolean, text[])
  to authenticated, service_role;
