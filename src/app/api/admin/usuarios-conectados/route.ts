import { NextResponse } from 'next/server';
import { query } from '@/lib/db/app-db';
import { getOperadorRbacContext, isSuperAdminContext } from '@/lib/auth/rbac';
import { presenceOnlineSinceIso } from '@/lib/auth/presence';

export type UsuarioConectado = {
  idoperador: number;
  nombrecompleto: string;
  last_seen_at: string;
};

/** GET /api/admin/usuarios-conectados — operadores con presencia reciente (solo superadmin). */
export async function GET() {
  const ctx = await getOperadorRbacContext();
  if (!ctx) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }
  if (!isSuperAdminContext(ctx)) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
  }

  const since = presenceOnlineSinceIso();

  let operadores: UsuarioConectado[];
  try {
    // Una sola lectura indexada sobre una tabla chica (1 fila por operador).
    // El nombre ya está denormalizado en presencia: no hace falta join a operadores.
    const filas = await query<{
      idoperador: number;
      nombrecompleto: string | null;
      last_seen_at: string | Date;
    }>(
      `select idoperador, nombrecompleto, last_seen_at
         from operador_presencia
        where last_seen_at >= $1
        order by coalesce(nullif(trim(nombrecompleto), ''), 'Operador ' || idoperador::text)`,
      [since]
    );
    operadores = filas.map((f) => ({
      idoperador: Number(f.idoperador),
      nombrecompleto:
        String(f.nombrecompleto ?? '').trim() || `Operador ${f.idoperador}`,
      last_seen_at:
        f.last_seen_at instanceof Date
          ? f.last_seen_at.toISOString()
          : String(f.last_seen_at),
    }));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('operador_presencia')) {
      return NextResponse.json({
        conectados: 0,
        operadores: [] as UsuarioConectado[],
        since,
        error: 'Falta migrar operador_presencia (022_operador_presencia.sql)',
      });
    }
    console.error('usuarios-conectados:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  return NextResponse.json({
    conectados: operadores.length,
    operadores,
    since,
  });
}
