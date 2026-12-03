import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/auth/rbac';
import { marcarExclusionDiferencias } from '@/lib/inventario/excluir-diferencias';

export const dynamic = 'force-dynamic';

/**
 * POST /api/inventario/diferencias/excluir-metricas { ids: string[], excluir: boolean, motivo? }
 * Excluye (o vuelve a incluir) diferencias de los KPIs y métricas. Al excluir, el motivo es
 * obligatorio: queda registrado con quién y cuándo.
 */
export async function POST(request: Request) {
  const guard = await requirePermission('inventario.excluir_diferencias');
  if (!guard.ok) return guard.response;

  const body = (await request.json().catch(() => ({}))) as { ids?: unknown; excluir?: unknown; motivo?: unknown };
  const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : [];
  if (ids.length === 0) return NextResponse.json({ error: 'Elegí al menos una diferencia' }, { status: 400 });
  if (ids.length > 500) return NextResponse.json({ error: 'Como máximo 500 diferencias por vez' }, { status: 400 });
  const excluir = body.excluir !== false;
  const motivo = String(body.motivo ?? '').trim();
  if (excluir && motivo.length < 3) {
    return NextResponse.json({ error: 'Escribí el motivo de la exclusión' }, { status: 400 });
  }

  try {
    const admin = await createAdminClient();
    const r = await marcarExclusionDiferencias(admin, {
      ids,
      excluir,
      motivo: excluir ? motivo : null,
      operadorId: guard.ctx.operador.idoperador,
    });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'No se pudo actualizar' },
      { status: 500 }
    );
  }
}
