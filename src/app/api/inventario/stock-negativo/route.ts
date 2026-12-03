import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/auth/rbac';
import { getSucursalSession } from '@/lib/sucursales/sucursal-session';
import { isPadronDatabaseConfigured } from '@/lib/padron-final-db';
import { esCategoriaMacro, type CategoriaMacro } from '@/lib/inventario/categoria-macro';
import {
  MAX_PRODUCTOS_STOCK_NEGATIVO,
  productosConStockNegativo,
} from '@/lib/inventario/inventario-stock-negativo';

export const dynamic = 'force-dynamic';

const PERMISO = 'inventario.stock_negativo';

/** Prefijo de `descripcion`: deja la categoría visible en el listado de inventarios. */
const PREFIJO_DESCRIPCION = 'Stock negativo — ';

async function sucursalDeSesion() {
  const s = await getSucursalSession();
  if (!s) return null;
  const id = parseInt(s.id, 10);
  return Number.isFinite(id) ? { id, esDrogueria: s.esDrogueria } : null;
}

/** GET /api/inventario/stock-negativo — cuántos productos con stock negativo hay por categoría. */
export async function GET() {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;
  const suc = await sucursalDeSesion();
  if (!suc) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  if (!isPadronDatabaseConfigured()) {
    return NextResponse.json({ error: 'Padrón de productos no configurado' }, { status: 503 });
  }
  try {
    const admin = await createAdminClient();
    const r = await productosConStockNegativo(admin, suc.id, suc.esDrogueria);
    const macros = ['FARMA', 'BIENESTAR', 'PSICOTROPICOS'] as const;
    return NextResponse.json({
      data: Object.fromEntries(
        macros.map((m) => [
          m,
          {
            disponibles: r.productos[m].length,
            esperando_ajuste: r.esperandoAjuste[m],
            en_inventario_abierto: r.enInventarioAbierto[m],
          },
        ])
      ),
      maximo: MAX_PRODUCTOS_STOCK_NEGATIVO,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'No se pudo leer el stock' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/inventario/stock-negativo { categoria_macro, descripcion? } — abre un inventario con
 * hasta 50 productos activos de la categoría con stock negativo en la sucursal en sesión, del más
 * negativo al menos negativo.
 */
export async function POST(request: Request) {
  const guard = await requirePermission(PERMISO);
  if (!guard.ok) return guard.response;
  const operador = guard.ctx.operador;
  const suc = await sucursalDeSesion();
  if (!suc) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  let body: { categoria_macro?: unknown; descripcion?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }
  const macro = String(body.categoria_macro ?? '').trim().toUpperCase();
  if (!esCategoriaMacro(macro)) {
    return NextResponse.json({ error: 'Elegí una categoría: Farma, Bienestar o Psicotrópicos' }, { status: 400 });
  }

  const admin = await createAdminClient();
  let productos;
  try {
    productos = (await productosConStockNegativo(admin, suc.id, suc.esDrogueria)).productos[macro as CategoriaMacro].slice(
      0,
      MAX_PRODUCTOS_STOCK_NEGATIVO
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'No se pudo leer el stock' },
      { status: 500 }
    );
  }
  if (productos.length === 0) {
    return NextResponse.json(
      {
        error: `No hay productos de ${macro} con stock negativo para inventariar (los que ya se contaron no se vuelven a traer hasta que se ajusten).`,
      },
      { status: 400 }
    );
  }

  const extra = String(body.descripcion ?? '').trim();
  const { data: control, error: createError } = await admin
    .from('controles_inventario')
    .insert({
      sucursal_id: suc.id,
      usuario_id: operador.idoperador,
      origen: 'Sucursal',
      tipo: 'stock_negativo',
      descripcion: `${PREFIJO_DESCRIPCION}${macro}${extra ? ` · ${extra}` : ''}`,
    })
    .select()
    .single();
  if (createError || !control) {
    return NextResponse.json(
      { error: createError?.message ?? 'Error al crear el inventario' },
      { status: 500 }
    );
  }

  // Sin stock precargado: se consulta en vivo al abrir cada producto (como el inventario por
  // laboratorio). fecha_registro escalonada para conservar el orden (más negativos primero).
  const baseMs = Date.now();
  const filas = productos.map((p, i) => ({
    control_id: control.id,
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

  const { error } = await admin.from('controles_inventario_detalle').insert(filas);
  if (error) {
    await admin.from('controles_inventario_detalle').delete().eq('control_id', control.id);
    await admin.from('controles_inventario').delete().eq('id', control.id);
    return NextResponse.json({ error: `Error al cargar los productos: ${error.message}` }, { status: 500 });
  }

  return NextResponse.json({ data: { id: control.id }, productos: filas.length }, { status: 201 });
}
