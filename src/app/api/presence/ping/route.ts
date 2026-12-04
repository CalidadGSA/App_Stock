import { NextResponse } from 'next/server';
import { execute, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';

function nombreNoVacio(...candidatos: Array<string | null | undefined>): string | null {
  for (const c of candidatos) {
    const s = String(c ?? '').trim();
    if (s) return s;
  }
  return null;
}

/** POST /api/presence/ping — marca al operador autenticado como activo. */
export async function POST() {
  const operador = await getOperadorSession();
  if (!operador) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  const idoperador = Number(operador.idoperador);
  if (!Number.isFinite(idoperador)) {
    return NextResponse.json({ error: 'Sesión inválida' }, { status: 401 });
  }

  const now = new Date().toISOString();

  // Fuente de verdad: tabla operadores (la cookie puede traer nombrecompleto vacío).
  const rowOp = await queryOne<{ nombrecompleto: string | null; operador: string | null }>(
    'select nombrecompleto, operador from operadores where idoperador = $1',
    [idoperador]
  ).catch((e: unknown) => {
    console.error('presence ping operadores:', e instanceof Error ? e.message : e);
    return null;
  });

  const nombrecompleto = nombreNoVacio(
    rowOp?.nombrecompleto,
    rowOp?.operador,
    operador.nombrecompleto,
    operador.operador
  );

  try {
    // Sin nombre no se pisa el que ya estaba guardado.
    await execute(
      `insert into operador_presencia (idoperador, last_seen_at, updated_at, nombrecompleto)
       values ($1, $2, $2, $3)
       on conflict (idoperador) do update
          set last_seen_at = excluded.last_seen_at,
              updated_at = excluded.updated_at,
              nombrecompleto = coalesce(excluded.nombrecompleto, operador_presencia.nombrecompleto)`,
      [idoperador, now, nombrecompleto]
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('presence ping:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  return NextResponse.json({ ok: true, at: now, nombrecompleto });
}
