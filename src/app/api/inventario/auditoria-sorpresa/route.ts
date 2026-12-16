import { embed, execute, insertRows, query, queryOne } from '@/lib/db/app-db';
import { getNombresLaboratoriosPorCodlab } from '@/lib/legacy-db/onze-catalogos';
import { getOperadorSession } from '@/lib/auth/session';
import { requirePermission } from '@/lib/auth/rbac';
import {
  extraerReferenciaAuditoriaIntegral,
  PREFIJO_DESCRIPCION_AUDITORIA_INTEGRAL,
} from '@/lib/inventario/tipo-control';
import { NextResponse } from 'next/server';
import { getSucursalIdSesion, getSucursalSession } from '@/lib/sucursales/sucursal-session';
import { getFichasMedicamento } from '@/lib/legacy-db/onze-medicamentos';

const TIPO_OBJETIVO = 'auditoria_integral' as const;
const MAX_PRODUCTOS = 5000;

export type AuditoriaSorpresaAbierta = {
  id: string;
  referencia: string;
  sucursal_id: number;
  sucursal_nombre: string;
  fecha_inicio: string;
  total_productos: number;
};

/** GET — auditorías integrales en progreso de la sucursal en sesión. */
export async function GET() {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const guard = await requirePermission('inventario.auditoria');
  if (!guard.ok) return guard.response;

  const sucursalSesion = await getSucursalSession();
  const sucursalIdRaw = sucursalSesion?.id;
  const sucursalNombreCookie = sucursalSesion?.nombre ?? '';
  const sucursalIdNum = parseInt(String(sucursalIdRaw ?? ''), 10);

  if (!sucursalIdRaw || Number.isNaN(sucursalIdNum)) {
    return NextResponse.json(
      { error: 'Sucursal no seleccionada', sucursal_actual: null, data: [] },
      { status: 400 }
    );
  }

  let data: Array<{
    id: string;
    sucursal_id: number;
    descripcion: string | null;
    fecha_inicio: string;
    total_productos: number;
    sucursales: { nombrefantasia?: string | null } | null;
  }>;
  try {
    data = await query(
      `select c.id, c.sucursal_id, c.descripcion, c.fecha_inicio,
              (select count(*) from controles_inventario_detalle d where d.control_id = c.id)::int as total_productos,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')}
         from controles_inventario c
        where c.tipo = $1 and c.estado = 'en_progreso' and c.sucursal_id = $2
        order by c.fecha_inicio desc`,
      [TIPO_OBJETIVO, sucursalIdNum]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const list: AuditoriaSorpresaAbierta[] = data.map((row) => ({
    id: String(row.id),
    referencia: extraerReferenciaAuditoriaIntegral(row.descripcion),
    sucursal_id: Number(row.sucursal_id),
    sucursal_nombre: String(row.sucursales?.nombrefantasia ?? row.sucursal_id),
    fecha_inicio: String(row.fecha_inicio),
    total_productos: Number(row.total_productos ?? 0),
  }));

  return NextResponse.json({
    data: list,
    sucursal_actual: {
      id: sucursalIdNum,
      nombre: sucursalNombreCookie || list[0]?.sucursal_nombre || String(sucursalIdNum),
    },
  });
}

/** POST /api/inventario/auditoria-sorpresa — crear control con productos desde CSV (admin). */
export async function POST(request: Request) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const guard = await requirePermission('inventario.auditoria');
  if (!guard.ok) return guard.response;

  const sucursalIdRaw = await getSucursalIdSesion();
  if (!sucursalIdRaw) {
    return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  }
  const sucursalIdNum = parseInt(sucursalIdRaw, 10);
  if (Number.isNaN(sucursalIdNum)) {
    return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  }

  let body: {
    referencia?: string;
    producto_ids?: string[];
  } = {};

  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido' }, { status: 400 });
  }

  const referencia = typeof body.referencia === 'string' ? body.referencia.trim() : '';
  if (!referencia) {
    return NextResponse.json({ error: 'La referencia del control es obligatoria' }, { status: 400 });
  }

  const rawIds = Array.isArray(body.producto_ids) ? body.producto_ids : [];
  const productoIds = Array.from(
    new Set(
      rawIds
        .map((id) => String(id ?? '').trim())
        .filter((id) => /^\d+$/.test(id))
        .map((id) => String(parseInt(id, 10)))
    )
  );

  if (productoIds.length === 0) {
    return NextResponse.json(
      { error: 'El CSV debe incluir al menos un ID de producto (codplex) válido' },
      { status: 400 }
    );
  }

  if (productoIds.length > MAX_PRODUCTOS) {
    return NextResponse.json(
      { error: `Máximo ${MAX_PRODUCTOS} productos por auditoría integral` },
      { status: 400 }
    );
  }

  let sucursal: { sucursal: number; nombrefantasia: string | null; activa: boolean | null } | null;
  try {
    sucursal = await queryOne(
      'select sucursal, nombrefantasia, activa from sucursales where sucursal = $1 limit 1',
      [sucursalIdNum]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!sucursal || !sucursal.activa) {
    return NextResponse.json({ error: 'Sucursal no encontrada o inactiva' }, { status: 404 });
  }

  const descripcion = `${PREFIJO_DESCRIPCION_AUDITORIA_INTEGRAL}${referencia}`;

  let control: Record<string, unknown> | undefined;
  try {
    [control] = await insertRows(
      'controles_inventario',
      [
        {
          sucursal_id: sucursalIdNum,
          usuario_id: operador.idoperador,
          origen: 'Auditoria',
          tipo: TIPO_OBJETIVO,
          descripcion,
        },
      ],
      { returning: '*' }
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Error al crear auditoría integral' },
      { status: 500 }
    );
  }
  if (!control) {
    return NextResponse.json({ error: 'Error al crear auditoría integral' }, { status: 500 });
  }

  const controlId = control.id as string;

  type MedRow = {
    codplex: number | string;
    codebar: string | null;
    producto: string | null;
    presentaci: string | null;
    codlab: number | null;
  };

  const medPorCodplex = new Map<string, MedRow>();

  const { fichas } = await getFichasMedicamento(productoIds);
  for (const [codplex, f] of fichas) {
    medPorCodplex.set(codplex, {
      codplex: Number(codplex),
      codebar: f.codebar,
      producto: f.producto,
      presentaci: f.presentaci,
      codlab: f.codlab,
    });
  }

  const codlabs = Array.from(
    new Set(
      Array.from(medPorCodplex.values())
        .map((m) => m.codlab)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    )
  );

  const labPorCodlab = await getNombresLaboratoriosPorCodlab(codlabs);

  const noEncontrados: string[] = [];
  const baseMsSorpresa = Date.now();
  const filasInsert = productoIds
    .map((id) => {
      const med = medPorCodplex.get(id);
      if (!med) {
        noEncontrados.push(id);
        return null;
      }
      const codplex = String(med.codplex);
      const lab =
        med.codlab != null ? labPorCodlab.get(med.codlab) ?? null : null;
      return {
        control_id: controlId,
        producto_id_sistema: codplex,
        codigo_barras: med.codebar ?? null,
        descripcion: String(med.producto ?? '').trim() || `Producto ${codplex}`,
        presentacion: med.presentaci ?? null,
        laboratorio: lab,
        stock_sistema: 0,
        stock_sist_cajas: null,
        stock_sist_unidades: null,
        stock_real_cajas: null,
        stock_real_unidades: null,
        stock_real: 0,
        estado: 'en_progreso',
      };
    })
    .filter((row): row is NonNullable<typeof row> => row != null)
    // fecha_registro escalonada para conservar el orden de carga al recargar (como laboratorio).
    .map((row, i) => ({ ...row, fecha_registro: new Date(baseMsSorpresa + i).toISOString() }));

  const borrarControl = () =>
    execute('delete from controles_inventario where id = $1::uuid', [controlId]).catch((e) =>
      console.error('[auditoria-sorpresa] no se pudo borrar el control vacío:', e)
    );

  if (filasInsert.length === 0) {
    await borrarControl();
    return NextResponse.json(
      {
        error: 'Ningún ID del CSV existe en medicamentos. Verificá los codplex e intentá de nuevo.',
        resumen: { solicitados: productoIds.length, cargados: 0, no_encontrados: noEncontrados },
      },
      { status: 400 }
    );
  }

  try {
    await insertRows('controles_inventario_detalle', filasInsert);
  } catch (e) {
    await borrarControl();
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: `Error al cargar productos: ${msg}` }, { status: 500 });
  }

  return NextResponse.json(
    {
      data: control,
      resumen: {
        solicitados: productoIds.length,
        cargados: filasInsert.length,
        no_encontrados: noEncontrados,
        referencia,
        sucursal_id: sucursalIdNum,
        sucursal_nombre: sucursal.nombrefantasia,
      },
    },
    { status: 201 }
  );
}
