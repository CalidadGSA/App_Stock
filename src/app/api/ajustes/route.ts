import { query, queryOne } from '@/lib/db/app-db';
import { requirePermission } from '@/lib/auth/rbac';
import { NextRequest, NextResponse } from 'next/server';

/** GET /api/ajustes - lista de ajustes realizados (solo admin) */
export async function GET(request: NextRequest) {
  const guard = await requirePermission('admin.ajustes_historial');
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  // Valores no numéricos (p. ej. pageSize=all) caen al default: con NaN la consulta fallaba.
  const pageRaw = parseInt(searchParams.get('page') ?? '1', 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSizeRaw = parseInt(searchParams.get('pageSize') ?? '20', 10);
  const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? pageSizeRaw : 20;
  const month = searchParams.get('month'); // formato esperado: YYYY-MM
  const sucursalId = searchParams.get('sucursal_id');

  const from = (page - 1) * pageSize;

  const params: unknown[] = [];
  const filtros: string[] = [];

  if (sucursalId) {
    params.push(Number(sucursalId));
    filtros.push(`sucursal_id = $${params.length}`);
  }

  if (month) {
    // Filtrar por mes de fecha_creado usando un rango [primer día, primer día del mes siguiente)
    const [yearStr, monthStr] = month.split('-');
    const year = parseInt(yearStr, 10);
    const monthNum = parseInt(monthStr, 10);
    if (!Number.isNaN(year) && !Number.isNaN(monthNum) && monthNum >= 1 && monthNum <= 12) {
      const start = new Date(Date.UTC(year, monthNum - 1, 1));
      const end = new Date(Date.UTC(year, monthNum, 1));
      const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);
      params.push(toIsoDate(start));
      filtros.push(`fecha_creado >= $${params.length}`);
      params.push(toIsoDate(end));
      filtros.push(`fecha_creado < $${params.length}`);
    }
  }

  const where = filtros.length ? `where ${filtros.join(' and ')}` : '';

  type AjusteRow = {
    id: string;
    sucursal_id: number;
    usuario_id: number;
    fecha_creado: string;
    fecha_desde: string;
    fecha_hasta: string;
    archivo_nombre: string;
  };

  let lista: AjusteRow[];
  let count: number | null;
  try {
    const [filas, total] = await Promise.all([
      query<AjusteRow>(
        `select id, sucursal_id, usuario_id, fecha_creado, fecha_desde, fecha_hasta, archivo_nombre
           from ajustes
           ${where}
          order by fecha_creado desc, id
          limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, pageSize, from]
      ),
      queryOne<{ n: number }>(`select count(*)::int as n from ajustes ${where}`, params),
    ]);
    lista = filas;
    count = total?.n ?? null;
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  // Para cada ajuste, inferir el origen (Sucursal / Auditoría / Ambos) a partir del estado de los detalles
  const estadosPorAjuste = new Map<string, string[]>();
  if (lista.length > 0) {
    const filasEstados = await query<{ ajuste_id: string; estados: string[] }>(
      `select ad.ajuste_id, array_agg(distinct cid.estado) filter (where cid.estado is not null) as estados
         from ajustes_detalle ad
         join controles_inventario_detalle cid on cid.id = ad.detalle_id
        where ad.ajuste_id = any($1::uuid[])
        group by ad.ajuste_id`,
      [lista.map((a) => a.id)]
    ).catch(() => [] as { ajuste_id: string; estados: string[] }[]);
    for (const f of filasEstados) estadosPorAjuste.set(f.ajuste_id, f.estados ?? []);
  }

  const conOrigen = lista.map((a) => {
    const estados = estadosPorAjuste.get(a.id);
    if (!estados) {
      return { ...a, origen: null as string | null };
    }

    let origen: string | null = null;
    const tieneAuditoria = estados.some((e) => e === 'ajustado_auditoria');
    const tieneSucursal = estados.some((e) => e === 'ajustado_sucursal');

    if (tieneAuditoria && tieneSucursal) origen = 'Ambos';
    else if (tieneAuditoria) origen = 'Auditoria';
    else if (tieneSucursal) origen = 'Sucursal';

    return { ...a, origen };
  });

  return NextResponse.json({
    data: conOrigen,
    total: count ?? lista.length,
    page,
    pageSize,
  });
}
