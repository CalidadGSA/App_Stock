import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import { parsearDirecciones } from '@/lib/microsoft/correo';
import { resolverEmailInformes, type OrigenEmailInformes } from '@/lib/sucursales/email-informes';
import { SUCURSALES_EXCLUIDAS_LOGIN } from '@/lib/sucursales/login-sucursales';
import { query, queryOne } from '@/lib/db/app-db';
import { NextRequest, NextResponse } from 'next/server';

export type CorreoSucursalRow = {
  sucursal_id: number;
  nombre: string;
  /** Cargado en la app (vacío: se usa el del ERP). */
  email_informes: string;
  email_erp: string;
  /** A dónde va el informe hoy. */
  email_destino: string | null;
  origen: OrigenEmailInformes | null;
};

type Fila = { sucursal: number; nombrefantasia: string | null; email: string | null; email_informes: string | null };


function aRow(r: Fila): CorreoSucursalRow {
  const destino = resolverEmailInformes(r.email_informes, r.email);
  return {
    sucursal_id: Number(r.sucursal),
    nombre: String(r.nombrefantasia ?? '').trim() || `Sucursal ${r.sucursal}`,
    email_informes: String(r.email_informes ?? '').trim(),
    email_erp: String(r.email ?? '').trim(),
    email_destino: destino.email,
    origen: destino.origen,
  };
}

/** GET /api/admin/sucursales/correos */
export async function GET() {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const guard = await requirePermission('admin.correos_sucursales');
  if (!guard.ok) return guard.response;

  try {
    const data = await query<Fila>(
      `select sucursal, nombrefantasia, email, email_informes
         from sucursales
        where activa and sucursal <> all($1::int[])
        order by sucursal`,
      [SUCURSALES_EXCLUIDAS_LOGIN]
    );
    return NextResponse.json({ data: data.map(aRow) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

/** PATCH /api/admin/sucursales/correos — `{ sucursal_id, email_informes }` (vacío lo borra). */
export async function PATCH(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const guard = await requirePermission('admin.correos_sucursales');
  if (!guard.ok) return guard.response;

  let body: { sucursal_id?: number | string; email_informes?: string | null };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }

  const sucursalId = Number(body.sucursal_id);
  if (!Number.isFinite(sucursalId) || sucursalId <= 0) {
    return NextResponse.json({ error: 'sucursal_id inválido' }, { status: 400 });
  }

  const partes = String(body.email_informes ?? '').split(/[,;\s]+/).filter(Boolean);
  const invalidas = partes.filter((p) => parsearDirecciones(p).length === 0);
  if (invalidas.length > 0) {
    return NextResponse.json({ error: `Correo inválido: ${invalidas.join(', ')}` }, { status: 400 });
  }
  const direcciones = parsearDirecciones(partes.join(','));

  let data: Fila | null;
  try {
    data = await queryOne<Fila>(
      `update sucursales set email_informes = $1
        where sucursal = $2 and activa
        returning sucursal, nombrefantasia, email, email_informes`,
      [direcciones.length ? direcciones.join(', ') : null, sucursalId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Sucursal no encontrada o inactiva' }, { status: 404 });

  return NextResponse.json({ data: aRow(data) });
}
