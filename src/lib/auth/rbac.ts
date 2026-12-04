import { cache } from 'react';
import { execute, query, queryOne } from '@/lib/db/app-db';
import {
  leerOperadorSessionCookie,
  leerOperadorSessionRow,
  sessionVersionCoincideConDb,
  type OperadorSession,
  type OperadorSessionDbRow,
} from '@/lib/auth/session';
import { isAdminLikeRole, isSuperAdminRole, type RolOperador } from '@/lib/auth/roles';
import {
  ALL_PERMISSION_CODES,
  legacyPermissionsForRol,
} from '@/lib/auth/permissions-catalog';
import { NextResponse } from 'next/server';

export interface AppRoleRow {
  id: number;
  codigo: string;
  nombre: string;
  descripcion: string | null;
  rol_legacy: RolOperador;
  es_sistema: boolean;
  activo: boolean;
}

export interface OperadorRbacContext {
  operador: OperadorSession;
  appRoleId: number | null;
  appRoleCodigo: string | null;
  permissions: Set<string>;
}

/** Superadmin: acceso total (enum en sesión/BD o rol app superadmin). */
export function isSuperAdminContext(ctx: OperadorRbacContext): boolean {
  return isSuperAdminRole(ctx.operador.rol) || ctx.appRoleCodigo === 'superadmin';
}

type AppRoleConPermisos = {
  id: number;
  codigo: string;
  activo: boolean;
  permisos: string[];
};

/** Rol de la app con sus permisos, por id o por código. */
async function leerRolConPermisos(
  filtro: { id: number } | { codigo: string },
): Promise<AppRoleConPermisos | null> {
  const [col, valor] = 'id' in filtro ? ['id', filtro.id] : ['codigo', filtro.codigo];
  return queryOne<AppRoleConPermisos>(
    `select r.id, r.codigo, r.activo,
            coalesce(array_agg(p.permission_codigo order by p.permission_codigo) filter (where p.permission_codigo is not null), '{}') as permisos
       from app_roles r
       left join app_role_permissions p on p.role_id = r.id
      where r.${col} = $1
      group by r.id`,
    [valor],
  );
}

/**
 * Suma y resta los permisos cargados para ese operador en particular (`operador_permisos`).
 * Permite darle acceso a un módulo suelto, o sacárselo, sin tener que cambiarle el rol.
 */
async function aplicarAjustesDelOperador(idoperador: number, permissions: Set<string>): Promise<void> {
  let filas: Array<{ permission_codigo: string; concedido: boolean }>;
  try {
    filas = await query(
      'select permission_codigo, concedido from operador_permisos where idoperador = $1',
      [idoperador],
    );
  } catch (e) {
    console.warn('rbac: no se pudieron leer los permisos del operador:', e instanceof Error ? e.message : e);
    return;
  }

  for (const row of filas) {
    const codigo = String(row.permission_codigo);
    if (row.concedido) permissions.add(codigo);
    else permissions.delete(codigo);
  }
}

async function loadPermissionsForOperador(
  idoperador: number,
  rolEnum: RolOperador | undefined,
  opRowPrecargada?: OperadorSessionDbRow | null,
): Promise<{
  rolDb: RolOperador;
  appRoleId: number | null;
  appRoleCodigo: string | null;
  permissions: Set<string>;
}> {
  const fallbackRol = (rolEnum ?? 'operador_sucursal') as RolOperador;
  const vacio = (rolDb: RolOperador) => ({
    rolDb,
    appRoleId: null,
    appRoleCodigo: null,
    permissions: new Set<string>(),
  });

  try {
    const opRow =
      opRowPrecargada !== undefined ? opRowPrecargada : await leerOperadorSessionRow(idoperador);

    if (!opRow) return vacio(fallbackRol);

    const rolDb = (opRow.rol ?? fallbackRol) as RolOperador;
    let roleId = opRow.app_role_id;

    // Superadmin y operadores sin rol app: resolver el rol de sistema por código.
    let role: AppRoleConPermisos | null = null;
    if (rolDb === 'superadmin' || !roleId) {
      role = await leerRolConPermisos({ codigo: rolDb });
      if (rolDb === 'superadmin' && role?.id && opRow.app_role_id !== role.id) {
        // Mantener operadores.app_role_id alineado (solo la primera vez que se detecta desfase).
        await execute('update operadores set app_role_id = $1 where idoperador = $2', [
          role.id,
          idoperador,
        ]).catch((e: unknown) =>
          console.warn('rbac: no se pudo alinear app_role_id superadmin', e instanceof Error ? e.message : e),
        );
      }
      roleId = role?.id ?? null;
    } else {
      role = await leerRolConPermisos({ id: roleId });
    }

    if (!roleId || !role || !role.activo) return vacio(rolDb);

    const permissions = new Set(role.permisos.map((p) => String(p)));

    await aplicarAjustesDelOperador(idoperador, permissions);

    return {
      rolDb,
      appRoleId: Number(role.id),
      appRoleCodigo: String(role.codigo),
      permissions,
    };
  } catch {
    return vacio(fallbackRol);
  }
}

/**
 * Contexto RBAC del operador autenticado (consulta BD; rol de BD tiene prioridad sobre cookie).
 * Valida session_version con la misma lectura de `operadores` que usa para el rol
 * (una consulta menos por request que llamar además a getOperadorSession).
 */
