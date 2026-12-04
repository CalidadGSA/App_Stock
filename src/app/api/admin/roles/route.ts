import { NextRequest, NextResponse } from 'next/server';
import {
  requireRolesManageRbac,
  type AppRoleRow,
} from '@/lib/auth/rbac';
import { insertRows, query, queryOne } from '@/lib/db/app-db';
import type { RolOperador } from '@/lib/auth/roles';

function slugCodigo(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 48);
}

/** GET — listado de roles con conteos */
export async function GET() {
  const guard = await requireRolesManageRbac();
  if (!guard.ok) return guard.response;

  let roles: Record<string, unknown>[];
  try {
    roles = await query(
      `select id, codigo, nombre, descripcion, rol_legacy, es_sistema, activo, creado, actualizado
         from app_roles
        order by es_sistema desc, nombre asc`,
    );
  } catch {
    return NextResponse.json({ error: 'Error al cargar roles' }, { status: 500 });
  }

  const roleIds = roles.map((r) => r.id as number);
  const permCounts = new Map<number, number>();
  const opCounts = new Map<number, number>();

  if (roleIds.length > 0) {
    const rp = await query<{ role_id: number; n: number }>(
      `select role_id, count(*)::int as n from app_role_permissions
        where role_id = any($1::int[]) group by role_id`,
      [roleIds],
    ).catch(() => [] as { role_id: number; n: number }[]);
    for (const row of rp) permCounts.set(row.role_id, row.n);

    const ops = await query<{ app_role_id: number; n: number }>(
      `select app_role_id, count(*)::int as n from operadores
        where activo = 'S' and app_role_id = any($1::int[]) group by app_role_id`,
      [roleIds],
    ).catch(() => [] as { app_role_id: number; n: number }[]);
    for (const row of ops) {
      if (row.app_role_id) opCounts.set(row.app_role_id, row.n);
    }
  }

  const list = roles.map((r) => ({
    id: r.id as number,
    codigo: r.codigo as string,
    nombre: r.nombre as string,
    descripcion: (r.descripcion as string) ?? null,
    rol_legacy: r.rol_legacy as RolOperador,
    es_sistema: Boolean(r.es_sistema),
    activo: Boolean(r.activo),
    permisos_count: permCounts.get(r.id as number) ?? 0,
    operadores_count: opCounts.get(r.id as number) ?? 0,
  }));

  return NextResponse.json({ data: list });
}

/** POST — crear rol personalizado */
export async function POST(request: NextRequest) {
  const guard = await requireRolesManageRbac();
  if (!guard.ok) return guard.response;

  let body: {
    codigo?: string;
    nombre?: string;
    descripcion?: string;
    rol_legacy?: RolOperador;
    permissions?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }

  const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : '';
  if (!nombre) {
    return NextResponse.json({ error: 'El nombre es requerido' }, { status: 400 });
  }

  let codigo = typeof body.codigo === 'string' ? slugCodigo(body.codigo) : slugCodigo(nombre);
  if (!codigo) codigo = `rol_${Date.now()}`;

  const reservados = ['superadmin', 'admin', 'operador_sucursal'];
  if (reservados.includes(codigo)) {
    return NextResponse.json({ error: 'Código reservado para rol de sistema' }, { status: 400 });
  }

  const rolLegacy: RolOperador =
    body.rol_legacy === 'admin' || body.rol_legacy === 'superadmin'
      ? 'operador_sucursal'
      : body.rol_legacy === 'operador_sucursal'
        ? 'operador_sucursal'
        : 'operador_sucursal';

  const permissions = Array.isArray(body.permissions)
    ? [...new Set(body.permissions.filter((p) => typeof p === 'string' && p.length > 0))]
    : [];

  const existing = await queryOne('select id from app_roles where codigo = $1 limit 1', [codigo]).catch(
    () => null,
  );
  if (existing) {
    return NextResponse.json({ error: 'Ya existe un rol con ese código' }, { status: 409 });
  }

  let role: Record<string, unknown> | undefined;
  try {
    [role] = await insertRows(
      'app_roles',
      [
        {
          codigo,
          nombre,
          descripcion: typeof body.descripcion === 'string' ? body.descripcion.trim() || null : null,
          rol_legacy: rolLegacy,
          es_sistema: false,
          activo: true,
        },
      ],
      { returning: 'id, codigo, nombre, descripcion, rol_legacy, es_sistema, activo' },
    );
  } catch {
    role = undefined;
  }

  if (!role) {
    return NextResponse.json({ error: 'Error al crear el rol' }, { status: 500 });
  }

  if (permissions.length > 0) {
    await insertRows(
      'app_role_permissions',
      permissions.map((permission_codigo) => ({
        role_id: role.id,
        permission_codigo,
      })),
    ).catch(() => []);
  }

  return NextResponse.json({ data: role as unknown as AppRoleRow }, { status: 201 });
}
