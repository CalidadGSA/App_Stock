import { query } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { isAdminLikeRole } from '@/lib/auth/roles';
import { SUCURSALES_EXCLUIDAS_LOGIN } from '@/lib/sucursales/login-sucursales';
import { NextResponse } from 'next/server';

/** GET /api/sucursales - todas las sucursales activas */
export async function GET() {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  let data: Array<{ sucursal: number; nombrefantasia: string; domicilio: string | null; activa: boolean }>;
  try {
    data = await query(
      `select sucursal, nombrefantasia, domicilio, activa
         from sucursales
        where activa and sucursal <> all($1::int[])
        order by nombrefantasia`,
      [SUCURSALES_EXCLUIDAS_LOGIN]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const dataMapped = data.map((r) => ({
    id: String(r.sucursal),
    nombre: r.nombrefantasia,
    codigo_interno: String(r.sucursal),
    ubicacion: r.domicilio,
    activa: r.activa,
  }));
  return NextResponse.json({
    data: dataMapped,
    omitir_contraseña_sucursal: isAdminLikeRole(operador.rol),
  });
}
