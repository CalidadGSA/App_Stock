import { NextResponse } from 'next/server';
import { query } from '@/lib/db/app-db';
import { getOperadorRbacContext, isSuperAdminContext } from '@/lib/auth/rbac';
import { fechaHoyArgentinaYmd, rangoFechasArgentinaIso } from '@/lib/utils';

export type HistorialMantenimientoRow = {
  id: string;
  origen: string | null;
  notas: string | null;
  inicio_at: string;
  fin_at: string | null;
};

/** GET /api/admin/historial-mantenimiento — problemas del día (solo superadmin). */
export async function GET() {
  const ctx = await getOperadorRbacContext();
  if (!ctx) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }
  if (!isSuperAdminContext(ctx)) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
  }

  const hoy = fechaHoyArgentinaYmd();
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(hoy, hoy);
  let data: HistorialMantenimientoRow[];
  try {
    data = await query<HistorialMantenimientoRow>(
      `select id, origen, notas, inicio_at, fin_at
         from historial_modo_mantenimiento
        where inicio_at >= $1 and inicio_at <= $2
        order by inicio_at desc`,
      [desdeIso, hastaIso]
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('historial-mantenimiento:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  return NextResponse.json({
    fecha: hoy,
    data,
  });
}
