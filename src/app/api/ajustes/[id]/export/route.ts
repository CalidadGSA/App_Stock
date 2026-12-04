import { query, queryOne } from '@/lib/db/app-db';
import { requirePermission } from '@/lib/auth/rbac';
import { serializarCsvAjuste, type FormatoCsvAjuste } from '@/lib/csv-ajuste';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import { NextRequest, NextResponse } from 'next/server';

/** GET /api/ajustes/[id]/export - re-exportar el CSV de un ajuste existente (solo admin) */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requirePermission('admin.ajustes_historial');
  if (!guard.ok) return guard.response;

  const { id } = await params;
  const formatoParam = request.nextUrl.searchParams.get('formato');
  const formato: FormatoCsvAjuste =
    formatoParam === 'legacy'
      ? 'legacy'
      : formatoParam === 'import'
        ? 'import'
        : 'gsa';
  const ajuste = await queryOne<{ id: string; archivo_nombre: string; sucursal_id: number }>(
    'select id, archivo_nombre, sucursal_id from ajustes where id = $1::uuid limit 1',
    [id]
  ).catch(() => null);

  if (!ajuste) {
    return NextResponse.json({ error: 'Ajuste no encontrado' }, { status: 404 });
  }

  type Row = {
    idproducto: string;
    codigo_barras: string | null;
    diferencia_cajas: number;
    diferencia_unidades: number;
  };

  let detalles: Row[];
  try {
    detalles = await query<Row>(
      `select idproducto, codigo_barras, diferencia_cajas, diferencia_unidades
         from ajustes_detalle
        where ajuste_id = $1::uuid
        order by id`,
      [id]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const filas = detalles.map((r) => ({
    idproducto: r.idproducto ?? '',
    codigo_barras: r.codigo_barras ?? '',
    diferencia_cajas: r.diferencia_cajas ?? 0,
    diferencia_unidades: r.diferencia_unidades ?? 0,
  }));
  const omitirUnidades = await esSucursalDrogueria(Number(ajuste.sucursal_id));
  const csv = serializarCsvAjuste(filas, formato, { omitirUnidades });

  const filename = ajuste.archivo_nombre;

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

