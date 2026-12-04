import { query } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { requireAnyPermission } from '@/lib/auth/rbac';
import { SUCURSALES_EXCLUIDAS_LOGIN } from '@/lib/sucursales/login-sucursales';
import { NextResponse } from 'next/server';

/** GET /api/admin/sucursales — sucursales visibles (mismas exclusiones que login). */
export async function GET() {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const guard = await requireAnyPermission([
    'admin.ajustes',
    'admin.ajustes_historial',
    'admin.resumen_trimestral',
    'admin.diferencias_psico',
    'admin.roles_manage',
  ]);
  if (!guard.ok) return guard.response;

  let data: Array<{ sucursal: number; nombrefantasia: string }>;
  try {
    data = await query(
      `select sucursal, nombrefantasia from sucursales
        where activa = true and sucursal <> all($1::int[])
        order by nombrefantasia`,
      [SUCURSALES_EXCLUIDAS_LOGIN]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const list = data.map((r) => ({
    id: String(r.sucursal),
    nombre: r.nombrefantasia,
  }));

  return NextResponse.json({ data: list });
}

