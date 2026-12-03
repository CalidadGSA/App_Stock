import { createAdminClient } from '@/lib/supabase/server';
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

  const admin = await createAdminClient();
  const { data, error } = await admin
    .from('controles_vencimientos')
    .select('*, sucursales(nombrefantasia), operadores(nombrecompleto), controles_vencimientos_detalle(*)')
    .eq('id', id)
    .eq('sucursal_id', sucursalId ?? '')
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 404 });
  const payload = data as {
    controles_vencimientos_detalle?: Array<{ eliminado?: number }>;
  };
  if (payload?.controles_vencimientos_detalle?.length) {
    payload.controles_vencimientos_detalle = payload.controles_vencimientos_detalle.filter(
      (d) => Number(d.eliminado ?? 0) !== 1
    );
  }
  return NextResponse.json({ data: payload });
}

/** Ids en la URL de PostgREST: de a tandas para no pasarse del largo. */
const LOTE_IDS = 100;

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
  const admin = await createAdminClient();

  const { data: control, error: controlError } = await admin
    .from('controles_vencimientos')
    .select('id, sucursal_id')
    .eq('id', id)
    .maybeSingle();
  if (controlError) return NextResponse.json({ error: controlError.message }, { status: 500 });
  if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });

  const { data: lineas, error: lineasError } = await admin
    .from('controles_vencimientos_detalle')
    .select('id')
    .eq('control_id', id);
  if (lineasError) return NextResponse.json({ error: lineasError.message }, { status: 500 });
  const ids = (lineas ?? []).map((l) => String(l.id));

  for (let i = 0; i < ids.length; i += LOTE_IDS) {
    const { count, error } = await admin
      .from('devoluciones_vencimientos_detalle')
      .select('id', { count: 'exact', head: true })
      .in('detalle_vencimiento_id', ids.slice(i, i + LOTE_IDS));
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if ((count ?? 0) > 0) {
      return NextResponse.json(
        {
          error:
            'No se puede eliminar: hay productos de este control que ya están en una devolución registrada.',
        },
        { status: 409 }
      );
    }
  }

  // Las ventas marcadas a mano sobre esas líneas también eran parte del error de carga.
  for (let i = 0; i < ids.length; i += LOTE_IDS) {
    const { error } = await admin
      .from('vencimientos_detalle_ventas')
      .delete()
      .in('detalle_id', ids.slice(i, i + LOTE_IDS));
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const { error: detError } = await admin
    .from('controles_vencimientos_detalle')
    .delete()
    .eq('control_id', id);
  if (detError) return NextResponse.json({ error: detError.message }, { status: 500 });

  const { error: delError } = await admin.from('controles_vencimientos').delete().eq('id', id);
  if (delError) return NextResponse.json({ error: delError.message }, { status: 500 });

  console.info(
    `[vencimientos] Control ${id} (sucursal ${control.sucursal_id}) eliminado por el operador ${guard.ctx.operador.idoperador}: ${ids.length} productos`
  );
  return NextResponse.json({ ok: true, productos: ids.length });
}
