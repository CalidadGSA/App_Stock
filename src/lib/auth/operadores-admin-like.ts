import { query } from '@/lib/db/app-db';
import { isAdminLikeRole, isSuperAdminRole } from '@/lib/auth/roles';
import type { OperadorRbacContext } from '@/lib/auth/rbac';
import { isSuperAdminContext } from '@/lib/auth/rbac';

/** IDs de operadores con rol enum o app_role admin/superadmin. */
export async function idsOperadoresAdminLike(): Promise<number[]> {
  try {
    const rows = await query<{ idoperador: number }>(
      `select o.idoperador
         from operadores o
         left join app_roles r on r.id = o.app_role_id
        where o.rol in ('admin', 'superadmin') or r.codigo in ('admin', 'superadmin')`
    );
    return rows.map((r) => Number(r.idoperador)).filter((n) => Number.isFinite(n));
  } catch (e) {
    console.warn('idsOperadoresAdminLike:', e instanceof Error ? e.message : e);
    return [];
  }
}

/** Filtro PostgREST para `.not('usuario_id', 'in', ...)`. */
export function filtroUsuarioIds(ids: number[]): string | null {
  if (ids.length === 0) return null;
  return `(${ids.join(',')})`;
}

/** Operador de sucursal: no debe ver inventarios hechos por admin/superadmin. */
export function debeOcultarInventariosDeAdmin(ctx: OperadorRbacContext): boolean {
  if (isSuperAdminContext(ctx) || isSuperAdminRole(ctx.operador.rol)) return false;
  if (isAdminLikeRole(ctx.operador.rol)) return false;
  return true;
}

export function esUsuarioAdminLikeId(
  usuarioId: number | string | null | undefined,
  idsAdminLike: number[]
): boolean {
  const id = Number(usuarioId);
  if (!Number.isFinite(id)) return false;
  return idsAdminLike.includes(id);
}
