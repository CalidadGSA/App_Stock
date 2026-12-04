import { execute, insertRows, query, queryOne, withTransaction } from '@/lib/db/app-db';
import { getOperadorRbacContext, isSuperAdminContext } from '@/lib/auth/rbac';
import { NextRequest, NextResponse } from 'next/server';
import { sumarCantidadVendidaPorDetalle } from '@/lib/vencimientos-detalle-ventas';
import { getPadronPorProductos } from '@/lib/padron-final-db';
import { fechaHoyArgentinaYmd } from '@/lib/utils';
import {
  entraEnListaParaDevolverConMacro,
  macroParaReglaDevolucion,
  rangoFechasVencimientoQuery,
} from '@/lib/vencimientos/para-devolver';
import { normalizarTextoBusqueda } from '@/lib/text-normalize';
import {
  obligatorioObservacionDevolucion,
  ratioVendidoSobreOriginal,
  tieneObservacionDevolucion,
} from '@/lib/vencimientos/observacion-devolucion';
import {
  esProductoTrazable,
  macroBultoParaProducto,
  metaMedicamentoPorProducto,
  padronParaProducto,
  type MedicamentoDrogueriaMeta,
  type MacroBulto,
  type PadronProductoResumen,
  opcionesFiltroBulto,
  resolverDrogueriaDevolucion,
  FILTRO_TRAZABLES,
  SIN_DROGUERIA_ASIGNADA,
} from '@/lib/vencimientos-drogueria-lab';
import {
  cargarIdSubrubroPorProducto,
  cargarIdsTrazables,
  cargarMapaDrogueriaPorCodlab,
  cargarMedicamentoMetaPorProducto,
  cargarNombresPsicofarmacos,
} from '@/lib/vencimientos-drogueria-lab-server';
import { parsePaginationParams, slicePaginated } from '@/lib/api/pagination';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/** Control padre tal como lo devuelve el join de PostgREST. */
type ControlVencimientoJoin = { sucursal_id?: number; categoria_macro?: string | null };

/** Línea de `controles_vencimientos_detalle` con su control (el join puede venir como objeto o array). */
type DetalleVencimientoJoin = {
  id: string;
  control_id: string;
  producto_id_sistema: string | null;
  codigo_barras: string | null;
  descripcion: string | null;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string | null;
  fecha_registro?: string | null;
  cantidad: number | null;
  cantidad_unidades?: number | null;
  vendido?: number | null;
  devuelto?: number | null;
  accion_observacion?: string | null;
  controles_vencimientos?: ControlVencimientoJoin | ControlVencimientoJoin[] | null;
};

/** Igual, pero con `!inner`: el control siempre viene como objeto. */
type DetalleVencimientoDevolucion = Omit<DetalleVencimientoJoin, 'controles_vencimientos'> & {
  controles_vencimientos?: ControlVencimientoJoin | null;
};

type ItemRow = {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string;
  fecha_registro: string | null;
  /** Cajas. */
  cantidad: number;
  /** Unidades sueltas (fraccionables). */
  cantidad_unidades: number;
  categoria_macro: string | null;
  accion_observacion: string | null;
  cantidad_vendida_acumulada: number;
  cantidad_cargada_original: number;
  /** Vendidos / carga original (0–1). */
  ratio_vendido_sobre_original: number | null;
  /** Si hace falta texto para poder devolver (vendido &lt; 50 % de la carga original). */
  obligatorio_observacion_devolucion: boolean;
  codlab?: number | null;
  drogueria_devolucion?: string | null;
  trazable?: boolean;
};

