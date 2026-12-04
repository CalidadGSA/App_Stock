import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  createOperadorSessionCookie,
  getOperadorSession,
} from '@/lib/auth/session';
import { queryOne } from '@/lib/db/app-db';

/**
 * POST /api/auth/revoke-other-sessions
 * Incrementa operadores.session_version y reemite la cookie del dispositivo actual.
 * Las cookies de otros dispositivos quedan inválidas.
 */
export async function POST() {
  const session = await getOperadorSession();
  if (!session) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  let fila: { session_version: number } | null;
  try {
    // Un solo update: incrementa en la base, sin carrera entre lectura y escritura.
    fila = await queryOne<{ session_version: number }>(
      `update operadores
          set session_version = coalesce(session_version, 0) + 1
        where idoperador = $1 and activo = 'S'
        returning session_version`,
      [session.idoperador]
    );
  } catch (e) {
    console.error('revoke-other-sessions:', e instanceof Error ? e.message : e);
    return NextResponse.json(
      { error: 'No se pudo cerrar sesiones en otros dispositivos' },
      { status: 500 }
    );
  }

  if (!fila) {
    return NextResponse.json({ error: 'Operador no encontrado o inactivo' }, { status: 403 });
  }

  const nextVersion = Number(fila.session_version);

  const cookieStore = await cookies();
  const operadorCookie = createOperadorSessionCookie({
    idoperador: session.idoperador,
    operador: session.operador,
    nombrecompleto: session.nombrecompleto,
    rol: session.rol,
    session_version: nextVersion,
  });
  cookieStore.set(operadorCookie.name, operadorCookie.value, operadorCookie.options);

  return NextResponse.json({
    ok: true,
    session_version: nextVersion,
    message: 'Se cerró la sesión en los demás dispositivos. Este dispositivo sigue conectado.',
  });
}
