import { execute, query } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import { idsDuplicadosMasViejosADescartar } from '@/lib/inventario/ajustes-duplicados';
import { rangoUtcAjustesInventario } from '@/lib/inventario/ajustes-query-fecha';
import { NextRequest, NextResponse } from 'next/server';

type Body = {
  sucursal_id?: number | string;
  desde?: string;
  hasta?: string;
  origen?: 'Sucursal' | 'Auditoria' | 'todos' | null;
};

/** POST — marca como ajustadas las diferencias repetidas más viejas (queda la más reciente). */
export async function POST(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const guard = await requirePermission('admin.ajustes');
  if (!guard.ok) return guard.response;

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }

  const sucursalId = parseInt(String(body.sucursal_id ?? ''), 10);
  const desde = String(body.desde ?? '').trim();
  const hasta = String(body.hasta ?? '').trim();
  const origen = body.origen ?? 'todos';

  if (!Number.isFinite(sucursalId) || !desde || !hasta) {
    return NextResponse.json(
      { error: 'sucursal_id, desde y hasta son requeridos' },
      { status: 400 }
    );
  }

  const { desdeIso, hastaIso } = rangoUtcAjustesInventario(desde, hasta);

  const params: unknown[] = [sucursalId, desdeIso, hastaIso];
  let filtroOrigen = '';
  if (origen === 'Sucursal' || origen === 'Auditoria') {
    params.push(origen);
    filtroOrigen = ' and c.origen = $4';
  }

  type Row = {
    id: string;
    producto_id_sistema: string;
    codigo_barras: string | null;
    fecha_registro: string | null;
    fecha_fin_control: string | null;
  };

  let items: Row[];
  try {
    items = await query<Row>(
      `select d.id, d.producto_id_sistema, d.codigo_barras, d.fecha_registro, c.fecha_fin as fecha_fin_control
         from controles_inventario_detalle d
         join controles_inventario c on c.id = d.control_id
        where c.sucursal_id = $1 and c.estado = 'cerrado' and c.fecha_fin is not null
          and c.fecha_fin >= $2::timestamptz and c.fecha_fin <= $3::timestamptz
          and d.con_diferencias = 1 and d.ajustado = 0${filtroOrigen}`,
      params
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const idsDescartar = idsDuplicadosMasViejosADescartar(items);
  if (idsDescartar.length === 0) {
    return NextResponse.json({
      ok: true,
      descartados: 0,
      grupos_con_repetidos: 0,
      conservados: items.length,
    });
  }

  // estado: 'descartado' deja registro de que la fila no fue realmente exportada/corregida
  // (solo descartada por ser una diferencia repetida más vieja), para que no habilite
  // la línea para una futura auditoría.
  try {
    await execute(
      `update controles_inventario_detalle set ajustado = 1, estado = 'descartado' where id = any($1::uuid[])`,
      [idsDescartar]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const gruposConRepetidos = new Set(
    items
      .filter((d) =>
        items.some(
          (o) =>
            o.id !== d.id &&
            o.producto_id_sistema === d.producto_id_sistema &&
            String(o.codigo_barras ?? '') === String(d.codigo_barras ?? '')
        )
      )
      .map((d) => `${d.producto_id_sistema}::${d.codigo_barras ?? ''}`)
  ).size;

  return NextResponse.json({
    ok: true,
    descartados: idsDescartar.length,
    grupos_con_repetidos: gruposConRepetidos,
    conservados: items.length - idsDescartar.length,
  });
}