function enriquecerItem(
  base: Omit<
    ItemRow,
    | 'accion_observacion'
    | 'cantidad_vendida_acumulada'
    | 'cantidad_cargada_original'
    | 'ratio_vendido_sobre_original'
    | 'obligatorio_observacion_devolucion'
  > & { accion_observacion: string | null },
  ventasMap: Map<string, number>,
  omitirObsSiSuperadmin = false
): ItemRow {
  const vend = ventasMap.get(base.id) ?? 0;
  const rest = Number(base.cantidad) || 0;
  const orig = rest + vend;
  const ratio = ratioVendidoSobreOriginal(rest, vend);
  return {
    ...base,
    accion_observacion: base.accion_observacion,
    cantidad_vendida_acumulada: vend,
    cantidad_cargada_original: orig,
    ratio_vendido_sobre_original: ratio,
    obligatorio_observacion_devolucion: obligatorioObservacionDevolucion(orig, vend, {
      omitirSiSuperadmin: omitirObsSiSuperadmin,
    }),
  };
}

/** GET /api/vencimientos/para-devolver
 * No devueltos con ventana por macro (mes calendario):
 * La categoría sale de `categoriastock` del padrón: BIENESTAR entra 10 días antes de vencer;
 * FARMA y PSICOTROPICOS, 40 días antes. Lo vencido y no devuelto sigue en la lista.
 */
