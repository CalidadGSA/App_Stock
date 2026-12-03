import { createAdminClient } from '@/lib/supabase/server';
import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import { serializarCsvAjuste, type FormatoCsvAjuste } from '@/lib/csv-ajuste';
import { rangoUtcAjustesInventario } from '@/lib/inventario/ajustes-query-fecha';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import { formatDateForFilename } from '@/lib/utils';
import { NextRequest, NextResponse } from 'next/server';

const LOTE_LECTURA = 1000;
const LOTE_INSERT = 500;
/** Ids por update: cada uuid ocupa ~40 caracteres en la URL. */
const LOTE_IDS = 150;

function etiquetaOrigenArchivoAjuste(origen: string | null): string {
  if (origen === 'Sucursal') return 'SUCURSAL';
  if (origen === 'Auditoria') return 'AUDITORIA';
  return 'TODOS';
}

/** GET /api/inventario/export - exporta diferencias de inventario a CSV (solo admin) */
export async function GET(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const guard = await requirePermission('admin.ajustes');
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const sucursalIdParam = searchParams.get('sucursal_id');
  const desde = searchParams.get('desde');
  const hasta = searchParams.get('hasta');
  const origen = searchParams.get('origen'); // 'Sucursal' | 'Auditoria' | null
  const formatoParam = searchParams.get('formato');
  const formato: FormatoCsvAjuste =
    formatoParam === 'legacy'
      ? 'legacy'
      : formatoParam === 'import'
        ? 'import'
        : 'gsa';

  if (!sucursalIdParam || !desde || !hasta) {
    return NextResponse.json(
      { error: 'sucursal_id, desde y hasta son requeridos' },
      { status: 400 }
    );
  }

  const sucursalId = parseInt(sucursalIdParam, 10);
  if (Number.isNaN(sucursalId)) {
    return NextResponse.json({ error: 'sucursal_id inválido' }, { status: 400 });
  }

  const admin = await createAdminClient();

  // Obtener nombre de sucursal
  const { data: sucursal, error: sucError } = await admin
    .from('sucursales')
    .select('nombrefantasia')
    .eq('sucursal', sucursalId)
    .maybeSingle();

  if (sucError || !sucursal) {
    return NextResponse.json({ error: 'Sucursal no encontrada' }, { status: 404 });
  }

  const { desdeIso, hastaIso } = rangoUtcAjustesInventario(desde, hasta);

  type Row = {
    id: string;
    producto_id_sistema: string;
    codigo_barras: string | null;
    stock_sist_cajas?: number | null;
    stock_sist_unidades?: number | null;
    stock_real_cajas?: number | null;
    stock_real_unidades?: number | null;
    con_diferencias?: number | null;
    ajustado?: number | null;
    estado?: string | null;
    // join
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    controles_inventario?: { origen?: string } | any;
  };

  // PostgREST corta en 1000 filas aunque se pida más: se pagina para no exportar un archivo incompleto.
  const detalles: Row[] = [];
  for (let offset = 0; ; offset += LOTE_LECTURA) {
    let query = admin
      .from('controles_inventario_detalle')
      .select(
        'id, producto_id_sistema, codigo_barras, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades, con_diferencias, ajustado, estado, controles_inventario!inner(fecha_inicio, fecha_fin, sucursal_id, origen, estado)'
      )
      .eq('controles_inventario.sucursal_id', sucursalId)
      .eq('controles_inventario.estado', 'cerrado')
      .not('controles_inventario.fecha_fin', 'is', null)
      .gte('controles_inventario.fecha_fin', desdeIso)
      .lte('controles_inventario.fecha_fin', hastaIso)
      .eq('con_diferencias', 1)
      .eq('ajustado', 0);

    if (origen === 'Sucursal' || origen === 'Auditoria') {
      query = query.eq('controles_inventario.origen', origen);
    }

    const { data, error: detError } = await query
      .order('id', { ascending: true })
      .range(offset, offset + LOTE_LECTURA - 1);

    if (detError) {
      return NextResponse.json({ error: detError.message }, { status: 500 });
    }
    const lote = (data ?? []) as Row[];
    detalles.push(...lote);
    if (lote.length < LOTE_LECTURA) break;
  }

  const filasDet: {
    idDetalle: string;
    idProducto: string;
    codigo: string;
    diffCajas: number;
    diffUnidades: number;
    origenControl: string;
    estadoPrevio: string | null;
  }[] = [];

  for (const d of detalles) {
    if (d.ajustado === 1) continue;
    const sistC = d.stock_sist_cajas ?? 0;
    const sistU = d.stock_sist_unidades ?? 0;
    const realC = d.stock_real_cajas ?? 0;
    const realU = d.stock_real_unidades ?? 0;

    const deltaC = realC - sistC;
    const deltaU = realU - sistU;

    if (deltaC === 0 && deltaU === 0) continue;

    const origenControl =
      d.controles_inventario && typeof d.controles_inventario === 'object'
        ? (d.controles_inventario.origen as string | undefined) ?? 'Sucursal'
        : 'Sucursal';

    filasDet.push({
      idDetalle: d.id,
      idProducto: d.producto_id_sistema,
      codigo: d.codigo_barras ?? '',
      diffCajas: deltaC,
      diffUnidades: deltaU,
      origenControl,
      estadoPrevio: d.estado ?? null,
    });
  }

  const filasCsv = filasDet.map((r) => ({
    idproducto: r.idProducto ?? '',
    codigo_barras: r.codigo ?? '',
    diferencia_cajas: r.diffCajas,
    diferencia_unidades: r.diffUnidades,
  }));
  const omitirUnidades = await esSucursalDrogueria(admin, sucursalId);
  const csv = serializarCsvAjuste(filasCsv, formato, { omitirUnidades });

  const sucursalNombre = (sucursal as { nombrefantasia: string }).nombrefantasia;
  const safeNombre = sucursalNombre.replace(/[^A-Za-z0-9 _-]/g, '');
  const sufijoOrigen = etiquetaOrigenArchivoAjuste(origen);
  const filename = `Inventario ${safeNombre} ${formatDateForFilename(desde)} a ${formatDateForFilename(hasta)} ${sufijoOrigen}.csv`;

  // Marcar detalles como ajustados y registrar en tablas de ajustes.
  // Si algo falla, devolvemos error para no dejar un CSV exportado sin reflejo en la base.
  if (filasDet.length > 0) {
    const { data: ajuste, error: ajusteError } = await admin
      .from('ajustes')
      .insert({
        sucursal_id: sucursalId,
        usuario_id: operador.idoperador,
        fecha_desde: desde,
        fecha_hasta: hasta,
        archivo_nombre: filename,
      })
      .select()
      .single();

    if (ajusteError || !ajuste) {
      return NextResponse.json(
        { error: ajusteError?.message ?? 'Error al registrar el ajuste exportado' },
        { status: 500 }
      );
    }

    const ajusteId = ajuste.id as string;
    const detallesRows = filasDet.map((r) => ({
      ajuste_id: ajusteId,
      detalle_id: r.idDetalle,
      idproducto: r.idProducto,
      codigo_barras: r.codigo,
      diferencia_cajas: r.diffCajas,
      diferencia_unidades: r.diffUnidades,
    }));

    // Líneas ya marcadas como ajustadas, para poder deshacer si algo falla a mitad de camino.
    const marcadas: typeof filasDet = [];

    // Si falla cualquier paso, se deshace todo: un ajuste a medias quedaba en el historial con un
    // CSV descargable que nunca se entregó, y las líneas seguían pendientes (se exportaban de nuevo).
    const fallar = async (mensaje: string) => {
      for (const estadoPrevio of new Set(marcadas.map((r) => r.estadoPrevio))) {
        const ids = marcadas.filter((r) => r.estadoPrevio === estadoPrevio).map((r) => r.idDetalle);
        for (let i = 0; i < ids.length; i += LOTE_IDS) {
          await admin
            .from('controles_inventario_detalle')
            .update({ estado: estadoPrevio, ajustado: 0 })
            .in('id', ids.slice(i, i + LOTE_IDS));
        }
      }
      await admin.from('ajustes_detalle').delete().eq('ajuste_id', ajusteId);
      await admin.from('ajustes').delete().eq('id', ajusteId);
      return NextResponse.json({ error: mensaje }, { status: 500 });
    };

    for (let i = 0; i < detallesRows.length; i += LOTE_INSERT) {
      const { error: ajusteDetalleError } = await admin
        .from('ajustes_detalle')
        .insert(detallesRows.slice(i, i + LOTE_INSERT));
      if (ajusteDetalleError) return fallar(ajusteDetalleError.message);
    }

    // El filtro `.in('id', …)` viaja en la URL: con cientos de ids la URL queda demasiado larga y
    // el update falla (pasó con 658 líneas), por eso se marca de a lotes.
    for (const [origenLote, estado] of [
      ['Auditoria', 'ajustado_auditoria'],
      ['Sucursal', 'ajustado_sucursal'],
    ] as const) {
      const filas = filasDet.filter((r) =>
        origenLote === 'Auditoria' ? r.origenControl === 'Auditoria' : r.origenControl !== 'Auditoria'
      );
      for (let i = 0; i < filas.length; i += LOTE_IDS) {
        const lote = filas.slice(i, i + LOTE_IDS);
        const { error: updateError } = await admin
          .from('controles_inventario_detalle')
          .update({ estado, ajustado: 1 })
          .in(
            'id',
            lote.map((r) => r.idDetalle)
          );
        if (updateError) return fallar(updateError.message);
        marcadas.push(...lote);
      }
    }
  }

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

