import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/auth/rbac';
import { correrPadronSync, estadoPadronSync, type FasePadronSync } from '@/lib/padron-sync/padron-sync';

export const dynamic = 'force-dynamic';
export const maxDuration = 900;

/** GET /api/admin/padron-productos/sync — corrida en curso (si hay) y la última terminada. */
export async function GET() {
  const guard = await requirePermission('admin.padron_productos');
  if (!guard.ok) return guard.response;
  try {
    return NextResponse.json({ ok: true, ...(await estadoPadronSync()) });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'No se pudo leer el estado del sync' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/padron-productos/sync { phase?: 'all'|'plexdr'|'proveedores', force?: boolean }
 * Sincroniza padron_final desde plexdr y proveedores Onze (misma lógica que Abastecimiento).
 * 409 si ya hay una corrida en curso y no se pidió `force`; 499 si se cerró la pestaña.
 */
export async function POST(request: NextRequest) {
  const guard = await requirePermission('admin.padron_productos');
  if (!guard.ok) return guard.response;

  const body = (await request.json().catch(() => ({}))) as { force?: boolean; phase?: string };
  const p = String(body.phase ?? 'all').trim().toLowerCase();
  const phase: FasePadronSync = p === 'plexdr' || p === 'proveedores' ? p : 'all';
  const operador = guard.ctx.operador;
  const requestedBy = `${operador.nombrecompleto || operador.operador} (gestionstock)`;

  try {
    const r = await correrPadronSync({ phase, force: Boolean(body.force), requestedBy, signal: request.signal });
    if (r.tipo === 'ya_en_curso') {
      return NextResponse.json(
        {
          ok: false,
          code: 'ALREADY_RUNNING',
          runId: r.runId,
          message: `Ya hay un sync en curso (#${r.runId}). Conviene esperar a que termine. Si empezás otra, la anterior queda marcada como reemplazada pero puede seguir trabajando.`,
        },
        { status: 409 }
      );
    }
    const respuesta = {
      ok: r.ok,
      runId: r.runId,
      phase: r.phase,
      durationMs: r.durationMs,
      plexdr: r.plexdr,
      proveedoresOnze: r.proveedoresOnze,
      ...(r.ok
        ? {}
        : {
            failedPhase: r.failures.map((f) => f.phase).join(','),
            error: r.failures.map((f) => f.error).join(' · '),
            partial: Boolean(r.plexdr || r.proveedoresOnze),
            failures: r.failures,
          }),
    };
    return NextResponse.json(respuesta, { status: r.cancelado ? 499 : r.ok ? 200 : 500 });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'Error al sincronizar el padrón' },
      { status: 500 }
    );
  }
}
