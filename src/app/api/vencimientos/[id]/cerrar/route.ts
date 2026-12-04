import { queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { NextRequest, NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id: controlId } = await params;
  const sucursalId = await getSucursalIdSesion();

  const control = await queryOne<{ estado: string; sucursal_id: number }>(
    'select estado, sucursal_id from controles_vencimientos where id = $1::uuid',
    [controlId]
  ).catch(() => null);

  if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });
  if (String(control.sucursal_id) !== sucursalId) return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  if (control.estado !== 'en_progreso') return NextResponse.json({ error: 'Ya está cerrado' }, { status: 400 });

  const now = new Date().toISOString();
  let data: Record<string, unknown> | null;
  try {
    data = await queryOne(
      `update controles_vencimientos set estado = 'cerrado', fecha_fin = $2, updated_at = $2
        where id = $1::uuid
        returning *`,
      [controlId, now]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Control no encontrado' }, { status: 500 });
  return NextResponse.json({ data });
}
