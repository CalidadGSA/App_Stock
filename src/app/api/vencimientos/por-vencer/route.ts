import { execute, insertRows, query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { NextRequest, NextResponse } from 'next/server';
import { getPorVencerListPayload, parseSortKeyPorVencerList, parseVistaPorVencerList } from '@/lib/vencimientos-por-vencer-list';
import { parsePaginationParams } from '@/lib/api/pagination';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/** GET /api/vencimientos/por-vencer — **solo sucursal actual** (cookie). Sin `consolidado`; para multi-sucursal usar `/api/vencimientos/por-vencer/consolidado`. */
export async function GET(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  if (searchParams.get('consolidado') === '1') {
    return NextResponse.json(
      {
        error: 'El listado consolidado usa /api/vencimientos/por-vencer/consolidado.',
      },
      { status: 400 }
    );
  }

  const sucursalCookie = await getSucursalIdSesion();
  if (!sucursalCookie) {
    return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  }

  const days = Math.min(Math.max(parseInt(searchParams.get('days') ?? '30', 10) || 30, 1), 365);
  const daysMinRaw = parseInt(searchParams.get('daysMin') ?? '0', 10);
  const daysMin = Number.isNaN(daysMinRaw) ? 0 : Math.max(0, Math.min(daysMinRaw, days));
  const vista = parseVistaPorVencerList(searchParams.get('vista'));
  const pagination = parsePaginationParams(searchParams);
  const mesVencRaw = parseInt(searchParams.get('mes_venc') ?? '', 10);
  const anioVencRaw = parseInt(searchParams.get('anio_venc') ?? '', 10);

  const result = await getPorVencerListPayload({
    consolidado: false,
    sucursalCookie,
    sucursalFiltroNum: NaN,
    days,
    daysMin,
    catMacroFiltro: String(searchParams.get('cat_macro') ?? '').trim(),
    categoriaFiltro: String(searchParams.get('categoria') ?? '').trim(),
    laboratorioFiltro: String(searchParams.get('laboratorio') ?? '').trim(),
    vista,
    aplicarFiltrosPadronEnServidor: true,
    page: pagination.page,
    pageSize: pagination.pageSize,
    unpaginated: pagination.unpaginated,
    busqueda: String(searchParams.get('busqueda') ?? '').trim(),
    mesVenc: Number.isFinite(mesVencRaw) && mesVencRaw > 0 ? mesVencRaw : undefined,
    anioVenc: Number.isFinite(anioVencRaw) && anioVencRaw > 0 ? anioVencRaw : undefined,
    soloConVentasDetectadas: searchParams.get('solo_con_ventas') === '1',
    sortBy: parseSortKeyPorVencerList(searchParams.get('sortBy')),
    sortDir: searchParams.get('sortDir') === 'desc' ? 'desc' : 'asc',
    agruparFilas: true,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result.payload);
}

/** PATCH /api/vencimientos/por-vencer - guarda acción/observación por línea */
export async function PATCH(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalCookie = await getSucursalIdSesion();
  if (!sucursalCookie) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const body = (await request.json().catch(() => null)) as
    | { id?: string; accion_observacion?: unknown }
    | null;
  const id = String(body?.id ?? '').trim();
  if (!id) return NextResponse.json({ error: 'id requerido' }, { status: 400 });
  const texto =
    typeof body?.accion_observacion === 'string'
      ? body.accion_observacion
      : String(body?.accion_observacion ?? '');
  const trimmed = texto.trim();

  let row: {  sucursal_id: number } | null;
  try {
    row = await queryOne(
      `select d.id, c.sucursal_id
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where d.id = $1::uuid`,
      [id]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!row) return NextResponse.json({ error: 'Registro no encontrado' }, { status: 404 });
  if (String(row.sucursal_id) !== String(sucursalCookie)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  await execute('update controles_vencimientos_detalle set accion_observacion = $1 where id = $2::uuid', [
    trimmed || null,
    id,
  ]);
  return NextResponse.json({ ok: true, accion_observacion: trimmed || null });
}

/**
 * DELETE /api/vencimientos/por-vencer?id=&cantidad= — marca cajas vendidas (manual).
 * Las unidades sueltas (fraccionables) no se venden de a una: una línea que ya no tiene cajas
 * se liquida entera, y vender todas las cajas de una línea con unidades no la cierra.
 */
export async function DELETE(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalCookie = await getSucursalIdSesion();
  if (!sucursalCookie) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id requerido' }, { status: 400 });
  const cantidadParam = searchParams.get('cantidad');
  const cantidadVenta = cantidadParam ? parseInt(cantidadParam, 10) : null;
  if (cantidadParam && (!Number.isFinite(cantidadVenta) || (cantidadVenta ?? 0) <= 0)) {
    return NextResponse.json({ error: 'cantidad inválida' }, { status: 400 });
  }

  let row: { cantidad: number | null; cantidad_unidades: number | null; eliminado: number | null; devuelto: number | null; sucursal_id: number } | null;
  try {
    row = await queryOne(
      `select d.id, d.cantidad, d.cantidad_unidades, d.eliminado, d.devuelto, c.sucursal_id
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where d.id = $1::uuid`,
      [id]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!row) return NextResponse.json({ error: 'Registro no encontrado' }, { status: 404 });
  if (String(row.sucursal_id) !== String(sucursalCookie)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  if (Number(row.eliminado ?? 0) === 1) {
    return NextResponse.json({ error: 'La línea fue eliminada' }, { status: 400 });
  }
  if (Number(row.devuelto ?? 0) === 1) {
    return NextResponse.json({ error: 'La línea ya fue devuelta' }, { status: 400 });
  }

  const cantidadActual = Number(row.cantidad ?? 0);
  const unidadesActual = Number(row.cantidad_unidades ?? 0);
  if (!(cantidadActual > 0) && !(unidadesActual > 0)) {
    return NextResponse.json({ error: 'El registro no tiene cantidad disponible' }, { status: 400 });
  }

  // Solo quedan unidades sueltas: se marca vendida la línea entera. Se registra con 0 cajas y las
  // unidades en `unidades_vendidas` (migración 052), para poder valorizarlas después.
  if (!(cantidadActual > 0)) {
    const liquidadas = await query(
      `update controles_vencimientos_detalle set vendido = 1, cantidad_unidades = 0
        where id = $1::uuid and cantidad_unidades = $2 and vendido = 0
        returning id`,
      [id, unidadesActual]
    );
    if (liquidadas.length === 0) {
      return NextResponse.json(
        { error: 'La línea cambió mientras se procesaba (otro usuario la actualizó). Actualizá el listado.' },
        { status: 409 }
      );
    }
    await insertRows('vencimientos_detalle_ventas', [{
      detalle_id: id,
      cantidad_vendida: 0,
      unidades_vendidas: unidadesActual,
      cantidad_restante_despues: 0,
      linea_vendida_completa: 1,
      usuario_id: operador.idoperador,
      sucursal_id: parseInt(sucursalCookie, 10),
    }]).catch((e: unknown) => console.error('vencimientos_detalle_ventas insert:', e));
    return NextResponse.json({ ok: true, cantidad_vendida: 0, cantidad_restante: 0, unidades_restantes: 0 });
  }

  const cantidadAplicar = cantidadVenta ?? cantidadActual;
  if (cantidadAplicar > cantidadActual) {
    return NextResponse.json(
      { error: `La cantidad a vender no puede ser mayor a ${cantidadActual}` },
      { status: 400 }
    );
  }

  const nuevoRestante = cantidadActual - cantidadAplicar;
  // Sin cajas pero con unidades sueltas, la línea sigue abierta hasta venderlas.
  const payload =
    nuevoRestante > 0
      ? { cantidad: nuevoRestante }
      : unidadesActual > 0
        ? { cantidad: 0 }
        : { vendido: 1, cantidad: 0 };

  // Bloqueo optimista: si otra pestaña/usuario ya descontó esta línea entre el SELECT y el
  // UPDATE, `cantidad` no coincide y no se aplica (evita vender dos veces el mismo stock).
  const sets = Object.keys(payload).map((k, i) => `${k} = $${i + 3}`);
  const actualizados = await query(
    `update controles_vencimientos_detalle set ${sets.join(', ')}
      where id = $1::uuid and cantidad = $2 and vendido = 0
      returning id`,
    [id, cantidadActual, ...Object.values(payload)]
  );
  if (actualizados.length === 0) {
    return NextResponse.json(
      { error: 'La línea cambió mientras se procesaba (otro usuario la actualizó). Actualizá el listado.' },
      { status: 409 }
    );
  }

  const restanteFinal = Math.max(0, nuevoRestante);
  const ventaErr = await insertRows('vencimientos_detalle_ventas', [{
    detalle_id: id,
    cantidad_vendida: cantidadAplicar,
    cantidad_restante_despues: restanteFinal,
    linea_vendida_completa: restanteFinal <= 0 && !(unidadesActual > 0) ? 1 : 0,
    usuario_id: operador.idoperador,
    sucursal_id: parseInt(sucursalCookie, 10),
  }]).then(
    () => null,
    (e: unknown) => ({ message: e instanceof Error ? e.message : String(e) })
  );
  if (ventaErr) {
    console.error('vencimientos_detalle_ventas insert:', ventaErr);
    return NextResponse.json(
      {
        error: `Actualizado el stock pero no se pudo registrar el historial de venta: ${ventaErr.message}`,
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    cantidad_vendida: cantidadAplicar,
    cantidad_restante: restanteFinal,
    unidades_restantes: unidadesActual,
  });
}
