import { NextRequest, NextResponse } from 'next/server';
import { embed, query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const operador = await getOperadorSession();
  if (!operador) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) {
    return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  }

  const { id: devolucionId } = await context.params;

  // Verificamos que la devolución pertenezca a la sucursal actual
  let cab: { sucursal_id: number } | null;
  try {
    cab = await queryOne<{ sucursal_id: number }>(
      `select v.id, v.fecha, v.sucursal_id, v.usuario_id,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'v.sucursal_id')},
              ${embed('operadores', ['nombrecompleto'], 'idoperador', 'v.usuario_id')}
         from devoluciones_vencimientos v
        where v.id = $1::uuid`,
      [devolucionId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!cab) {
    return NextResponse.json({ error: 'Devolución no encontrada' }, { status: 404 });
  }

  if (String(cab.sucursal_id) !== String(sucursalId)) {
    return NextResponse.json({ error: 'Sin acceso a esta devolución' }, { status: 403 });
  }

  let detalles: Record<string, unknown>[];
  try {
    detalles = await query(
      `select id, devolucion_id, detalle_vencimiento_id, control_id, producto_id_sistema, codigo_barras,
              descripcion, presentacion, laboratorio, fecha_vencimiento, cantidad, cantidad_unidades,
              categoria_macro, accion_observacion
         from devoluciones_vencimientos_detalle
        where devolucion_id = $1::uuid
        order by fecha_vencimiento, id`,
      [devolucionId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  return NextResponse.json({
    data: {
      cabecera: cab,
      detalles,
    },
  });
}
