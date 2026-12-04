import { NextRequest, NextResponse } from 'next/server';
import {
  canManageSuperadminRole,
  requireRolesManageRbac,
} from '@/lib/auth/rbac';
import { execute, insertRows, query, queryOne } from '@/lib/db/app-db';
import type { RolOperador } from '@/lib/auth/roles';

type RouteCtx = { params: Promise<{ id: string }> };

async function getRoleId(params: Promise<{ id: string }>) {
  const { id } = await params;
  const roleId = parseInt(id, 10);
  if (Number.isNaN(roleId)) return null;
  return roleId;
}

/** GET — detalle de rol con permisos */
export async function GET(_request: NextRequest, ctx: RouteCtx) {
  const guard = await requireRolesManageRbac();
  if (!guard.ok) return guard.response;

  const roleId = await getRoleId(ctx.params);
  if (!roleId) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

  let role: Record<string, unknown> | null;
  try {
    role = await queryOne(
      `select id, codigo, nombre, descripcion, rol_legacy, es_sistema, activo
         from app_roles where id = $1 limit 1`,
      [roleId],
    );
  } catch {
    role = null;
  }

  if (!role) {
    return NextResponse.json({ error: 'Rol no encontrado' }, { status: 404 });
  }

  const perms = await query<{ permission_codigo: string }>(
    'select permission_codigo from app_role_permissions where role_id = $1',
    [roleId],
  ).catch(() => [] as { permission_codigo: string }[]);

  return NextResponse.json({
    data: {
      ...role,
      permissions: perms.map((p) => p.permission_codigo as string),
    },
  });
}

/** PATCH — actualizar rol y permisos */
export async function PATCH(request: NextRequest, ctx: RouteCtx) {
  const guard = await requireRolesManageRbac();
  if (!guard.ok) return guard.response;

  const roleId = await getRoleId(ctx.params);
  if (!roleId) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

  let body: {
    nombre?: string;
    descripcion?: string;
    activo?: boolean;
    permissions?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }

  let role: { id: number; codigo: string; es_sistema: boolean } | null;
  try {
    role = await queryOne<{ id: number; codigo: string; es_sistema: boolean }>(
      'select id, codigo, es_sistema from app_roles where id = $1 limit 1',
      [roleId],
    );
  } catch {
    role = null;
  }

  if (!role) {
    return NextResponse.json({ error: 'Rol no encontrado' }, { status: 404 });
  }

  if (role.codigo === 'superadmin' && !canManageSuperadminRole(guard.ctx)) {
    return NextResponse.json({ error: 'Solo superadmin puede modificar este rol' }, { status: 403 });
  }

  const patch: Record<string, unknown> = { actualizado: new Date().toISOString() };

  if (typeof body.nombre === 'string' && body.nombre.trim()) {
    patch.nombre = body.nombre.trim();
  }
  if (typeof body.descripcion === 'string') {
    patch.descripcion = body.descripcion.trim() || null;
  }
  if (typeof body.activo === 'boolean' && !role.es_sistema) {
    patch.activo = body.activo;
  }

  if (Object.keys(patch).length > 1) {
    try {
      await execute(
        `update app_roles set
           actualizado = $2,
           nombre = case when $3::boolean then $4::text else nombre end,
           descripcion = case when $5::boolean then $6::text else descripcion end,
           activo = case when $7::boolean then $8::boolean else activo end
         where id = $1`,
        [
          roleId,
          patch.actualizado,
          'nombre' in patch,
          patch.nombre ?? null,
          'descripcion' in patch,
          patch.descripcion ?? null,
          'activo' in patch,
          patch.activo ?? null,
        ],
      );
    } catch {
      return NextResponse.json({ error: 'Error al actualizar el rol' }, { status: 500 });
    }
  }

  if (Array.isArray(body.permissions)) {
    const permissions = [...new Set(body.permissions.filter((p) => typeof p === 'string'))];

    if (role.codigo === 'superadmin' && !canManageSuperadminRole(guard.ctx)) {
      return NextResponse.json({ error: 'Sin permisos para editar permisos de superadmin' }, { status: 403 });
    }

    await execute('delete from app_role_permissions where role_id = $1', [roleId]).catch(() => 0);

    if (permissions.length > 0) {
      try {
        await insertRows(
          'app_role_permissions',
          permissions.map((permission_codigo) => ({ role_id: roleId, permission_codigo })),
        );
      } catch {
        return NextResponse.json({ error: 'Error al guardar permisos' }, { status: 500 });
      }
    }

    if (role.es_sistema) {
      const rolLegacy = role.codigo as RolOperador;
      if (['superadmin', 'admin', 'operador_sucursal'].includes(rolLegacy)) {
        await execute('update operadores set rol = $1 where app_role_id = $2', [rolLegacy, roleId]).catch(
          () => 0,
        );
      }
    }
  }

  return GET(request, ctx);
}

/** DELETE — eliminar rol personalizado */
export async function DELETE(_request: NextRequest, ctx: RouteCtx) {
  const guard = await requireRolesManageRbac();
  if (!guard.ok) return guard.response;

  const roleId = await getRoleId(ctx.params);
  if (!roleId) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

  const role = await queryOne<{ id: number; codigo: string; es_sistema: boolean }>(
    'select id, codigo, es_sistema from app_roles where id = $1 limit 1',
    [roleId],
  ).catch(() => null);

  if (!role) {
    return NextResponse.json({ error: 'Rol no encontrado' }, { status: 404 });
  }

  if (role.es_sistema) {
    return NextResponse.json({ error: 'No se pueden eliminar roles de sistema' }, { status: 400 });
  }

  const asignados = await queryOne<{ n: number }>(
    `select count(*)::int as n from operadores where app_role_id = $1 and activo = 'S'`,
    [roleId],
  ).catch(() => null);

  if ((asignados?.n ?? 0) > 0) {
    return NextResponse.json(
      { error: 'Hay operadores asignados a este rol. Reasignálos antes de eliminar.' },
      { status: 409 },
    );
  }

  try {
    await execute('delete from app_roles where id = $1', [roleId]);
  } catch {
    return NextResponse.json({ error: 'Error al eliminar el rol' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
