import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth/rbac';
import { execute, query, queryOne, upsertRows } from '@/lib/db/app-db';
import {
  ALL_PERMISSION_CODES,
  permisosDeRolPredeterminado,
} from '@/lib/auth/permissions-catalog';

export const dynamic = 'force-dynamic';

const PERMISO = 'admin.roles_manage';

/** La migración 034 todavía no está aplicada. */
function faltaLaTabla(mensaje: string): boolean {
  return /operador_permisos|schema cache|does not exist/i.test(mensaje);
}

function mensajeDe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * GET /api/admin/operadores/permisos?idoperador=N
 * Permisos del rol del operador y los ajustes individuales que tenga cargados.
 */
export async function GET(request: NextRequest) {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;

  const idoperador = Number(request.nextUrl.searchParams.get('idoperador'));
  if (!Number.isInteger(idoperador)) {
    return NextResponse.json({ error: 'idoperador inválido' }, { status: 400 });
  }

  type OperadorRow = {
    idoperador: number;
    operador: string;
    nombrecompleto: string;
    rol: string;
    app_role_id: number | null;
    activo: string;
  };

  let operador: OperadorRow | null;
  try {
    operador = await queryOne<OperadorRow>(
      `select idoperador, operador, nombrecompleto, rol, app_role_id, activo
         from operadores where idoperador = $1 limit 1`,
      [idoperador],
    );
  } catch (e) {
    return NextResponse.json({ error: mensajeDe(e) }, { status: 500 });
  }
  if (!operador) return NextResponse.json({ error: 'Operador no encontrado' }, { status: 404 });

  // Permisos que trae el rol que tiene asignado hoy.
  let delRol: string[] = [];
  if (operador.app_role_id) {
    const rolePerms = await query<{ permission_codigo: string }>(
      'select permission_codigo from app_role_permissions where role_id = $1',
      [operador.app_role_id],
    ).catch(() => [] as { permission_codigo: string }[]);
    delRol = rolePerms.map((r) => String(r.permission_codigo));
  }
  if (delRol.length === 0) delRol = permisosDeRolPredeterminado(operador.rol);

  type AjusteRow = { permission_codigo: string; concedido: boolean; motivo: string | null };
  let ajustes: AjusteRow[] = [];
  let ajErr: string | null = null;
  try {
    ajustes = await query<AjusteRow>(
      'select permission_codigo, concedido, motivo from operador_permisos where idoperador = $1',
      [idoperador],
    );
  } catch (e) {
    ajErr = mensajeDe(e);
    if (!faltaLaTabla(ajErr)) {
      return NextResponse.json({ error: ajErr }, { status: 500 });
    }
  }

  const efectivos = new Set(delRol);
  for (const a of ajustes) {
    if (a.concedido) efectivos.add(a.permission_codigo);
    else efectivos.delete(a.permission_codigo);
  }

  return NextResponse.json({
    operador: {
      idoperador: operador.idoperador,
      operador: operador.operador,
      nombrecompleto: operador.nombrecompleto,
      rol: operador.rol,
      activo: operador.activo === 'S',
    },
    del_rol: delRol.sort(),
    ajustes,
    efectivos: [...efectivos].sort(),
    disponible: !ajErr,
  });
}

/**
 * PUT /api/admin/operadores/permisos
 * Body: { idoperador, permiso, estado: 'rol' | 'conceder' | 'revocar', motivo? }
 * `rol` borra el ajuste y deja que mande el rol.
 */
export async function PUT(request: NextRequest) {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;

  let body: { idoperador?: unknown; permiso?: unknown; estado?: unknown; motivo?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }

  const idoperador = Number(body.idoperador);
  const permiso = String(body.permiso ?? '').trim();
  const estado = String(body.estado ?? '').trim();

  if (!Number.isInteger(idoperador)) {
    return NextResponse.json({ error: 'idoperador inválido' }, { status: 400 });
  }
  if (!ALL_PERMISSION_CODES.includes(permiso)) {
    return NextResponse.json({ error: `Permiso desconocido: ${permiso}` }, { status: 400 });
  }
  if (!['rol', 'conceder', 'revocar'].includes(estado)) {
    return NextResponse.json({ error: 'estado debe ser rol, conceder o revocar' }, { status: 400 });
  }

  // Al superadmin no se le pueden sacar permisos: el código le da acceso total igual, así que
  // guardar un "revocar" solo generaría confusión en la pantalla.
  const op = await queryOne<{ rol: string | null }>(
    'select rol from operadores where idoperador = $1 limit 1',
    [idoperador],
  ).catch(() => null);
  if (String(op?.rol ?? '').toLowerCase() === 'superadmin') {
    return NextResponse.json(
      { error: 'El superadministrador tiene acceso total y no admite ajustes por permiso.' },
      { status: 400 }
    );
  }

  if (estado === 'rol') {
    try {
      await execute('delete from operador_permisos where idoperador = $1 and permission_codigo = $2', [
        idoperador,
        permiso,
      ]);
    } catch (e) {
      const msg = mensajeDe(e);
      const status = faltaLaTabla(msg) ? 503 : 500;
      return NextResponse.json({ error: msg }, { status });
    }
    return NextResponse.json({ ok: true, estado });
  }

  try {
    await upsertRows(
      'operador_permisos',
      [
        {
          idoperador,
          permission_codigo: permiso,
          concedido: estado === 'conceder',
          motivo: typeof body.motivo === 'string' ? body.motivo.trim() || null : null,
          creado_por: guard.ctx.operador.idoperador,
          creado: new Date().toISOString(),
        },
      ],
      ['idoperador', 'permission_codigo'],
    );
  } catch (e) {
    const msg = mensajeDe(e);
    const status = faltaLaTabla(msg) ? 503 : 500;
    return NextResponse.json({ error: msg }, { status });
  }

  return NextResponse.json({ ok: true, estado });
}
