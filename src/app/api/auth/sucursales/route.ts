import { query } from '@/lib/db/app-db';
import { SUCURSALES_EXCLUIDAS_LOGIN } from '@/lib/sucursales/login-sucursales';
import { NextResponse } from 'next/server';

/** GET /api/auth/sucursales — listado público de sucursales para el dropdown del login (sin auth) */
export async function GET() {
  try {
    const data = await query<{ sucursal: number; nombrefantasia: string }>(
      `select sucursal, nombrefantasia
         from sucursales
        where activa and sucursal <> all($1::int[])
        order by nombrefantasia`,
      [SUCURSALES_EXCLUIDAS_LOGIN]
    );
    const list = data.map((r) => ({ id: String(r.sucursal), nombre: r.nombrefantasia }));
    return NextResponse.json({ data: list });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
