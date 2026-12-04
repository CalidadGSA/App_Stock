import { NextRequest, NextResponse } from 'next/server';
import { requireAnyPermission } from '@/lib/auth/rbac';
import { query } from '@/lib/db/app-db';
import { filtrarSucursalesVisiblesLogin } from '@/lib/sucursales/login-sucursales';
import { esSucursalDrogueriaPorId } from '@/lib/sucursales/drogueria';
import { fechaHoyArgentinaYmd, parseYm } from '@/lib/utils';
import { calendarioActualArgentina, clampYmNoFuturo } from '@/lib/vencimientos-mes-anio-filtro';
import { cargarTableroSucursales } from '@/lib/kpis/tablero-sucursales';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * GET /api/admin/tablero?mes=YYYY-MM
 * Resumen mensual de todas las sucursales en una sola respuesta.
 */
export async function GET(request: NextRequest) {
  const guard = await requireAnyPermission(['admin.tablero', 'admin.resumen_trimestral']);
  if (!guard.ok) return guard.response;

  const mesRaw = String(request.nextUrl.searchParams.get('mes') ?? '').trim();
  const ym = mesRaw ? clampYmNoFuturo(mesRaw) : calendarioActualArgentina().ym;
  const parsed = parseYm(ym);
  if (!parsed) {
    return NextResponse.json({ error: 'mes inválido (YYYY-MM)' }, { status: 400 });
  }

  let data: Array<{ sucursal: number; nombrefantasia: string | null; activa: boolean | null }>;
  try {
    data = await query('select sucursal, nombrefantasia, activa from sucursales order by sucursal');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json(
      { error: `No se pudieron leer las sucursales: ${msg}` },
      { status: 500 }
    );
  }

  const sucursales = filtrarSucursalesVisiblesLogin(data)
    .filter((s) => s.activa !== false)
    .map((s) => ({
      sucursal: Number(s.sucursal),
      nombre: String(s.nombrefantasia ?? `Sucursal ${s.sucursal}`),
      es_drogueria: esSucursalDrogueriaPorId(Number(s.sucursal)),
    }));

  try {
    const tablero = await cargarTableroSucursales({
      year: parsed.year,
      month: parsed.month,
      sucursales,
      hoyYmd: fechaHoyArgentinaYmd(),
    });
    return NextResponse.json({ data: tablero });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Error al cargar el tablero';
    console.error('GET admin/tablero:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
