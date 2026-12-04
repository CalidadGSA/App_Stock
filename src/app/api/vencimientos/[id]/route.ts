import { embed, execute, query, queryOne, withTransaction } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { NextRequest, NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';
import { requirePermission } from '@/lib/auth/rbac';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id } = await params;
  const sucursalId = await getSucursalIdSesion();

  let data: Record<string, unknown> | null;
  try {
    data = await queryOne(
      `select c.*,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')},
              ${embed('operadores', ['nombrecompleto'], 'idoperador', 'c.usuario_id')},
              coalesce(
                (select json_agg(d) from controles_vencimientos_detalle d
                  where d.control_id = c.id and coalesce(d.eliminado, 0) <> 1),
                '[]'::json
              ) as controles_vencimientos_detalle
         from controles_vencimientos c
        where c.id = $1::uuid and c.sucursal_id = $2`,
      [id, sucursalId ? parseInt(sucursalId, 10) : null]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 404 });
  }
  if (!data) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });
  return NextResponse.json({ data });
}

/**
 * DELETE /api/vencimientos/[id] — elimina un control de vencimientos cargado por error, con
 * todos sus productos. Solo con el permiso `vencimientos.eliminar` (superadmin, o un admin al
 * que se le asignó). No se puede si algún producto ya está en una devolución registrada.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requirePermission('vencimientos.eliminar');
  if (!guard.ok) return guard.response;

  const { id } = await params;

  try {
    const control = await queryOne<{ id: string; sucursal_id: number }>(
      'select id, sucursal_id from controles_vencimientos where id = $1::uuid',
      [id]
    );
    if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });

    const lineas = await query<{ id: string }>(
      'select id from controles_vencimientos_detalle where control_id = $1::uuid',
      [id]
    );
    const ids = lineas.map((l) => String(l.id));

    const enDevolucion = await queryOne<{ n: number }>(
      `select count(*)::int as n from devoluciones_vencimientos_detalle
        where detalle_vencimiento_id = any($1::uuid[])`,
      [ids]
    );
    if ((enDevolucion?.n ?? 0) > 0) {
      return NextResponse.json(
        {
          error:
            'No se puede eliminar: hay productos de este control que ya están en una devolución registrada.',
        },
        { status: 409 }
      );
    }

    await withTransaction(async (db) => {
      // Las ventas marcadas a mano sobre esas líneas también eran parte del error de carga.
      await execute('delete from vencimientos_detalle_ventas where detalle_id = any($1::uuid[])', [ids], db);
      await execute('delete from controles_vencimientos_detalle where control_id = $1::uuid', [id], db);
      await execute('delete from controles_vencimientos where id = $1::uuid', [id], db);
    });

    console.info(
      `[vencimientos] Control ${id} (sucursal ${control.sucursal_id}) eliminado por el operador ${guard.ctx.operador.idoperador}: ${ids.length} productos`
    );
    return NextResponse.json({ ok: true, productos: ids.length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