export async function GET(request: NextRequest) {
  const rbacCtx = await getOperadorRbacContext();
  if (!rbacCtx) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const omitirObsSiSuperadmin = isSuperAdminContext(rbacCtx);

  const { searchParams } = new URL(request.url);
  const pagination = parsePaginationParams(searchParams);
  const drogueriaFiltro = String(searchParams.get('drogueria') ?? '').trim();
  const categoriaFiltro = String(
    searchParams.get('categoria_macro') ?? searchParams.get('categoria') ?? ''
  ).trim();
  const busqueda = normalizarTextoBusqueda(searchParams.get('busqueda')).trim().toLowerCase();
  const sortKey = String(searchParams.get('sortBy') ?? 'vencimiento').trim();
  const sortDir = searchParams.get('sortDir') === 'desc' ? 'desc' : 'asc';
  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const sucursalNum = parseInt(sucursalId, 10);

  const hoyStr = fechaHoyArgentinaYmd();
  const { desde: desdeStr, hasta: hastaStr } = rangoFechasVencimientoQuery(hoyStr);

  let rows: DetalleVencimientoJoin[];
  try {
    rows = await query<DetalleVencimientoJoin>(
      `select d.id, d.control_id, d.producto_id_sistema, d.codigo_barras, d.descripcion, d.presentacion,
              d.laboratorio, d.fecha_vencimiento, d.fecha_registro, d.cantidad, d.cantidad_unidades,
              d.vendido, d.devuelto, d.accion_observacion,
              json_build_object('sucursal_id', c.sucursal_id, 'categoria_macro', c.categoria_macro) as controles_vencimientos
         from controles_vencimientos_detalle d
         join controles_vencimientos c on c.id = d.control_id
        where c.sucursal_id = $1 and d.fecha_vencimiento >= $2 and d.fecha_vencimiento <= $3
          and d.devuelto = 0 and d.eliminado = 0
          -- Con cajas o con unidades sueltas (una línea puede tener solo unidades).
          and (d.cantidad > 0 or d.cantidad_unidades > 0)
        order by d.fecha_vencimiento, d.id`,
      [sucursalNum, desdeStr, hastaStr]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  const productoIds = Array.from(
    new Set(rows.map((r) => String(r.producto_id_sistema ?? '').trim()).filter(Boolean))
  );

  const padronPorProducto = new Map<string, PadronProductoResumen>();
  try {
    const chunkSize = 800;
    for (let i = 0; i < productoIds.length; i += chunkSize) {
      const lote = productoIds.slice(i, i + chunkSize);
      const padronLote = await getPadronPorProductos(lote);
      for (const [k, v] of padronLote) {
        const entry: PadronProductoResumen = {
          cat_macro: v.cat_macro,
          categoria: v.categoria,
          subrubro: v.subrubro,
          proveedormarrone: v.proveedormarrone,
          categoriastock: v.categoriastock,
        };
        const key = String(k).trim();
        if (!key) continue;
        padronPorProducto.set(key, entry);
        const num = Number(key);
        if (Number.isFinite(num)) padronPorProducto.set(String(num), entry);
      }
    }
  } catch (e) {
    console.warn('[para-devolver] Padrón cat_macro:', (e as Error).message);
  }

  let idSubrubroPorProducto = new Map<string, number | null>();
  try {
    idSubrubroPorProducto = await cargarIdSubrubroPorProducto(productoIds);
  } catch (e) {
    console.warn('[para-devolver] medicamentos idsubrubro:', (e as Error).message);
  }

  let medicamentoMetaPorProducto = new Map<string, MedicamentoDrogueriaMeta>();
  let nombrePsicoPorId = new Map<string, string>();
  try {
    medicamentoMetaPorProducto = await cargarMedicamentoMetaPorProducto(productoIds);
  } catch (e) {
    console.warn('[para-devolver] medicamentos codlab/psico:', (e as Error).message);
  }
  try {
    nombrePsicoPorId = await cargarNombresPsicofarmacos();
  } catch (e) {
    console.warn('[para-devolver] psicofarmacos:', (e as Error).message);
  }

  const prelim: Array<
    Omit<
      ItemRow,
      | 'cantidad_vendida_acumulada'
      | 'cantidad_cargada_original'
      | 'ratio_vendido_sobre_original'
      | 'obligatorio_observacion_devolucion'
    > & { accion_observacion: string | null }
  > = [];

  for (const r of rows) {
    const pid = String(r.producto_id_sistema ?? '').trim();
    const padron = padronParaProducto(padronPorProducto, pid);
    const meta = metaMedicamentoPorProducto(medicamentoMetaPorProducto, pid);
    const controlMacro = (
      Array.isArray(r.controles_vencimientos)
        ? r.controles_vencimientos[0]
        : r.controles_vencimientos
    ) as { categoria_macro?: string | null } | null | undefined;
    const idsubrubro =
      idSubrubroPorProducto.get(pid) ??
      (Number.isFinite(Number(pid)) ? idSubrubroPorProducto.get(String(Number(pid))) : undefined) ??
      null;
    const cat = macroParaReglaDevolucion(
      padron,
      meta,
      nombrePsicoPorId,
      idsubrubro,
      controlMacro?.categoria_macro ?? null
    );
    const fechaVencStr = String(r.fecha_vencimiento ?? '').trim().slice(0, 10);
    if (!entraEnListaParaDevolverConMacro(cat, fechaVencStr, hoyStr)) continue;
    if (Number(r.vendido ?? 0) === 1) continue;
    prelim.push({
      id: r.id as string,
      control_id: r.control_id as string,
      producto_id_sistema: pid,
      codigo_barras: r.codigo_barras as string,
      descripcion: r.descripcion as string,
      presentacion: (r.presentacion as string | null) ?? null,
      laboratorio: (r.laboratorio as string | null) ?? null,
      fecha_vencimiento: r.fecha_vencimiento as string,
      fecha_registro: String(r.fecha_registro ?? '').trim() || null,
      cantidad: Number(r.cantidad ?? 0),
      cantidad_unidades: Number(r.cantidad_unidades ?? 0),
      categoria_macro: cat,
      accion_observacion:
        r.accion_observacion != null && String(r.accion_observacion).trim() !== ''
          ? String(r.accion_observacion)
          : null,
    });
  }

  const ventasMap = await sumarCantidadVendidaPorDetalle(
    prelim.map((p) => p.id)
  );

  const baseItems: ItemRow[] = prelim.map((p) =>
    enriquecerItem(
      {
        ...p,
        accion_observacion: p.accion_observacion,
      },
      ventasMap,
      omitirObsSiSuperadmin
    )
  );

  let bultoOpciones: string[] = [];
  let drogueriaPorCodlab = new Map<number, { drogueria: string; laboratorio: string; codlab: number }>();
  let idsTrazables = new Set<number>();

  try {
    const mapaDrogueria = await cargarMapaDrogueriaPorCodlab();
    bultoOpciones = opcionesFiltroBulto(mapaDrogueria.droguerias);
    drogueriaPorCodlab = mapaDrogueria.porCodlab;
  } catch (e) {
    console.warn('[vencidos] vencimientos_drogueria_laboratorio:', (e as Error).message);
    bultoOpciones = opcionesFiltroBulto([]);
  }

  if (!bultoOpciones.includes(FILTRO_TRAZABLES)) {
    bultoOpciones = [...bultoOpciones, FILTRO_TRAZABLES];
  }

  try {
    idsTrazables = await cargarIdsTrazables();
  } catch (e) {
    console.warn('[vencidos] trazables:', (e as Error).message);
  }

  const itemsConDrogueria = baseItems.map((i) => {
    const meta = metaMedicamentoPorProducto(medicamentoMetaPorProducto, i.producto_id_sistema);
    const codlab = meta?.codlab ?? null;
    const padron = padronParaProducto(padronPorProducto, i.producto_id_sistema);
    const macroEfectiva: MacroBulto | null =
      macroBultoParaProducto(padron, meta, nombrePsicoPorId) ??
      (i.categoria_macro as MacroBulto | null);
    const trazable = esProductoTrazable(i.producto_id_sistema, idsTrazables);
    const drogueria_devolucion = resolverDrogueriaDevolucion(
      {
        producto_id_sistema: i.producto_id_sistema,
        laboratorio: i.laboratorio,
        fecha_vencimiento: i.fecha_vencimiento,
      },
      macroEfectiva,
      meta,
      drogueriaPorCodlab,
      nombrePsicoPorId,
      hoyStr,
      idsTrazables
    );
    return {
      ...i,
      codlab,
      trazable,
      drogueria_devolucion,
    };
  });

  let filtrados = itemsConDrogueria;
  if (drogueriaFiltro) {
    if (drogueriaFiltro === FILTRO_TRAZABLES) {
      filtrados = filtrados.filter((i) => Boolean(i.trazable));
    } else {
      filtrados = filtrados.filter(
        (i) => String(i.drogueria_devolucion ?? '').trim() === drogueriaFiltro
      );
    }
  }
  if (categoriaFiltro) {
    filtrados = filtrados.filter((i) => String(i.categoria_macro ?? '') === categoriaFiltro);
  }
  if (busqueda) {
    filtrados = filtrados.filter((i) => {
      const texto = [
        i.descripcion,
        i.presentacion ?? '',
        i.laboratorio ?? '',
        i.codigo_barras,
        i.producto_id_sistema,
      ]
        .join(' ')
        .toLowerCase();
      return texto.includes(busqueda);
    });
  }

  const valorSort = (i: ItemRow): string | number => {
    if (sortKey === 'producto') return String(i.descripcion ?? '').toLowerCase();
    if (sortKey === 'macro') return String(i.categoria_macro ?? '').toLowerCase();
    if (sortKey === 'vencimiento') return String(i.fecha_vencimiento ?? '');
    if (sortKey === 'cantidad') return Number(i.cantidad_cargada_original ?? 0);
    if (sortKey === 'restante') return Number(i.cantidad ?? 0);
    return Number(i.cantidad_vendida_acumulada ?? 0);
  };

  filtrados = [...filtrados].sort((a, b) => {
    const va = valorSort(a);
    const vb = valorSort(b);
    let cmp = 0;
    if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb;
    else cmp = String(va).localeCompare(String(vb), 'es', { sensitivity: 'base' });
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const paginado = slicePaginated(filtrados, pagination);
  const paginaItems = paginado.data;

  const sinObservacionDevolucionIds = filtrados
    .filter(
      (i) =>
        i.obligatorio_observacion_devolucion &&
        !tieneObservacionDevolucion(i.accion_observacion)
    )
    .map((i) => i.id);

  return NextResponse.json({
    data: paginaItems,
    total: paginado.total,
    page: paginado.page,
    pageSize: paginado.pageSize,
    sin_observacion_devolucion: sinObservacionDevolucionIds.length,
    sin_observacion_devolucion_ids: sinObservacionDevolucionIds,
    hoy: hoyStr,
    desde: desdeStr,
    hasta: hastaStr,
    droguerias: bultoOpciones,
    sin_drogueria_valor: SIN_DROGUERIA_ASIGNADA,
  });
}

/** PATCH /api/vencimientos/para-devolver
 * - Body `{ id, accion_observacion }` → guarda observación
 * - `?devolver_todos=1` + body `{ ids }` → devolución masiva
 */
export async function PATCH(request: NextRequest) {
  const rbacCtx = await getOperadorRbacContext();
  if (!rbacCtx) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const operador = rbacCtx.operador;

  const omitirObsSiSuperadmin = isSuperAdminContext(rbacCtx);

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const { searchParams } = new URL(request.url);
  const devolverTodos = searchParams.get('devolver_todos') === '1';

  const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;

  if (devolverTodos) {
    const ids = Array.isArray(rawBody?.ids) ? (rawBody!.ids as string[]) : [];
    if (ids.length === 0) {
      return NextResponse.json({ error: 'ids requeridos para devolver_todos' }, { status: 400 });
    }

    let rows: DetalleVencimientoDevolucion[];
    try {
      rows = await query<DetalleVencimientoDevolucion>(
        `select d.id, d.control_id, d.producto_id_sistema, d.codigo_barras, d.descripcion, d.presentacion,
                d.laboratorio, d.fecha_vencimiento, d.cantidad, d.cantidad_unidades, d.accion_observacion,
                json_build_object('sucursal_id', c.sucursal_id, 'categoria_macro', c.categoria_macro) as controles_vencimientos
           from controles_vencimientos_detalle d
           join controles_vencimientos c on c.id = d.control_id
          where d.id = any($1::uuid[])
            -- Solo líneas todavía devolvibles: evita duplicar una devolución ya registrada
            -- (doble click / dos pestañas) o devolver líneas quitadas.
            and d.devuelto = 0 and d.eliminado = 0`,
        [ids]
      );
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    if (rows.length === 0) {
      return NextResponse.json(
        { error: 'Los registros no existen o ya fueron devueltos. Actualizá el listado.' },
        { status: 404 }
      );
    }

    for (const r of rows) {
      const sucursalRow = r.controles_vencimientos?.sucursal_id;
      if (String(sucursalRow) !== String(sucursalId)) {
        return NextResponse.json({ error: 'Sin acceso a uno o más registros' }, { status: 403 });
      }
    }

    const ventasMap = await sumarCantidadVendidaPorDetalle(
      rows.map((r) => String(r.id))
    );

    const productosSinObservacion: string[] = [];
    if (!omitirObsSiSuperadmin) {
      for (const r of rows) {
        const vend = ventasMap.get(String(r.id)) ?? 0;
        const rest = Number(r.cantidad ?? 0);
        const orig = rest + vend;
        if (!obligatorioObservacionDevolucion(orig, vend)) continue;
        const obs = String(r.accion_observacion ?? '').trim();
        if (!tieneObservacionDevolucion(obs)) {
          productosSinObservacion.push(String(r.descripcion ?? r.codigo_barras ?? r.id));
        }
      }
    }

    if (productosSinObservacion.length > 0) {
      return NextResponse.json(
        {
          error:
            'Hay productos con menos del 50 % vendido que requieren una observación antes de devolver.',
          productos_sin_observacion: productosSinObservacion,
        },
        { status: 400 }
      );
    }

    // Categoría guardada en la devolución: la misma regla que la lista (manda `categoriastock`).
    const padronDevolucion = new Map<string, PadronProductoResumen>();
    try {
      const ids = [...new Set(rows.map((r) => String(r.producto_id_sistema ?? '').trim()).filter(Boolean))];
      for (const [k, v] of await getPadronPorProductos(ids)) {
        const entry: PadronProductoResumen = {
          cat_macro: v.cat_macro,
          categoria: v.categoria,
          subrubro: v.subrubro,
          proveedormarrone: v.proveedormarrone,
          categoriastock: v.categoriastock,
        };
        padronDevolucion.set(String(k).trim(), entry);
        if (Number.isFinite(Number(k))) padronDevolucion.set(String(Number(k)), entry);
      }
    } catch (e) {
      console.warn('[para-devolver] padrón para la categoría de la devolución:', (e as Error).message);
    }
    const categoriaDevolucion = (r: DetalleVencimientoDevolucion): string | null => {
      const padron = padronParaProducto(padronDevolucion, String(r.producto_id_sistema ?? '').trim());
      if (!padron) return (r.controles_vencimientos?.categoria_macro as string | null) ?? null;
      return macroParaReglaDevolucion(padron, undefined, new Map(), null, r.controles_vencimientos?.categoria_macro ?? null);
    };

    const detalleRows = (devolucionId: string) => rows.map((r) => ({
      devolucion_id: devolucionId,
      detalle_vencimiento_id: r.id as string,
      control_id: r.control_id as string,
      producto_id_sistema: r.producto_id_sistema as string,
      codigo_barras: r.codigo_barras as string,
      descripcion: r.descripcion as string,
      presentacion: (r.presentacion as string | null) ?? null,
      laboratorio: (r.laboratorio as string | null) ?? null,
      fecha_vencimiento: r.fecha_vencimiento as string,
      cantidad: Number(r.cantidad ?? 0),
      cantidad_unidades: Number(r.cantidad_unidades ?? 0),
      categoria_macro: categoriaDevolucion(r),
      accion_observacion: (() => {
        const t = String(r.accion_observacion ?? '').trim();
        return t ? t : null;
      })(),
    }));

    // Cabecera, detalle y marca de devueltos en una transacción: si algo falla no queda a medias.
    let devolucionId: string;
    try {
      devolucionId = await withTransaction(async (db) => {
        const cab = await queryOne<{ id: string }>(
          'insert into devoluciones_vencimientos (sucursal_id, usuario_id) values ($1, $2) returning id',
          [parseInt(sucursalId, 10), operador.idoperador],
          db
        );
        if (!cab) throw new Error('Error al registrar la devolución');
        await insertRows('devoluciones_vencimientos_detalle', detalleRows(cab.id), { db });
        await execute(
          'update controles_vencimientos_detalle set vendido = 0, devuelto = 1 where id = any($1::uuid[]) and devuelto = 0',
          [rows.map((r) => String(r.id))],
          db
        );
        return cab.id;
      });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }

    return NextResponse.json({ ok: true, devolucion_id: devolucionId });
  }

  if (
    rawBody &&
    typeof rawBody === 'object' &&
    rawBody.id != null &&
    Object.prototype.hasOwnProperty.call(rawBody, 'accion_observacion')
  ) {
    const bid = String(rawBody.id);
    const texto =
      typeof rawBody.accion_observacion === 'string' ? rawBody.accion_observacion : String(rawBody.accion_observacion ?? '');

    let row: { sucursal_id: number } | null;
    try {
      row = await queryOne<{ sucursal_id: number }>(
        `select c.sucursal_id
           from controles_vencimientos_detalle d
           join controles_vencimientos c on c.id = d.control_id
          where d.id = $1`,
        [bid]
      );
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    if (!row) return NextResponse.json({ error: 'Registro no encontrado' }, { status: 404 });

    const sucursalRow = row.sucursal_id;
    if (String(sucursalRow) !== String(sucursalId)) {
      return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
    }

    const trimmed = texto.trim();
    try {
      await execute('update controles_vencimientos_detalle set accion_observacion = $1 where id = $2', [
        trimmed || null,
        bid,
      ]);
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }

    return NextResponse.json({ ok: true, accion_observacion: trimmed || null });
  }

  return NextResponse.json({ error: 'Solicitud inválida' }, { status: 400 });
}
