import { createAdminClient } from '@/lib/supabase/server';
import { canSeeAllInventarioTipos, getOperadorRbacContext } from '@/lib/auth/rbac';
import { validarAccesoControlPorSucursal } from '@/lib/inventario/acceso-control-sucursal';
import { inferirTipoControlInventario } from '@/lib/inventario/tipo-control';
import { cargarSinAjustarPorProducto } from '@/lib/inventario/ajustes-producto-sucursal';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';
import { NextRequest, NextResponse } from 'next/server';

/**
 * GET /api/inventario/[id]/sin-ajustar?producto_id=X
 *
 * Aviso al inventariar: ¿el producto ya tiene una diferencia sin ajustar en otro control cerrado
 * de la misma sucursal? Si se vuelve a contar, el próximo ajuste tomaría las dos líneas.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id } = await params;
  const productoId = String(request.nextUrl.searchParams.get('producto_id') ?? '').trim();
  if (!productoId) return NextResponse.json({ data: null });

  const admin = await createAdminClient();
  const { data: control, error } = await admin
    .from('controles_inventario')
    .select('id, sucursal_id, origen, tipo, categoria_macro, descripcion')
    .eq('id', id)
    .maybeSingle();
  if (error || !control) return NextResponse.json({ error: 'No encontrado' }, { status: 404 });

  if (
    !validarAccesoControlPorSucursal({
      controlSucursalId: control.sucursal_id,
      cookieSucursalId: await getSucursalIdSesion(),
      esAdmin: canSeeAllInventarioTipos(rbac),
      tipoControl: inferirTipoControlInventario(control),
    })
  ) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  try {
    const mapa = await cargarSinAjustarPorProducto(
      admin,
      Number(control.sucursal_id),
      [productoId],
      String(control.id)
    );
    return NextResponse.json({ data: mapa.get(productoId) ?? null });
  } catch (e) {
    // Es solo un aviso: si falla, no se bloquea el conteo.
    console.warn('[inventario/sin-ajustar]', (e as Error).message);
    return NextResponse.json({ data: null });
  }
}
