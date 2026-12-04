import { query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { NextRequest, NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/**
 * GET ?control_id=&producto_id=&fechas=YYYY-MM-DD,YYYY-MM-DD
 * Indica si ya existe línea (mismo producto + fecha venc.) en otro control de la misma sucursal
 * y la cantidad total cargada por fecha.
 */
export async function GET(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalCookie = await getSucursalIdSesion();
  if (!sucursalCookie) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const { searchParams } = new URL(request.url);
  const controlId = searchParams.get('control_id') ?? '';
  const productoId = String(searchParams.get('producto_id') ?? '').trim();
  const fechasRaw = String(searchParams.get('fechas') ?? '').trim();
  if (!controlId || !productoId || !fechasRaw) {
    return NextResponse.json({ error: 'control_id, producto_id y fechas requeridos' }, { status: 400 });
  }

  const fechas = fechasRaw
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  if (fechas.length === 0) {
    return NextResponse.json({
      data: {
        duplicados_por_fecha: {} as Record<string, boolean>,
        cantidad_duplicada_por_fecha: {} as Record<string, number>,
      },
    });
  }

  let hits: Array<{ fecha_vencimiento: string | null; cantidad: number | null }>;
  try {
    const cab = await queryOne<{ sucursal_id: number }>(
      'select id, sucursal_id from controles_vencimientos where id = $1::uuid',
      [controlId]
    );
    if (!cab || String(cab.sucursal_id) !== String(sucursalCookie)) {
      return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
    }

    hits = await query(
      `select d.fecha_vencimiento, d.cantidad
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where d.producto_id_sistema = $1
          and d.fecha_vencimiento = any($2::date[])
          and d.control_id <> $3::uuid
          and c.sucursal_id = $4
          and d.eliminado = 0`,
      [productoId, fechas, controlId, parseInt(sucursalCookie, 10)]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const cantidad_duplicada_por_fecha: Record<string, number> = {};
  const duplicados_por_fecha: Record<string, boolean> = {};
  for (const f of fechas) {
    cantidad_duplicada_por_fecha[f] = 0;
    duplicados_por_fecha[f] = false;
  }

  for (const r of hits) {
    const fv = String(r.fecha_vencimiento ?? '');
    if (!(fv in cantidad_duplicada_por_fecha)) continue;
    const q = Number(r.cantidad ?? 0);
    if (!Number.isFinite(q) || q <= 0) continue;
    cantidad_duplicada_por_fecha[fv] += Math.round(q);
    duplicados_por_fecha[fv] = true;
  }

  return NextResponse.json({ data: { duplicados_por_fecha, cantidad_duplicada_por_fecha } });
}
