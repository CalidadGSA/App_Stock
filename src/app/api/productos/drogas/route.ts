import { NextRequest, NextResponse } from 'next/server';
import { getOperadorSession } from '@/lib/auth/session';
import { getDrogasProductosOnze } from '@/lib/legacy-db/onze-medicamentos';

const MAX_IDS = 20_000;

/**
 * POST /api/productos/drogas { ids: string[] } → { data: { [idproducto]: "droga1 + droga2" } }
 * Drogas de Onze (`enldrogas` + `drogas`). Los productos sin droga cargada no vienen en `data`.
 */
export async function POST(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  let body: { ids?: unknown };
  try {
    body = (await request.json()) as { ids?: unknown };
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  if (!Array.isArray(body.ids)) {
    return NextResponse.json({ error: 'ids requerido' }, { status: 400 });
  }
  const ids = body.ids.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, MAX_IDS);

  const { drogas, ok, error } = await getDrogasProductosOnze(ids);
  if (!ok) {
    return NextResponse.json({ error: error ?? 'Onze no disponible' }, { status: 503 });
  }
  return NextResponse.json({ data: Object.fromEntries(drogas) });
}