export const getOperadorRbacContext = cache(async (): Promise<OperadorRbacContext | null> => {
  const operador = await leerOperadorSessionCookie();
  if (!operador) return null;

  const opRow = await leerOperadorSessionRow(operador.idoperador);
  if (!sessionVersionCoincideConDb(operador, opRow?.session_version)) return null;

  const loaded = await loadPermissionsForOperador(operador.idoperador, operador.rol, opRow);

  const operadorActualizado: OperadorSession = {
    ...operador,
    rol: loaded.rolDb,
  };

  return {
    operador: operadorActualizado,
    appRoleId: loaded.appRoleId,
    appRoleCodigo: loaded.appRoleCodigo,
    permissions: loaded.permissions,
  };
});

function effectivePermissions(ctx: OperadorRbacContext): Set<string> {
  return effectivePermissionsForRole(
    ctx.operador.rol ?? 'operador_sucursal',
    ctx.appRoleCodigo,
    ctx.permissions,
  );
}

/** Permisos efectivos de un operador (rol app + fallback legacy + superadmin). */
export function effectivePermissionsForRole(
  rolDb: RolOperador,
  appRoleCodigo: string | null,
  rolePermissions: Set<string>,
): Set<string> {
  if (isSuperAdminRole(rolDb) || appRoleCodigo === 'superadmin') {
    return new Set(ALL_PERMISSION_CODES);
  }
  if (rolePermissions.size > 0) return rolePermissions;
  return legacyPermissionsForRol(rolDb);
}

/** Carga permisos efectivos de un operador desde BD (para listados admin). */
export async function loadEffectivePermissionsForOperador(
  idoperador: number,
  rolEnum?: RolOperador,
): Promise<Set<string>> {
  const loaded = await loadPermissionsForOperador(idoperador, rolEnum);
  return effectivePermissionsForRole(loaded.rolDb, loaded.appRoleCodigo, loaded.permissions);
}

/** Rol de la app «Responsable» (responsable de sucursal). */
export function esResponsableContext(ctx: OperadorRbacContext): boolean {
  return ctx.appRoleCodigo === 'responsable_de_sucursal';
}

export function hasPermission(ctx: OperadorRbacContext, codigo: string): boolean {
  if (isSuperAdminContext(ctx)) return true;
  return effectivePermissions(ctx).has(codigo);
}

export function hasAnyPermission(ctx: OperadorRbacContext, codigos: string[]): boolean {
  if (isSuperAdminContext(ctx)) return true;
  return codigos.some((c) => hasPermission(ctx, c));
}

/** Ve todos los tipos de inventario (auditoría, ocasional auditoría, etc.). */
export function canSeeAllInventarioTipos(ctx: OperadorRbacContext): boolean {
  if (isSuperAdminContext(ctx)) return true;
  return (
    hasPermission(ctx, 'inventario.auditoria') ||
    hasPermission(ctx, 'admin.ajustes') ||
    hasPermission(ctx, 'admin.resumen_trimestral')
  );
}

export function hasAdminAccess(ctx: OperadorRbacContext): boolean {
  if (isSuperAdminContext(ctx)) return true;
  if (isAdminLikeRole(ctx.operador.rol) && ctx.permissions.size === 0) return true;
  for (const p of effectivePermissions(ctx)) {
    if (p.startsWith('admin.')) return true;
  }
  return false;
}

/** Permisos serializables para el cliente (nav, páginas). */
export function permissionsToArray(ctx: OperadorRbacContext): string[] {
  return Array.from(effectivePermissions(ctx));
}

export type RbacGuardResult =
  | { ok: true; ctx: OperadorRbacContext }
  | { ok: false; response: NextResponse };

/** Requiere admin o superadmin (enum legacy o permisos admin.*). */
export async function requireAdminRbac(): Promise<RbacGuardResult> {
  const ctx = await getOperadorRbacContext();
  if (!ctx) {
    return { ok: false, response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }) };
  }
  if (!hasAdminAccess(ctx)) {
    return { ok: false, response: NextResponse.json({ error: 'Sin permisos' }, { status: 403 }) };
  }
  return { ok: true, ctx };
}

/** Requiere al menos uno de los permisos indicados. */
export async function requireAnyPermission(codigos: string[]): Promise<RbacGuardResult> {
  const ctx = await getOperadorRbacContext();
  if (!ctx) {
    return { ok: false, response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }) };
  }
  if (!hasAnyPermission(ctx, codigos)) {
    return { ok: false, response: NextResponse.json({ error: 'Sin permisos' }, { status: 403 }) };
  }
  return { ok: true, ctx };
}

/** Requiere un permiso concreto. */
export async function requirePermission(codigo: string): Promise<RbacGuardResult> {
  const ctx = await getOperadorRbacContext();
  if (!ctx) {
    return { ok: false, response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }) };
  }
  if (!hasPermission(ctx, codigo)) {
    return { ok: false, response: NextResponse.json({ error: 'Sin permisos' }, { status: 403 }) };
  }
  return { ok: true, ctx };
}

/** Requiere permiso específico de gestión de roles. */
export async function requireRolesManageRbac(): Promise<RbacGuardResult> {
  const guard = await requirePermission('admin.roles_manage');
  return guard;
}

/** Solo superadmin puede asignar o editar el rol superadmin. */
export function canManageSuperadminRole(ctx: OperadorRbacContext): boolean {
  return isSuperAdminContext(ctx);
}
