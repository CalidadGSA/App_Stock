import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import {
  getOperadorRbacContext,
  hasPermission,
  isSuperAdminContext,
  type OperadorRbacContext,
} from '@/lib/auth/rbac';
import { isAdminLikeRole } from '@/lib/auth/roles';
import { getSucursalSession } from '@/lib/sucursales/sucursal-session';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import { esSucursalVisibleEnLogin } from '@/lib/sucursales/login-sucursales';

/** Solo admin / superadmin eligen sucursal (igual que KPIs mensuales). */
export function puedeElegirSucursal(ctx: OperadorRbacContext): boolean {
  return isSuperAdminContext(ctx) || isAdminLikeRole(ctx.operador.rol) || ctx.appRoleCodigo === 'admin';
}

export type SucursalEstado = {
  rbac: OperadorRbacContext;
  sucursalId: number;
  sucursalNombre: string;
  esDrogueria: boolean;
  esAdmin: boolean;
  sucursalSesion: { id: string; nombre: string };
};

/**
 * Sucursal de la vista «Estado», con el permiso `estado.sucursal`.
 * Sale de la sesión; `?sucursal_id=N` solo lo usa admin/superadmin (para el resto, si no
 * coincide con la sesión → 403). Devuelve la respuesta de error si no corresponde.
 */
export async function resolverSucursalEstado(
  request: NextRequest
): Promise<{ ok: true; data: SucursalEstado } | { ok: false; res: NextResponse }> {
  const err = (error: string, status: number) => ({
    ok: false as const,
    res: NextResponse.json({ error }, { status }),
  });
  const rbac = await getOperadorRbacContext();
  if (!rbac) return err('No autenticado', 401);
  if (!hasPermission(rbac, 'estado.sucursal')) return err('Sin permisos', 403);

  const sucursalSesion = await getSucursalSession();
  if (!sucursalSesion) return err('Sucursal no seleccionada', 400);

  const esAdmin = puedeElegirSucursal(rbac);
  let sucursalId = parseInt(sucursalSesion.id, 10);
  let sucursalNombre = sucursalSesion.nombre;
  let esDrogueria = sucursalSesion.esDrogueria;

  const param = String(new URL(request.url).searchParams.get('sucursal_id') ?? '').trim();
  if (param && param !== sucursalSesion.id) {
    if (!esAdmin) return err('Sin acceso a esa sucursal', 403);
    const nParam = parseInt(param, 10);
    if (!Number.isFinite(nParam) || !esSucursalVisibleEnLogin(nParam)) return err('sucursal_id inválido', 400);
    const admin = await createAdminClient();
    const { data: suc } = await admin
      .from('sucursales')
      .select('nombrefantasia')
      .eq('sucursal', nParam)
      .maybeSingle();
    if (!suc) return err('Sucursal no encontrada', 404);
    sucursalId = nParam;
    sucursalNombre = String((suc as { nombrefantasia?: string }).nombrefantasia ?? nParam);
    esDrogueria = await esSucursalDrogueria(admin, nParam);
  }
  if (!Number.isFinite(sucursalId)) return err('Sucursal inválida', 400);

  return {
    ok: true,
    data: {
      rbac,
      sucursalId,
      sucursalNombre,
      esDrogueria,
      esAdmin,
      sucursalSesion: { id: sucursalSesion.id, nombre: sucursalSesion.nombre },
    },
  };
}
