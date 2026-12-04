import type { RolOperador } from '@/lib/auth/roles';
import { queryOne } from '@/lib/db/app-db';

export function esSiQuantio(valor: unknown): boolean {
  const v = String(valor ?? '').trim().toUpperCase();
  return v === 'S' || v === '1' || v === 'T' || v === 'Y';
}

/** Rol de app según usuarios.Administrador en Quantio. */
export function rolDesdeAdministradorQuantio(administrador: unknown): RolOperador {
  return esSiQuantio(administrador) ? 'admin' : 'operador_sucursal';
}

export async function resolverAppRoleIdPorRol(rol: RolOperador): Promise<number | null> {
  try {
    const row = await queryOne<{ id: number }>('select id from app_roles where codigo = $1', [rol]);
    return row?.id ?? null;
  } catch (e) {
    console.warn('resolverAppRoleIdPorRol:', e instanceof Error ? e.message : e, { rol });
    return null;
  }
}
