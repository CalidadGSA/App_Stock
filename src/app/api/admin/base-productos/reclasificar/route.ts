import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth/rbac';
import {
  iniciarReclasificacion,
  progresoReclasificacion,
} from '@/lib/inventario/reclasificar-base/job';

export const dynamic = 'force-dynamic';

const PERMISO = 'admin.base_productos';

/** GET — avance de la reclasificación en curso (o el resultado de la última). */
export async function GET() {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;
  return NextResponse.json({ progreso: progresoReclasificacion() });
}

/** POST { trimestre: 'Q42026' } — reclasifica la base según `categoriastock`, en segundo plano. */
export async function POST(request: NextRequest) {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;

  let body: { trimestre?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }

  const trimestre = String(body.trimestre ?? '').trim().toUpperCase();
  if (!/^Q[1-4]\d{4}$/.test(trimestre)) {
    return NextResponse.json({ error: 'Trimestre inválido (ej. Q42026)' }, { status: 400 });
  }

  const operador = guard.ctx.operador.nombrecompleto || guard.ctx.operador.operador;
  const inicio = iniciarReclasificacion(trimestre, operador);
  if (!inicio.ok) {
    return NextResponse.json({ error: inicio.error, progreso: inicio.progreso }, { status: 409 });
  }
  return NextResponse.json({ ok: true, progreso: inicio.progreso }, { status: 202 });
}
