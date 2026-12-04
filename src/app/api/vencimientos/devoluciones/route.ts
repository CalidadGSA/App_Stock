import { NextRequest, NextResponse } from 'next/server';
import { embed, query } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/** Cabecera de devolución con sus joins (`sucursales`, `operadores`). */
type DevolucionCabeceraJoin = {
  id?: string;
  fecha?: string;
  sucursal_id?: number;
  usuario_id?: number;
  sucursales?: { nombrefantasia?: string | null } | null;
  operadores?: { nombrecompleto?: string | null } | null;
};

type DevolucionRow = {
  id: string;
  fecha: string;
  sucursal_id: number;
  usuario_id: number;
  // datos opcionales para mostrar en la UI
  sucursales?: {
    nombrefantasia?: string | null;
  } | null;
  operadores?: {
    nombrecompleto?: string | null;
  } | null;
  categoria_macro?: string | null;
  /** Líneas de detalle de la devolución (para resumen de observaciones en el listado). */
  lineas_detalle?: number;
  lineas_con_observacion?: number;
};

const COLUMNAS_CABECERA = `v.id, v.fecha, v.sucursal_id, v.usuario_id,
  ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'v.sucursal_id')},
  ${embed('operadores', ['nombrecompleto'], 'idoperador', 'v.usuario_id')}`;

async function adjuntarResumenObservaciones(items: DevolucionRow[]): Promise<DevolucionRow[]> {
  if (items.length === 0) return items;
  const ids = items.map((i) => i.id);
  let dets: Array<{ devolucion_id: string; accion_observacion: string | null }>;
  try {
    dets = await query(
      'select devolucion_id, accion_observacion from devoluciones_vencimientos_detalle where devolucion_id = any($1::uuid[])',
      [ids]
    );
  } catch (error) {
    console.error('adjuntarResumenObservaciones', error);
    return items;
  }

  const stats = new Map<string, { total: number; conObs: number }>();
  for (const r of dets) {
    const did = String(r.devolucion_id);
    const s = stats.get(did) ?? { total: 0, conObs: 0 };
    s.total++;
    if (String(r.accion_observacion ?? '').trim()) s.conObs++;
    stats.set(did, s);
  }

  return items.map((i) => {
    const s = stats.get(i.id);
    return {
      ...i,
      lineas_detalle: s?.total ?? 0,
      lineas_con_observacion: s?.conObs ?? 0,
    };
  });
}

export async function GET(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) {
    return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const desde = searchParams.get('desde') || undefined;
  const hasta = searchParams.get('hasta') || undefined;
  const categoriaMacro = searchParams.get('categoria_macro') || undefined;

  const params: unknown[] = [parseInt(sucursalId, 10)];
  const filtros = ['v.sucursal_id = $1'];
  if (desde) {
    params.push(desde);
    filtros.push(`v.fecha >= $${params.length}::timestamptz`);
  }
  if (hasta) {
    params.push(hasta);
    filtros.push(`v.fecha <= $${params.length}::timestamptz`);
  }

  // Si se filtra por categoría, usamos la tabla de detalle y deduplicamos en memoria
  if (categoriaMacro) {
    params.push(categoriaMacro);
    let rows: Array<DevolucionCabeceraJoin & { categoria_macro: string | null }>;
    try {
      rows = await query(
        `select d.categoria_macro, ${COLUMNAS_CABECERA}
           from devoluciones_vencimientos_detalle d
           join devoluciones_vencimientos v on v.id = d.devolucion_id
          where ${filtros.join(' and ')} and d.categoria_macro = $${params.length}`,
        params
      );
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }

    const mapa = new Map<string, DevolucionRow>();

    for (const r of rows) {
      if (!r.id) continue;
      const id = r.id;
      if (!mapa.has(id)) {
        mapa.set(id, {
          id,
          fecha: String(r.fecha ?? ''),
          sucursal_id: Number(r.sucursal_id ?? 0),
          usuario_id: Number(r.usuario_id ?? 0),
          sucursales: r.sucursales ?? null,
          operadores: r.operadores ?? null,
          categoria_macro: r.categoria_macro ?? null,
        });
      }
    }

    const enriched = await adjuntarResumenObservaciones(Array.from(mapa.values()));
    return NextResponse.json({
      data: enriched,
    });
  }

  // Sin filtro de categoría: listamos directamente las devoluciones
  let data: DevolucionCabeceraJoin[];
  try {
    data = await query<DevolucionCabeceraJoin>(
      `select ${COLUMNAS_CABECERA}
         from devoluciones_vencimientos v
        where ${filtros.join(' and ')}
        order by v.fecha desc, v.id`,
      params
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const items: DevolucionRow[] = data.map((r) => ({
    id: String(r.id ?? ''),
    fecha: String(r.fecha ?? ''),
    sucursal_id: Number(r.sucursal_id ?? 0),
    usuario_id: Number(r.usuario_id ?? 0),
    sucursales: r.sucursales ?? null,
    operadores: r.operadores ?? null,
    categoria_macro: null, // solo se completa cuando se filtra por categoría
  }));

  const enriched = await adjuntarResumenObservaciones(items);
  return NextResponse.json({
    data: enriched,
  });
}
