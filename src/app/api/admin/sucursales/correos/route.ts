import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import { parsearDirecciones } from '@/lib/microsoft/correo';
import { resolverEmailInformes, type OrigenEmailInformes } from '@/lib/sucursales/email-informes';
import { filtroSucursalesExcluidasLogin } from '@/lib/sucursales/login-sucursales';
import { createAdminClient } from '@/lib/supabase/server';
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

const FALTA_MIGRACION =
  'Falta la columna sucursales.email_informes. Aplicá la migración 048_sucursales_email_informes.sql en Supabase.';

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

  const admin = await createAdminClient();
  const { data, error } = await admin
    .from('sucursales')
    .select('sucursal, nombrefantasia, email, email_informes')
    .eq('activa', true)
    .not('sucursal', 'in', filtroSucursalesExcluidasLogin())
    .order('sucursal');

  if (error) {
    if (error.message?.includes('email_informes')) {
      return NextResponse.json({ error: FALTA_MIGRACION }, { status: 503 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ data: ((data ?? []) as Fila[]).map(aRow) });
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

  const admin = await createAdminClient();
  const { data, error } = await admin
    .from('sucursales')
    .update({ email_informes: direcciones.length ? direcciones.join(', ') : null })
    .eq('sucursal', sucursalId)
    .eq('activa', true)
    .select('sucursal, nombrefantasia, email, email_informes')
    .maybeSingle();

  if (error) {
    if (error.message?.includes('email_informes')) {
      return NextResponse.json({ error: FALTA_MIGRACION }, { status: 503 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Sucursal no encontrada o inactiva' }, { status: 404 });

  return NextResponse.json({ data: aRow(data as Fila) });
}
