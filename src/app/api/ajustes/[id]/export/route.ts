import { createAdminClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/auth/rbac';
import { serializarCsvAjuste, type FormatoCsvAjuste } from '@/lib/csv-ajuste';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import { NextRequest, NextResponse } from 'next/server';

const LOTE = 1000;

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
  const admin = await createAdminClient();

  const { data: ajuste, error: ajusteError } = await admin
    .from('ajustes')
    .select('id, archivo_nombre, sucursal_id')
    .eq('id', id)
    .maybeSingle();

  if (ajusteError || !ajuste) {
    return NextResponse.json({ error: 'Ajuste no encontrado' }, { status: 404 });
  }

  type Row = {
    idproducto: string;
    codigo_barras: string | null;
    diferencia_cajas: number;
    diferencia_unidades: number;
  };

  // PostgREST corta en 1000 filas: sin paginar, un ajuste grande se re-descargaba incompleto.
  const detalles: Row[] = [];
  for (let offset = 0; ; offset += LOTE) {
    const { data, error: detError } = await admin
      .from('ajustes_detalle')
      .select('idproducto, codigo_barras, diferencia_cajas, diferencia_unidades')
      .eq('ajuste_id', id)
      .order('id', { ascending: true })
      .range(offset, offset + LOTE - 1);

    if (detError) {
      return NextResponse.json({ error: detError.message }, { status: 500 });
    }
    const lote = (data ?? []) as Row[];
    detalles.push(...lote);
    if (lote.length < LOTE) break;
  }

  const filas = detalles.map((r) => ({
    idproducto: r.idproducto ?? '',
    codigo_barras: r.codigo_barras ?? '',
    diferencia_cajas: r.diferencia_cajas ?? 0,
    diferencia_unidades: r.diferencia_unidades ?? 0,
  }));
  const omitirUnidades = await esSucursalDrogueria(
    admin,
    Number((ajuste as { sucursal_id?: number }).sucursal_id)
  );
  const csv = serializarCsvAjuste(filas, formato, { omitirUnidades });

  const filename = ajuste.archivo_nombre as string;

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

