-- Excluir diferencias puntuales de los KPIs y métricas.
--
-- A veces una diferencia no es responsabilidad de la sucursal (un error de carga en una
-- auditoría, un problema del sistema). Se marca la línea y deja de contar en los KPIs, el
-- tablero, el informe mensual y trimestral, el dashboard e incidencias. Las pantallas operativas
-- (detalle del control, resumen de diferencias, ajustes) la siguen mostrando, marcada.
--
-- - Columnas nuevas en controles_inventario_detalle: excluida_metricas, excluida_motivo,
--   excluida_por, excluida_at.
-- - Permiso `inventario.excluir_diferencias` (superadmin y admin).
-- - Las funciones de informes que cuentan diferencias pasan a ignorar las líneas excluidas.
--
-- APLICAR EN SUPABASE (SQL Editor) ANTES de desplegar la app (la app ya filtra por la columna):
--   supabase/migrations/044_excluir_diferencias_de_metricas.sql

alter table controles_inventario_detalle
  add column if not exists excluida_metricas boolean not null default false,
  add column if not exists excluida_motivo text,
  add column if not exists excluida_por integer,
  add column if not exists excluida_at timestamptz;

comment on column controles_inventario_detalle.excluida_metricas is
  'true: la diferencia no cuenta en KPIs ni métricas (no es responsabilidad de la sucursal). Se sigue viendo en las pantallas operativas.';

create index if not exists idx_cid_excluida_metricas
  on controles_inventario_detalle(control_id)
  where excluida_metricas;

insert into app_permissions (codigo, nombre, descripcion, categoria, orden) values
  ('inventario.excluir_diferencias', 'Excluir diferencias de KPIs',
   'Marcar diferencias que no son responsabilidad de la sucursal para que no cuenten en KPIs y métricas',
   'inventario', 67)
on conflict (codigo) do update set
  nombre = excluded.nombre,
  descripcion = excluded.descripcion,
  categoria = excluded.categoria,
  orden = excluded.orden;

insert into app_role_permissions (role_id, permission_codigo)
select r.id, 'inventario.excluir_diferencias'
from app_roles r
where r.codigo in ('superadmin', 'admin')
on conflict do nothing;

-- ── Estadísticas del informe mensual (igual que 037, sin las líneas excluidas) ──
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
      and not d.excluida_metricas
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

-- ── Productos distintos con diferencia, por sucursal (igual que 037, sin excluidas) ──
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
    and not d.excluida_metricas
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

-- ── Incidencias (igual que 032, sin excluidas) ──
create or replace function public.admin_incidencias_productos(
  p_desde timestamptz,
  p_hasta timestamptz,
  p_sucursal integer default null,
  p_limite integer default 100
)
returns table (
  sucursal_id integer,
  producto_id_sistema text,
  descripcion text,
  presentacion text,
  laboratorio text,
  veces bigint,
  controles bigint,
  faltantes bigint,
  sobrantes bigint,
  dif_cajas numeric,
  dif_unidades numeric,
  primera timestamptz,
  ultima timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with lineas as (
    select
      ci.sucursal_id,
      btrim(d.producto_id_sistema) as producto_id_sistema,
      d.control_id,
      ci.fecha_fin,
      d.descripcion,
      d.presentacion,
      d.laboratorio,
      coalesce(d.stock_real_cajas, 0) - coalesce(d.stock_sist_cajas, 0) as dif_cajas,
      coalesce(d.stock_real_unidades, 0) - coalesce(d.stock_sist_unidades, 0) as dif_unidades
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
      and (p_sucursal is null or ci.sucursal_id = p_sucursal)
  )
  select
    l.sucursal_id,
    l.producto_id_sistema,
    (array_agg(l.descripcion order by l.fecha_fin desc))[1] as descripcion,
    (array_agg(l.presentacion order by l.fecha_fin desc))[1] as presentacion,
    (array_agg(l.laboratorio order by l.fecha_fin desc))[1] as laboratorio,
    count(*)::bigint as veces,
    count(distinct l.control_id)::bigint as controles,
    count(*) filter (
      where l.dif_cajas < 0 or (l.dif_cajas = 0 and l.dif_unidades < 0)
    )::bigint as faltantes,
    count(*) filter (
      where l.dif_cajas > 0 or (l.dif_cajas = 0 and l.dif_unidades > 0)
    )::bigint as sobrantes,
    sum(l.dif_cajas)::numeric as dif_cajas,
    sum(l.dif_unidades)::numeric as dif_unidades,
    min(l.fecha_fin) as primera,
    max(l.fecha_fin) as ultima
  from lineas l
  group by l.sucursal_id, l.producto_id_sistema
  order by count(*) desc, count(distinct l.control_id) desc
  limit greatest(1, least(coalesce(p_limite, 100), 500));
$$;
