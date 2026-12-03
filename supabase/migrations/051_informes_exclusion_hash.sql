-- Informes mensual y trimestral: la exclusión de productos baratos dejaba las funciones lentísimas.
--
-- La app manda ~32.000 productos a excluir (precio < 100 en el padrón, que vive en otra base).
-- Con `not exists (select 1 from excluidos e where e.pid = ...)` Postgres estima ~100 filas para
-- el `unnest` y recorre la lista entera por cada línea de detalle: ~38.000 líneas × 32.000 =
-- más de mil millones de comparaciones. Medido: 21 s por mes con la lista, 0,3 s sin ella.
-- Como el informe mensual pide 6 meses, la pantalla superaba el límite de 120 s y daba error; y
-- mientras corría, la CPU saturada hacía fallar por timeout las demás consultas del informe.
--
-- Cambio: la lista se materializa una vez y se excluye con `not in (subconsulta)`, que Postgres
-- resuelve con una tabla hash (una búsqueda por línea). El resultado es el mismo: es el mismo
-- filtro escrito de otra forma. `not in` con NULL descarta todo, por eso se filtran los vacíos.
--
-- Mismo contrato que la 044 (parámetros, columnas y permisos): la app no cambia.
--
-- APLICAR EN SUPABASE (SQL Editor):
--   supabase/migrations/051_informes_exclusion_hash.sql

-- ── Estadísticas del informe mensual ─────────────────────────────────────────
create or replace function public.admin_estadisticas_mensual_sucursal(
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
  with excluidos as materialized (
    select distinct btrim(x) as pid
    from unnest(p_excluir_productos) as x
    where x is not null and btrim(x) <> ''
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
      and not d.excluida_metricas
      and ci.fecha_fin is not null
      and ci.fecha_fin >= p_desde
      and ci.fecha_fin < p_hasta
      and btrim(d.producto_id_sistema) not in (select pid from excluidos)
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

-- ── Productos distintos con diferencia, por sucursal ─────────────────────────
create or replace function public.admin_productos_con_diferencia_por_sucursal(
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
  with excluidos as materialized (
    select distinct btrim(x) as pid
    from unnest(p_excluir_productos) as x
    where x is not null and btrim(x) <> ''
  )
  select
    ci.sucursal_id,
    count(distinct d.producto_id_sistema)::bigint as productos
  from controles_inventario_detalle d
  inner join controles_inventario ci on ci.id = d.control_id
  where ci.estado = 'cerrado'
    and coalesce(d.con_diferencias, 0) = 1
    and not d.excluida_metricas
    and ci.fecha_fin is not null
    and ci.fecha_fin >= p_desde
    and ci.fecha_fin <= p_hasta
    and d.producto_id_sistema is not null
    and btrim(d.producto_id_sistema) <> ''
    and btrim(d.producto_id_sistema) not in (select pid from excluidos)
    and (
      trim(coalesce(ci.origen, '')) = 'Auditoria'
      or lower(trim(coalesce(ci.tipo, ''))) in (
        'auditoria', 'ocasional_auditoria', 'auditoria_integral', 'auditoria_sorpresa'
      )
    ) = p_auditoria
  group by ci.sucursal_id;
$$;

-- Vencimientos cargados en el mes (CTE `vc`): filtra por fecha_registro, que no tenía índice.
create index if not exists idx_cvd_fecha_registro on controles_vencimientos_detalle(fecha_registro);
