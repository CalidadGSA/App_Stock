import { execute, query } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import { rangoUtcAjustesInventario } from '@/lib/inventario/ajustes-query-fecha';
import { NextRequest, NextResponse } from 'next/server';

/** GET /api/inventario/diferencias - lista diferencias no ajustadas para una sucursal y rango de fechas (solo admin) */
export async function GET(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const guard = await requirePermission('admin.ajustes');
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const sucursalIdParam = searchParams.get('sucursal_id');
  const desde = searchParams.get('desde');
  const hasta = searchParams.get('hasta');
  const origen = searchParams.get('origen'); // 'Sucursal' | 'Auditoria' | null

  if (!sucursalIdParam || !desde || !hasta) {
    return NextResponse.json(
      { error: 'sucursal_id, desde y hasta son requeridos' },
      { status: 400 }
    );
  }

  const sucursalId = parseInt(sucursalIdParam, 10);
  if (Number.isNaN(sucursalId)) {
    return NextResponse.json({ error: 'sucursal_id inválido' }, { status: 400 });
  }

  const { desdeIso, hastaIso } = rangoUtcAjustesInventario(desde, hasta);

  // Por fecha de cierre del control (controles cerrados tarde no reaparecen en días ya ajustados).
  const params: unknown[] = [sucursalId, desdeIso, hastaIso];
  let filtroOrigen = '';
  if (origen === 'Sucursal' || origen === 'Auditoria') {
    params.push(origen);
    filtroOrigen = ' and c.origen = $4';
  }

  let data: Array<Record<string, unknown>>;
  try {
    data = await query(
      `select d.id, d.producto_id_sistema, d.codigo_barras, d.descripcion, d.presentacion, d.laboratorio,
              d.stock_sist_cajas, d.stock_sist_unidades, d.stock_real_cajas, d.stock_real_unidades,
              d.con_diferencias, d.ajustado, d.fecha_registro,
              json_build_object(
                'fecha_inicio', c.fecha_inicio, 'fecha_fin', c.fecha_fin, 'sucursal_id', c.sucursal_id,
                'origen', c.origen, 'estado', c.estado
              ) as controles_inventario
         from controles_inventario_detalle d
         join controles_inventario c on c.id = d.control_id
        where c.sucursal_id = $1 and c.estado = 'cerrado' and c.fecha_fin is not null
          and c.fecha_fin >= $2::timestamptz and c.fecha_fin <= $3::timestamptz
          and d.con_diferencias = 1 and d.ajustado = 0${filtroOrigen}
        order by d.fecha_registro desc`,
      params
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  type Row = {
    fecha_registro?: string | null;
    controles_inventario?:
      | { fecha_fin?: string | null }
      | { fecha_fin?: string | null }[]
      | null;
  };

  const rows = [...(data as Row[])].sort((a, b) => {
    const ctrlA = Array.isArray(a.controles_inventario)
      ? a.controles_inventario[0]
      : a.controles_inventario;
    const ctrlB = Array.isArray(b.controles_inventario)
      ? b.controles_inventario[0]
      : b.controles_inventario;
    const ta = Date.parse(String(a.fecha_registro ?? ctrlA?.fecha_fin ?? '')) || 0;
    const tb = Date.parse(String(b.fecha_registro ?? ctrlB?.fecha_fin ?? '')) || 0;
    return tb - ta;
  });

  return NextResponse.json({ data: rows });
}

/** DELETE /api/inventario/diferencias?id=detalle_id - marcar una diferencia como descartada (no exportar) */
export async function DELETE(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const guard = await requirePermission('admin.ajustes');
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const detalleId = searchParams.get('id');
  if (!detalleId) {
    return NextResponse.json({ error: 'id requerido' }, { status: 400 });
  }

  // En lugar de borrar la fila, la marcamos como ajustada (para que deje de aparecer en
  // ajustes) y con estado 'descartado' para dejar registro de que no fue realmente
  // exportada/corregida (no debe habilitar la línea para una futura auditoría).
  try {
    await execute(
      `update controles_inventario_detalle set ajustado = 1, estado = 'descartado' where id = $1::uuid`,
      [detalleId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}

