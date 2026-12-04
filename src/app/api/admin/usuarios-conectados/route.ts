import { NextResponse } from 'next/server';
import { queryOne } from '@/lib/db/app-db';
import { getOperadorRbacContext, isSuperAdminContext } from '@/lib/auth/rbac';
import { presenceOnlineSinceIso } from '@/lib/auth/presence';

/** GET /api/admin/usuarios-conectados — cantidad de operadores con presencia reciente (solo superadmin). */
export async function GET() {
  const ctx = await getOperadorRbacContext();
  if (!ctx) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }
  if (!isSuperAdminContext(ctx)) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
  }

  const since = presenceOnlineSinceIso();

  let count: number;
  try {
    const fila = await queryOne<{ n: number }>(
      'select count(*)::int as n from operador_presencia where last_seen_at >= $1',
      [since]
    );
    count = fila?.n ?? 0;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('operador_presencia')) {
      return NextResponse.json({
        conectados: 0,
        since,
        error: 'Falta migrar operador_presencia (022_operador_presencia.sql)',
      });
    }
    console.error('usuarios-conectados:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  return NextResponse.json({
    conectados: count,
    since,
  });
}
