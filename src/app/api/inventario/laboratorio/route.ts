import { NextResponse } from 'next/server';
import { execute, insertRows } from '@/lib/db/app-db';
import { requirePermission } from '@/lib/auth/rbac';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';
import { isPadronDatabaseConfigured } from '@/lib/padron-final-db';
import {
  listarLaboratoriosFarma,
  productosFarmaDeLaboratorio,
} from '@/lib/inventario/inventario-laboratorio';

const PERMISO = 'inventario.laboratorio';

/** Prefijo de `descripcion`: deja el laboratorio visible en el listado de inventarios. */
const PREFIJO_DESCRIPCION_LABORATORIO = 'Inventario por laboratorio — ';

/** GET /api/inventario/laboratorio — laboratorios con productos activos de Farma. */
export async function GET() {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;
  if (!isPadronDatabaseConfigured()) {
    return NextResponse.json({ error: 'Padrón de productos no configurado' }, { status: 503 });
  }
  try {
    return NextResponse.json({ data: await listarLaboratoriosFarma() });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'No se pudo leer el padrón' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/inventario/laboratorio { laboratorio, descripcion? } — abre un inventario con todos
 * los productos activos de Farma del laboratorio, en orden alfabético, en la sucursal en sesión.
 */
export async function POST(request: Request) {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;
  const operador = guard.ctx.operador;

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  let body: { laboratorio?: unknown; descripcion?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }
  const laboratorio = String(body.laboratorio ?? '').trim();
  if (!laboratorio) return NextResponse.json({ error: 'Elegí un laboratorio' }, { status: 400 });

  let productos;
  try {
    productos = await productosFarmaDeLaboratorio(laboratorio);
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'No se pudo leer el padrón' },
      { status: 500 }
    );
  }
  if (productos.length === 0) {
    return NextResponse.json(
      { error: `${laboratorio} no tiene productos activos de Farma en el padrón.` },
      { status: 400 }
    );
  }

  const extra = String(body.descripcion ?? '').trim();
  const descripcion = `${PREFIJO_DESCRIPCION_LABORATORIO}${productos[0].laboratorio}${extra ? ` · ${extra}` : ''}`;

  // Origen auditoría: lo hace auditoría, y sus diferencias no vuelven a la auditoría de stock
  // (ver `esControlOrigenParaAuditar` / `esTipoOrigenDiferenciasParaAuditoria`).
  let control: { id: string } | undefined;
  try {
    [control] = await insertRows<{ id: string }>(
      'controles_inventario',
      [
        {
          sucursal_id: parseInt(sucursalId, 10),
          usuario_id: operador.idoperador,
          origen: 'Auditoria',
          tipo: 'laboratorio',
          descripcion,
        },
      ],
      { returning: 'id' }
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Error al crear el inventario' },
      { status: 500 }
    );
  }
  if (!control) {
    return NextResponse.json({ error: 'Error al crear el inventario' }, { status: 500 });
  }
  const controlId = control.id;

  // Sin stock precargado: se consulta en vivo al abrir cada producto (como la auditoría).
  // fecha_registro escalonada para conservar el orden alfabético al recargar.
  const baseMs = Date.now();
  const filas = productos.map((p, i) => ({
    control_id: controlId,
    producto_id_sistema: p.idproducto,
    codigo_barras: p.codebar,
    descripcion: p.producto,
    presentacion: p.presentacion,
    laboratorio: p.laboratorio,
    stock_sistema: 0,
    stock_sist_cajas: null,
    stock_sist_unidades: null,
    stock_real_cajas: null,
    stock_real_unidades: null,
    stock_real: 0,
    fecha_registro: new Date(baseMs + i).toISOString(),
  }));

  try {
    await insertRows('controles_inventario_detalle', filas);
  } catch (e) {
    await execute('delete from controles_inventario where id = $1::uuid', [controlId]).catch(() => undefined);
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: `Error al cargar los productos: ${msg}` }, { status: 500 });
  }

  return NextResponse.json({ data: { id: controlId }, productos: filas.length }, { status: 201 });
}
