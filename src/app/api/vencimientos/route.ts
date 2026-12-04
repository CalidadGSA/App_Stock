import { embed, insertRows, query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { listarOperadoresDeControlesVencimientos } from '@/lib/controles-operadores-opciones';
import { NextRequest, NextResponse } from 'next/server';
import { parsePaginationParams } from '@/lib/api/pagination';
import { parseYmdCalendario, rangoFechasArgentinaIso } from '@/lib/utils';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';
import { getOperadorRbacContext, hasPermission } from '@/lib/auth/rbac';

/** GET /api/vencimientos - listar controles de vencimientos (con paginación y filtros) */
export async function GET(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const { searchParams } = new URL(request.url);
  // Valida page/pageSize (NaN o tamaños enormes traían toda la tabla).
  const { page, pageSize } = parsePaginationParams(searchParams);
  // Fechas inválidas se ignoran (antes rompían la consulta con 500).
  const desde = parseYmdCalendario(searchParams.get('desde')) ? searchParams.get('desde') : null;
  const hasta = parseYmdCalendario(searchParams.get('hasta')) ? searchParams.get('hasta') : null;
  const estado = searchParams.get('estado');
  const operadorRaw = String(searchParams.get('operador') ?? '').trim();
  const operadorId = operadorRaw ? parseInt(operadorRaw, 10) : NaN;

  const params: unknown[] = [parseInt(sucursalId, 10)];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filtros = ['c.sucursal_id = $1'];

  // Límites en días calendario Argentina (fecha_inicio es timestamptz).
  if (desde) {
    filtros.push(`c.fecha_inicio >= ${p(rangoFechasArgentinaIso(desde, desde).desdeIso)}::timestamptz`);
  }
  if (hasta) {
    filtros.push(`c.fecha_inicio <= ${p(rangoFechasArgentinaIso(hasta, hasta).hastaIso)}::timestamptz`);
  }
  if (estado === 'en_progreso' || estado === 'cerrado') {
    filtros.push(`c.estado = ${p(estado)}`);
  }
  if (Number.isFinite(operadorId) && operadorId > 0) {
    filtros.push(`c.usuario_id = ${p(operadorId)}`);
  }
  const where = filtros.join(' and ');
  const paramsFiltro = [...params];

  const from = (page - 1) * pageSize;

  let data: Record<string, unknown>[];
  let total: number;
  let operadores: Awaited<ReturnType<typeof listarOperadoresDeControlesVencimientos>>;
  try {
    const [filas, conteo, ops] = await Promise.all([
      query(
        `select c.*,
                ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')},
                ${embed('operadores', ['nombrecompleto'], 'idoperador', 'c.usuario_id')}
           from controles_vencimientos c
          where ${where}
          order by c.created_at desc, c.id
          limit ${p(pageSize)} offset ${p(from)}`,
        params
      ),
      queryOne<{ n: number }>(`select count(*)::int as n from controles_vencimientos c where ${where}`, paramsFiltro),
      listarOperadoresDeControlesVencimientos(sucursalId),
    ]);
    data = filas;
    total = conteo?.n ?? filas.length;
    operadores = ops;
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  // La pantalla muestra la cruz para eliminar solo a quien tiene el permiso.
  const rbac = await getOperadorRbacContext();
  return NextResponse.json({
    data,
    total,
    page,
    pageSize,
    operadores,
    puede_eliminar: rbac ? hasPermission(rbac, 'vencimientos.eliminar') : false,
  });
}

export async function POST(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  type CrearBody = { observaciones?: string; categoria_macro?: 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS' | null };
  let body: CrearBody;
  try {
    body = (await request.json()) as CrearBody;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  const categoriaMacro = body.categoria_macro ?? null;
  if (categoriaMacro && !['FARMA', 'BIENESTAR', 'PSICOTROPICOS'].includes(categoriaMacro)) {
    return NextResponse.json({ error: 'Categoría macro no válida' }, { status: 400 });
  }

  let data: Record<string, unknown> | undefined;
  try {
    [data] = await insertRows(
      'controles_vencimientos',
      [
        {
          sucursal_id: parseInt(sucursalId, 10),
          usuario_id: operador.idoperador,
          observaciones: body.observaciones ?? null,
          categoria_macro: categoriaMacro,
        },
      ],
      { returning: '*' }
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  return NextResponse.json({ data }, { status: 201 });
}
