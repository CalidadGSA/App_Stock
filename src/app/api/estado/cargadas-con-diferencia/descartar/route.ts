import { NextRequest, NextResponse } from 'next/server';
import { execute } from '@/lib/db/app-db';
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

  try {
    await execute(
      `insert into facturas_carga_descartadas (clave, sucursal_id, comprobante, motivo, descartada_por, descartada_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (clave) do update
          set sucursal_id = excluded.sucursal_id, comprobante = excluded.comprobante, motivo = excluded.motivo,
              descartada_por = excluded.descartada_por, descartada_at = excluded.descartada_at`,
      [
        clave,
        v.sucursalId,
        String(body.comprobante ?? '').trim().slice(0, 60) || null,
        motivo.slice(0, 500),
        v.ctx.operador.idoperador,
        new Date().toISOString(),
      ]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

/** DELETE /api/estado/cargadas-con-diferencia/descartar?clave=... — vuelve a contarla. */
export async function DELETE(request: NextRequest) {
  const clave = String(request.nextUrl.searchParams.get('clave') ?? '').trim();
  const v = await validar(clave);
  if (!v.ok) return v.res;
  try {
    await execute('delete from facturas_carga_descartadas where clave = $1', [clave]);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
