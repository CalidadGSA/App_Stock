import { execute, insertRows, query, queryOne, withTransaction } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import { serializarCsvAjuste, type FormatoCsvAjuste } from '@/lib/csv-ajuste';
import { rangoUtcAjustesInventario } from '@/lib/inventario/ajustes-query-fecha';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import { formatDateForFilename } from '@/lib/utils';
import { NextRequest, NextResponse } from 'next/server';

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

  // Obtener nombre de sucursal
  const sucursal = await queryOne<{ nombrefantasia: string }>(
    'select nombrefantasia from sucursales where sucursal = $1 limit 1',
    [sucursalId]
  ).catch(() => null);

  if (!sucursal) {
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
    origen_control: string | null;
  };

  const params: unknown[] = [sucursalId, desdeIso, hastaIso];
  let filtroOrigen = '';
  if (origen === 'Sucursal' || origen === 'Auditoria') {
    params.push(origen);
    filtroOrigen = ' and c.origen = $4';
  }

  let detalles: Row[];
  try {
    detalles = await query<Row>(
      `select d.id, d.producto_id_sistema, d.codigo_barras, d.stock_sist_cajas, d.stock_sist_unidades,
              d.stock_real_cajas, d.stock_real_unidades, d.con_diferencias, d.ajustado, d.estado,
              c.origen as origen_control
         from controles_inventario_detalle d
         join controles_inventario c on c.id = d.control_id
        where c.sucursal_id = $1 and c.estado = 'cerrado' and c.fecha_fin is not null
          and c.fecha_fin >= $2::timestamptz and c.fecha_fin <= $3::timestamptz
          and d.con_diferencias = 1 and d.ajustado = 0${filtroOrigen}
        order by d.id`,
      params
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const filasDet: {
    idDetalle: string;
    idProducto: string;
    codigo: string;
    diffCajas: number;
    diffUnidades: number;
    origenControl: string;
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

    const origenControl = d.origen_control ?? 'Sucursal';

    filasDet.push({
      idDetalle: d.id,
      idProducto: d.producto_id_sistema,
      codigo: d.codigo_barras ?? '',
      diffCajas: deltaC,
      diffUnidades: deltaU,
      origenControl,
    });
  }

  const filasCsv = filasDet.map((r) => ({
    idproducto: r.idProducto ?? '',
    codigo_barras: r.codigo ?? '',
    diferencia_cajas: r.diffCajas,
    diferencia_unidades: r.diffUnidades,
  }));
  const omitirUnidades = await esSucursalDrogueria(sucursalId);
  const csv = serializarCsvAjuste(filasCsv, formato, { omitirUnidades });

  const sucursalNombre = (sucursal as { nombrefantasia: string }).nombrefantasia;
  const safeNombre = sucursalNombre.replace(/[^A-Za-z0-9 _-]/g, '');
  const sufijoOrigen = etiquetaOrigenArchivoAjuste(origen);
  const filename = `Inventario ${safeNombre} ${formatDateForFilename(desde)} a ${formatDateForFilename(hasta)} ${sufijoOrigen}.csv`;

  // Marcar detalles como ajustados y registrar en tablas de ajustes.
  // Si algo falla, devolvemos error para no dejar un CSV exportado sin reflejo en la base.
  // Si falla cualquier paso, se deshace todo: un ajuste a medias quedaba en el historial con un
  // CSV descargable que nunca se entregó, y las líneas seguían pendientes (se exportaban de nuevo).
  if (filasDet.length > 0) {
    try {
      await withTransaction(async (db) => {
        const [ajuste] = await insertRows<{ id: string }>(
          'ajustes',
          [
            {
              sucursal_id: sucursalId,
              usuario_id: operador.idoperador,
              fecha_desde: desde,
              fecha_hasta: hasta,
              archivo_nombre: filename,
            },
          ],
          { returning: 'id', db }
        );
        if (!ajuste) throw new Error('Error al registrar el ajuste exportado');

        await insertRows(
          'ajustes_detalle',
          filasDet.map((r) => ({
            ajuste_id: ajuste.id,
            detalle_id: r.idDetalle,
            idproducto: r.idProducto,
            codigo_barras: r.codigo,
            diferencia_cajas: r.diffCajas,
            diferencia_unidades: r.diffUnidades,
          })),
          { db }
        );

        for (const [origenLote, estado] of [
          ['Auditoria', 'ajustado_auditoria'],
          ['Sucursal', 'ajustado_sucursal'],
        ] as const) {
          const ids = filasDet
            .filter((r) =>
              origenLote === 'Auditoria' ? r.origenControl === 'Auditoria' : r.origenControl !== 'Auditoria'
            )
            .map((r) => r.idDetalle);
          if (ids.length === 0) continue;
          await execute(
            'update controles_inventario_detalle set estado = $1, ajustado = 1 where id = any($2::uuid[])',
            [estado, ids],
            db
          );
        }
      });
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : 'Error al registrar el ajuste exportado' },
        { status: 500 }
      );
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

