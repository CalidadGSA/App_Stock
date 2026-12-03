import { createAdminClient } from '@/lib/supabase/server';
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

  const admin = await createAdminClient();
  const result = await getPorVencerListPayload({
    admin,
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

  const admin = await createAdminClient();
  const { data: row, error: rowError } = await admin
    .from('controles_vencimientos_detalle')
    .select('id, controles_vencimientos!inner(sucursal_id)')
    .eq('id', id)
    .maybeSingle();
  if (rowError) return NextResponse.json({ error: rowError.message }, { status: 500 });
  if (!row) return NextResponse.json({ error: 'Registro no encontrado' }, { status: 404 });
  const sucursalRow = (row as { controles_vencimientos?: { sucursal_id?: number } })
    .controles_vencimientos?.sucursal_id;
  if (String(sucursalRow) !== String(sucursalCookie)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  const { error } = await admin
    .from('controles_vencimientos_detalle')
    .update({ accion_observacion: trimmed || null })
    .eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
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

  const admin = await createAdminClient();

  const { data: row, error: rowError } = await admin
    .from('controles_vencimientos_detalle')
    .select('id, cantidad, cantidad_unidades, eliminado, devuelto, controles_vencimientos!inner(sucursal_id)')
    .eq('id', id)
    .maybeSingle();

  if (rowError) {
    return NextResponse.json({ error: rowError.message }, { status: 500 });
  }
  if (!row) return NextResponse.json({ error: 'Registro no encontrado' }, { status: 404 });

  const sucursalRow = (row as { controles_vencimientos?: { sucursal_id?: number } })
    .controles_vencimientos?.sucursal_id;
  if (String(sucursalRow) !== String(sucursalCookie)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  if (Number((row as { eliminado?: number }).eliminado ?? 0) === 1) {
    return NextResponse.json({ error: 'La línea fue eliminada' }, { status: 400 });
  }
  if (Number((row as { devuelto?: number }).devuelto ?? 0) === 1) {
    return NextResponse.json({ error: 'La línea ya fue devuelta' }, { status: 400 });
  }

  const cantidadActual = Number((row as { cantidad?: number }).cantidad ?? 0);
  const unidadesActual = Number((row as { cantidad_unidades?: number }).cantidad_unidades ?? 0);
  if (!(cantidadActual > 0) && !(unidadesActual > 0)) {
    return NextResponse.json({ error: 'El registro no tiene cantidad disponible' }, { status: 400 });
  }

  // Solo quedan unidades sueltas: se marca vendida la línea entera. El historial de ventas es
  // en cajas, así que esta venta se registra con 0 cajas.
  if (!(cantidadActual > 0)) {
    const { data: liquidadas, error: liqError } = await admin
      .from('controles_vencimientos_detalle')
      .update({ vendido: 1, cantidad_unidades: 0 })
      .eq('id', id)
      .eq('cantidad_unidades', unidadesActual)
      .eq('vendido', 0)
      .select('id');
    if (liqError) return NextResponse.json({ error: liqError.message }, { status: 500 });
    if (!liquidadas || liquidadas.length === 0) {
      return NextResponse.json(
        { error: 'La línea cambió mientras se procesaba (otro usuario la actualizó). Actualizá el listado.' },
        { status: 409 }
      );
    }
    const { error: ventaUnidadesErr } = await admin.from('vencimientos_detalle_ventas').insert({
      detalle_id: id,
      cantidad_vendida: 0,
      cantidad_restante_despues: 0,
      linea_vendida_completa: 1,
      usuario_id: operador.idoperador,
      sucursal_id: parseInt(sucursalCookie, 10),
    });
    if (ventaUnidadesErr) console.error('vencimientos_detalle_ventas insert:', ventaUnidadesErr);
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
  const { data: actualizados, error } = await admin
    .from('controles_vencimientos_detalle')
    .update(payload)
    .eq('id', id)
    .eq('cantidad', cantidadActual)
    .eq('vendido', 0)
    .select('id');
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!actualizados || actualizados.length === 0) {
    return NextResponse.json(
      { error: 'La línea cambió mientras se procesaba (otro usuario la actualizó). Actualizá el listado.' },
      { status: 409 }
    );
  }

  const restanteFinal = Math.max(0, nuevoRestante);
  const { error: ventaErr } = await admin.from('vencimientos_detalle_ventas').insert({
    detalle_id: id,
    cantidad_vendida: cantidadAplicar,
    cantidad_restante_despues: restanteFinal,
    linea_vendida_completa: restanteFinal <= 0 && !(unidadesActual > 0) ? 1 : 0,
    usuario_id: operador.idoperador,
    sucursal_id: parseInt(sucursalCookie, 10),
  });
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
