import { getQuantioPool, isQuantioDatabaseConfigured } from '@/lib/legacy-db/quantio-mysql';
import type { RolOperador } from '@/lib/auth/roles';
import {
  resolverAppRoleIdPorRol,
  rolDesdeAdministradorQuantio,
} from '@/lib/auth/quantio-usuario-rol';
import {
  idOperadorQuantioDesdeLegacy,
  OPERADOR_FUENTE_QUANTIO,
} from '@/lib/sucursales/drogueria';
import { execute, queryOne } from '@/lib/db/app-db';

export type OperadorQuantioValidado = {
  idoperador: number;
  operador: string;
  nombrecompleto: string;
  codigo: number;
  activo: string;
  fuente: string;
  /** Lo que diría `Administrador` de Quantio. Informativo: el rol efectivo sale de Supabase. */
  rol: RolOperador;
  administrador: boolean;
};

export type ValidacionQuantioResult =
  | { ok: true; operador: OperadorQuantioValidado }
  | {
      ok: false;
      reason: 'not_configured' | 'unreachable' | 'invalid_credentials';
      detail?: string;
    };

function normalizarActivo(valor: unknown): string {
  const v = String(valor ?? '').trim().toUpperCase();
  if (v === 'S' || v === '1' || v === 'T' || v === 'Y') return 'S';
  return 'N';
}

function mapRowQuantio(
  row: Record<string, unknown>,
  codigo: number
): OperadorQuantioValidado {
  const nombre = String(row.Nombre ?? '').trim().toUpperCase();
  const nombreCompleto = String(row.NombreCompleto ?? nombre).trim() || nombre;
  const rol = rolDesdeAdministradorQuantio(row.Administrador);

  return {
    idoperador: idOperadorQuantioDesdeLegacy(Number(row.IDUsuario)),
    operador: nombre,
    nombrecompleto: nombreCompleto,
    codigo,
    activo: normalizarActivo(row.Activo),
    fuente: OPERADOR_FUENTE_QUANTIO,
    rol,
    administrador: rol === 'admin',
  };
}

/** Auth live contra MySQL Quantio. Distingue config/red de credenciales inválidas. */
export async function validarOperadorQuantioLive(
  operador: string,
  codigo: number
): Promise<ValidacionQuantioResult> {
  if (!isQuantioDatabaseConfigured()) {
    console.warn('validarOperadorQuantioLive: QUANTIO_DB_* no configurado');
    return { ok: false, reason: 'not_configured' };
  }

  try {
    const pool = getQuantioPool();
    const [rows] = await pool.query(
      `
        SELECT IDUsuario, Nombre, NombreCompleto, Codigo, Activo, Administrador
        FROM usuarios
        WHERE UPPER(TRIM(Nombre)) = ? AND Codigo = ?
        LIMIT 1
      `,
      [operador, codigo]
    );

    const row = (rows as Record<string, unknown>[])[0];
    if (!row) return { ok: false, reason: 'invalid_credentials' };

    const mapped = mapRowQuantio(row, codigo);
    if (mapped.activo !== 'S') return { ok: false, reason: 'invalid_credentials' };

    return { ok: true, operador: mapped };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    console.error('validarOperadorQuantioLive:', detail);
    return { ok: false, reason: 'unreachable', detail };
  }
}

/** Fallback: operadores ya sincronizados a Supabase (fuente=quantio). */
export async function validarOperadorQuantioEnBase(
  operador: string,
  codigo: number
): Promise<OperadorQuantioValidado | null> {
  let data: {
    idoperador: number;
    operador: string;
    nombrecompleto: string | null;
    rol: string | null;
  } | null;
  try {
    data = await queryOne(
      `select idoperador, operador, nombrecompleto, rol::text as rol
         from operadores
        where fuente = $1 and operador = $2 and codigo = $3 and activo = 'S'
        limit 1`,
      [OPERADOR_FUENTE_QUANTIO, operador, codigo]
    );
  } catch (e) {
    console.warn('validarOperadorQuantioEnBase:', e instanceof Error ? e.message : e);
    return null;
  }
  if (!data) return null;

  const rol = (String(data.rol ?? 'operador_sucursal').toLowerCase() === 'admin'
    ? 'admin'
    : String(data.rol ?? '').toLowerCase() === 'superadmin'
      ? 'superadmin'
      : 'operador_sucursal') as RolOperador;

  return {
    idoperador: Number(data.idoperador),
    operador: String(data.operador),
    nombrecompleto: String(data.nombrecompleto ?? data.operador),
    codigo,
    activo: 'S',
    fuente: OPERADOR_FUENTE_QUANTIO,
    rol,
    administrador: rol === 'admin',
  };
}

/**
 * Espeja el usuario de Quantio en `operadores` y devuelve el rol con el que entra.
 *
 * El rol lo manda **siempre** Supabase: se asigna desde la pantalla de Roles y el login no lo
 * toca, igual que en el camino de onze_center. `Administrador` de `plexdr.usuarios` no se usa
 * para dar permisos; un usuario nuevo entra con el rol mínimo hasta que alguien se lo cambie.
 */
export async function upsertOperadorQuantio(
  op: OperadorQuantioValidado
): Promise<{ rol: RolOperador; app_role_id: number | null }> {
  const fila = await queryOne<{ rol: string | null; app_role_id: number | null }>(
    'select rol::text as rol, app_role_id from operadores where idoperador = $1',
    [op.idoperador]
  );

  if (fila) {
    // Solo datos de identidad: rol y app_role_id quedan como están en la base de la app.
    // Como antes, un error acá no corta el login.
    await execute(
      `update operadores set operador = $1, nombrecompleto = $2, codigo = $3, activo = $4
        where idoperador = $5 and fuente = $6`,
      [op.operador, op.nombrecompleto, op.codigo, op.activo, op.idoperador, OPERADOR_FUENTE_QUANTIO]
    ).catch((e: unknown) => console.warn('upsertOperadorQuantio (update):', e instanceof Error ? e.message : e));

    const rol = (String(fila.rol ?? '').trim() || 'operador_sucursal') as RolOperador;
    return {
      rol,
      app_role_id: fila.app_role_id ?? (await resolverAppRoleIdPorRol(rol)),
    };
  }

  const rol: RolOperador = 'operador_sucursal';
  const appRoleId = await resolverAppRoleIdPorRol(rol);

  await execute(
    `insert into operadores (idoperador, operador, nombrecompleto, codigo, activo, fuente, rol, app_role_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [op.idoperador, op.operador, op.nombrecompleto, op.codigo, op.activo, OPERADOR_FUENTE_QUANTIO, rol, appRoleId]
  ).catch((e: unknown) => console.warn('upsertOperadorQuantio (insert):', e instanceof Error ? e.message : e));

  return { rol, app_role_id: appRoleId };
}
