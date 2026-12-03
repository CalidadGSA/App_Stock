import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/auth/rbac';
import { getSucursalSession } from '@/lib/sucursales/sucursal-session';
import { SUCURSAL_ID_DROGUERIA } from '@/lib/sucursales/drogueria';
import { CLAVE_FACTURA_CARGA } from '@/lib/estado/facturas-con-diferencia';
import { puedeElegirSucursal } from '@/lib/estado/sucursal-request';

export const dynamic = 'force-dynamic';

/** Sucursal de esta app a la que pertenece el comprobante (sale de la clave, no del pedido). */
function sucursalDeClave(clave: string): number {
  const [origen, sid] = clave.split('-');
  return origen === 'plexdr' ? SUCURSAL_ID_DROGUERIA : Number(sid);
}

/** Admin: cualquier sucursal. El resto: solo la de su sesión. */
async function validar(clave: string) {
  const guard = await requirePermission('estado.descartar_cargadas_diferencia');
  if (!guard.ok) return { ok: false as const, res: guard.response };
  if (!CLAVE_FACTURA_CARGA.test(clave)) {
    return { ok: false as const, res: NextResponse.json({ error: 'Comprobante inválido' }, { status: 400 }) };
  }
  const sucursalId = sucursalDeClave(clave);
  if (!puedeElegirSucursal(guard.ctx)) {
    const sesion = await getSucursalSession();
    if (!sesion || Number(sesion.id) !== sucursalId) {
      return {
        ok: false as const,
        res: NextResponse.json({ error: 'Solo podés descartar facturas de tu sucursal' }, { status: 403 }),
      };
    }
  }
  return { ok: true as const, ctx: guard.ctx, sucursalId };
}

/**
 * POST /api/estado/cargadas-con-diferencia/descartar { clave, comprobante?, motivo }
 * Da por buena una factura cargada con diferencia: deja de contar en «Estado».
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { clave?: unknown; comprobante?: unknown; motivo?: unknown };
  const clave = String(body.clave ?? '').trim();
  const motivo = String(body.motivo ?? '').trim();
  const v = await validar(clave);
  if (!v.ok) return v.res;
  if (motivo.length < 3) return NextResponse.json({ error: 'Escribí el motivo' }, { status: 400 });

  const admin = await createAdminClient();
  const { error } = await admin.from('facturas_carga_descartadas').upsert({
    clave,
    sucursal_id: v.sucursalId,
    comprobante: String(body.comprobante ?? '').trim().slice(0, 60) || null,
    motivo: motivo.slice(0, 500),
    descartada_por: v.ctx.operador.idoperador,
    descartada_at: new Date().toISOString(),
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

/** DELETE /api/estado/cargadas-con-diferencia/descartar?clave=... — vuelve a contarla. */
export async function DELETE(request: NextRequest) {
  const clave = String(request.nextUrl.searchParams.get('clave') ?? '').trim();
  const v = await validar(clave);
  if (!v.ok) return v.res;
  const admin = await createAdminClient();
  const { error } = await admin.from('facturas_carga_descartadas').delete().eq('clave', clave);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
