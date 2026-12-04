import { execute, query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { NextRequest, NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/** POST { detalle_id, cantidad } — quita unidades por error de carga (no registra venta). */
export async function POST(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalCookie = await getSucursalIdSesion();
  if (!sucursalCookie) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  let body: { detalle_id?: string; cantidad?: number };
  try {
    body = (await request.json()) as { detalle_id?: string; cantidad?: number };
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }

  const detalleId = String(body.detalle_id ?? '').trim();
  const quitar = Number(body.cantidad);
  if (!detalleId || !Number.isFinite(quitar) || quitar <= 0) {
    return NextResponse.json({ error: 'detalle_id y cantidad válidos requeridos' }, { status: 400 });
  }

  let r: { control_id: string; cantidad: number | null; eliminado: number | null; sucursal_id: number } | null;
  try {
    r = await queryOne(
      `select d.id, d.control_id, d.cantidad, d.eliminado, c.sucursal_id
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where d.id = $1::uuid`,
      [detalleId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!r) return NextResponse.json({ error: 'Registro no encontrado' }, { status: 404 });

  if (String(r.sucursal_id) !== String(sucursalCookie)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (Number(r.eliminado ?? 0) === 1) {
    return NextResponse.json({ error: 'La línea ya está eliminada' }, { status: 400 });
  }

  const actual = Number(r.cantidad ?? 0);
  if (!Number.isFinite(actual) || actual <= 0) {
    return NextResponse.json({ error: 'Sin cantidad para reducir' }, { status: 400 });
  }
  if (quitar > actual) {
    return NextResponse.json(
      { error: `No podés quitar más de ${actual} unidades` },
      { status: 400 }
    );
  }

  const nuevo = actual - quitar;

  // Bloqueo optimista sobre `cantidad` (misma protección que marcar vendido).
  let actualizados: Array<{ id: string }>;
  try {
    actualizados = await query<{ id: string }>(
      nuevo <= 0
        ? `update controles_vencimientos_detalle set cantidad = 0, eliminado = 1
            where id = $1::uuid and cantidad = $2 returning id`
        : `update controles_vencimientos_detalle set cantidad = $3
            where id = $1::uuid and cantidad = $2 returning id`,
      nuevo <= 0 ? [detalleId, actual] : [detalleId, actual, nuevo]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (actualizados.length === 0) {
    return NextResponse.json(
      { error: 'La línea cambió mientras se procesaba (otro usuario la actualizó). Actualizá el listado.' },
      { status: 409 }
    );
  }

  const controlId = String(r.control_id ?? '');
  if (controlId) {
    await execute('update controles_vencimientos set updated_at = now() where id = $1::uuid', [controlId]).catch(
      (e: unknown) => console.error('controles_vencimientos updated_at:', e)
    );
  }

  return NextResponse.json({
    ok: true,
    cantidad_restante: Math.max(0, nuevo),
    eliminado: nuevo <= 0 ? 1 : 0,
  });
}
