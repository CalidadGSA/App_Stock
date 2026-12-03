import { PassThrough, Readable } from 'stream';
import { requirePermission } from '@/lib/auth/rbac';
import {
  MAX_PADRON_EXPORT_ROWS,
  abrirPadronExport,
  getPadronMeta,
  parsePadronFiltros,
} from '@/lib/padron-final-crud';
import { isPadronDatabaseConfigured } from '@/lib/padron-final-db';
import { escribirPadronExcel, padronExportFileName } from '@/lib/padron-export-excel';
import { plantillaFileName } from '@/lib/padron-plantilla-modificacion';
import { NextRequest, NextResponse } from 'next/server';

/** El Excel se arma y se envía de a bloques: necesita el runtime de Node (streams, pg). */
export const runtime = 'nodejs';

function padronUnavailable() {
  return NextResponse.json(
    {
      error:
        'Base padron (abastecimiento) no configurada. Definí PADRON_DB_URL o PADRON_DB_* en el entorno.',
    },
    { status: 503 }
  );
}

/** GET — exportar padrón a Excel (.xlsx) */
export async function GET(request: NextRequest) {
  const guard = await requirePermission('admin.padron_productos');
  if (!guard.ok) return guard.response;

  if (!isPadronDatabaseConfigured()) return padronUnavailable();

  const { searchParams } = new URL(request.url);
  const q = searchParams.get('q') ?? '';
  const searchColumn = searchParams.get('searchColumn') ?? searchParams.get('qCol') ?? '';
  const columnsParam = searchParams.get('columns');
  const sortBy = searchParams.get('sortBy');
  const sortDirParam = searchParams.get('sortDir');
  const sortDir = sortDirParam === 'desc' ? 'desc' : 'asc';
  const scope = searchParams.get('scope') ?? 'visible';
  /** `plantilla`: plantilla de modificación con datos (no editables en salmón). */
  const plantilla = searchParams.get('modo') === 'plantilla';

  try {
    const meta = await getPadronMeta();
    const columnasPedidas =
      scope === 'all'
        ? meta.columns.map((c) => c.name)
        : columnsParam?.trim()
          ? columnsParam
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean)
          : meta.listDefaults.includes(meta.primaryKey)
            ? meta.listDefaults
            : [meta.primaryKey, ...meta.listDefaults];
    // En la plantilla la clave va siempre y primera: es la que cruza al importar.
    const columnNames = plantilla
      ? [meta.primaryKey, ...columnasPedidas.filter((c) => c !== meta.primaryKey)]
      : columnasPedidas;

    const cursor = await abrirPadronExport({
      q,
      searchColumn: searchColumn || null,
      filtros: parsePadronFiltros(searchParams.get('filters')),
      columns: columnNames,
      sortBy,
      sortDir,
    });

    // Lo que puede fallar antes de mandar el primer byte responde con un error en JSON;
    // una vez empezada la descarga, un error la corta (el navegador la ve incompleta).
    let primerBloque: Record<string, unknown>[];
    try {
      primerBloque = await cursor.siguiente();
    } catch (e) {
      await cursor.cerrar(e);
      throw e;
    }
    if (primerBloque.length === 0) {
      await cursor.cerrar();
      return NextResponse.json(
        { error: 'No hay registros para exportar con los filtros actuales.' },
        { status: 400 }
      );
    }

    const exportadas = Math.min(cursor.total, MAX_PADRON_EXPORT_ROWS);
    const salida = new PassThrough();
    let terminado = false;
    // Si se cancela la descarga, lo que se siga escribiendo falla en silencio; el cierre
    // descarta la conexión aunque el armado del Excel no llegue a enterarse.
    salida.on('error', () => undefined);
    salida.on('close', () => {
      if (!terminado) void cursor.cerrar(new Error('Descarga cancelada'));
    });
    void escribirPadronExcel(salida, cursor, primerBloque, { plantilla })
      .then(() => {
        terminado = true;
        return cursor.cerrar();
      })
      .catch(async (e: unknown) => {
        console.error('[padron export]', e);
        await cursor.cerrar(e ?? new Error('Exportación interrumpida'));
        salida.destroy(e instanceof Error ? e : new Error('Exportación interrumpida'));
      });

    const headers = new Headers({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${
        plantilla ? plantillaFileName(true) : padronExportFileName()
      }"`,
      'X-Padron-Export-Total': String(cursor.total),
      'X-Padron-Export-Rows': String(exportadas),
      'X-Padron-Export-Truncated': cursor.total > exportadas ? '1' : '0',
    });

    return new Response(Readable.toWeb(salida) as ReadableStream<Uint8Array>, {
      status: 200,
      headers,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Error al exportar padrón';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
