import { insertRows, query, queryOne, withTransaction, type Db } from '@/lib/db/app-db';
import { getPadronPorProductos } from '@/lib/padron-final-db';
import {
  metaMedicamentoPorProducto,
  padronParaProducto,
} from '@/lib/vencimientos-drogueria-lab';
import {
  cargarIdSubrubroPorProducto,
  cargarMedicamentoMetaPorProducto,
  cargarNombresPsicofarmacos,
} from '@/lib/vencimientos-drogueria-lab-server';
import {
  entraEnListaParaDevolverConMacro,
  macroParaReglaDevolucion,
  rangoFechasVencimientoQuery,
} from '@/lib/vencimientos/para-devolver';
import { fechaHoyArgentinaYmd } from '@/lib/utils';

export type DetalleParaDevolver = {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string;
  cantidad: number;
  cantidad_unidades: number;
  accion_observacion: string | null;
  categoria_macro: string | null;
  sucursal_id: number;
};

type DetalleRow = {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string;
  cantidad: number;
  cantidad_unidades?: number | null;
  vendido: number;
  accion_observacion: string | null;
  controles_vencimientos: { sucursal_id: number; categoria_macro?: string | null };
};

async function cargarDetallesCandidatos(
  sucursalId: number,
  desdeStr: string,
  hastaStr: string
): Promise<DetalleRow[]> {
  const rows = await query<Omit<DetalleRow, 'controles_vencimientos'> & { sucursal_id: number; categoria_macro: string | null }>(
    `select d.id, d.control_id, d.producto_id_sistema, d.codigo_barras, d.descripcion, d.presentacion,
            d.laboratorio, d.fecha_vencimiento, d.cantidad, d.cantidad_unidades, d.vendido,
            d.accion_observacion, c.sucursal_id, c.categoria_macro
       from controles_vencimientos_detalle d
       join controles_vencimientos c on c.id = d.control_id
      where c.sucursal_id = $1 and d.fecha_vencimiento >= $2 and d.fecha_vencimiento <= $3
        and d.devuelto = 0 and d.eliminado = 0
        -- Con cajas o con unidades sueltas (una línea puede tener solo unidades).
        and (d.cantidad > 0 or d.cantidad_unidades > 0)
      order by d.fecha_vencimiento, d.id`,
    [sucursalId, desdeStr, hastaStr]
  );
  return rows.map(({ sucursal_id, categoria_macro, ...r }) => ({
    ...r,
    controles_vencimientos: { sucursal_id, categoria_macro },
  }));
}

/** Misma elegibilidad que GET /api/vencimientos/para-devolver. */
export async function listarDetallesParaDevolverPorSucursal(
  sucursalId: number,
  hoyYmd: string = fechaHoyArgentinaYmd()
): Promise<DetalleParaDevolver[]> {
  const { desde: desdeStr, hasta: hastaStr } = rangoFechasVencimientoQuery(hoyYmd);
  const rows = await cargarDetallesCandidatos(sucursalId, desdeStr, hastaStr);

  const productoIds = Array.from(
    new Set(rows.map((r) => String(r.producto_id_sistema ?? '').trim()).filter(Boolean))
  );

  const padronPorProducto = new Map<
    string,
    {
      cat_macro: string | null;
      categoria: string | null;
      subrubro: string | null;
      categoriastock: string | null;
    }
  >();
  const chunkSize = 800;
  for (let i = 0; i < productoIds.length; i += chunkSize) {
    const lote = productoIds.slice(i, i + chunkSize);
    const padronLote = await getPadronPorProductos(lote);
    for (const [k, v] of padronLote) {
      const key = String(k).trim();
      if (!key) continue;
      padronPorProducto.set(key, v);
      const num = Number(key);
      if (Number.isFinite(num)) padronPorProducto.set(String(num), v);
    }
  }

  let idSubrubroPorProducto = new Map<string, number | null>();
  try {
    idSubrubroPorProducto = await cargarIdSubrubroPorProducto(productoIds);
  } catch {
    idSubrubroPorProducto = new Map();
  }

  let medicamentoMetaPorProducto = new Map<
    string,
    { codlab: number | null; idpsicofarmaco: string | null }
  >();
  let nombrePsicoPorId = new Map<string, string>();
  try {
    medicamentoMetaPorProducto = await cargarMedicamentoMetaPorProducto(productoIds);
  } catch {
    medicamentoMetaPorProducto = new Map();
  }
  try {
    nombrePsicoPorId = await cargarNombresPsicofarmacos();
  } catch {
    nombrePsicoPorId = new Map();
  }

  const elegibles: DetalleParaDevolver[] = [];

  for (const r of rows) {
    if (Number(r.vendido ?? 0) === 1) continue;

    const pid = String(r.producto_id_sistema ?? '').trim();
    const padron = padronParaProducto(padronPorProducto, pid);
    const meta = metaMedicamentoPorProducto(medicamentoMetaPorProducto, pid);
    const idsubrubro =
      idSubrubroPorProducto.get(pid) ??
      (Number.isFinite(Number(pid)) ? idSubrubroPorProducto.get(String(Number(pid))) : undefined) ??
      null;
    const cat = macroParaReglaDevolucion(
      padron,
      meta,
      nombrePsicoPorId,
      idsubrubro,
      r.controles_vencimientos?.categoria_macro ?? null
    );
    const fechaVencStr = String(r.fecha_vencimiento ?? '').trim().slice(0, 10);
    if (!entraEnListaParaDevolverConMacro(cat, fechaVencStr, hoyYmd)) continue;

    elegibles.push({
      id: r.id,
      control_id: r.control_id,
      producto_id_sistema: pid,
      codigo_barras: String(r.codigo_barras ?? ''),
      descripcion: r.descripcion,
      presentacion: r.presentacion ?? null,
      laboratorio: r.laboratorio ?? null,
      fecha_vencimiento: fechaVencStr,
      cantidad: Number(r.cantidad ?? 0),
      cantidad_unidades: Number(r.cantidad_unidades ?? 0),
      accion_observacion:
        r.accion_observacion != null && String(r.accion_observacion).trim() !== ''
          ? String(r.accion_observacion)
          : null,
      categoria_macro: cat,
      sucursal_id: Number(r.controles_vencimientos?.sucursal_id),
    });
  }

  return elegibles;
}

/** Cantidad de líneas elegibles en «para devolver» (misma lógica que GET /api/vencimientos/para-devolver). */
export async function contarProductosParaDevolver(
  sucursalId: number,
  hoyYmd: string = fechaHoyArgentinaYmd()
): Promise<number> {
  const items = await listarDetallesParaDevolverPorSucursal(sucursalId, hoyYmd);
  return items.length;
}

export async function registrarDevolucionMasiva(
  sucursalId: number,
  usuarioId: number,
  detalles: DetalleParaDevolver[]
): Promise<{ devolucion_id: string; cantidad: number }> {
  if (detalles.length === 0) {
    throw new Error('No hay detalles para devolver');
  }

  for (const d of detalles) {
    if (d.sucursal_id !== sucursalId) {
      throw new Error(`Detalle ${d.id} no pertenece a la sucursal ${sucursalId}`);
    }
  }

  // Cabecera, detalle y marca de devueltos juntos: si algo falla no queda una devolución a medias.
  return withTransaction(async (db: Db) => {
    const cab = await queryOne<{ id: string }>(
      'insert into devoluciones_vencimientos (sucursal_id, usuario_id) values ($1, $2) returning id',
      [sucursalId, usuarioId],
      db
    );
    if (!cab) throw new Error('Error al registrar la devolución');

    const devolucionId = cab.id;
    const ids = detalles.map((d) => d.id);

    const detalleRows = detalles.map((d) => ({
      devolucion_id: devolucionId,
      detalle_vencimiento_id: d.id,
      control_id: d.control_id,
      producto_id_sistema: d.producto_id_sistema,
      codigo_barras: d.codigo_barras,
      descripcion: d.descripcion,
      presentacion: d.presentacion,
      laboratorio: d.laboratorio,
      fecha_vencimiento: d.fecha_vencimiento,
      cantidad: d.cantidad,
      cantidad_unidades: d.cantidad_unidades,
      categoria_macro: d.categoria_macro,
      accion_observacion: d.accion_observacion,
    }));

    await insertRows('devoluciones_vencimientos_detalle', detalleRows, { db });
    await query(
      'update controles_vencimientos_detalle set vendido = 0, devuelto = 1 where id = any($1::uuid[])',
      [ids],
      db
    );

    return { devolucion_id: devolucionId, cantidad: detalles.length };
  });
}

export type ResumenDevolucionMasivaSucursal = {
  sucursal_id: number;
  nombre: string;
  elegibles: number;
  devolucion_id?: string;
  error?: string;
};

export type ResultadoDevolucionMasiva = {
  hoy: string;
  dry_run: boolean;
  usuario_id: number;
  total_elegibles: number;
  total_devueltos: number;
  sucursales: ResumenDevolucionMasivaSucursal[];
};

async function resolverUsuarioId(): Promise<number> {
  const fromEnv = String(process.env.DEVOLUCION_MASIVA_USUARIO_ID ?? '').trim();
  if (fromEnv) {
    const id = parseInt(fromEnv, 10);
    if (!Number.isFinite(id) || id <= 0) {
      throw new Error('DEVOLUCION_MASIVA_USUARIO_ID inválido');
    }
    return id;
  }

  const data = await queryOne<{ idoperador: number }>(
    `select idoperador from operadores where rol = 'superadmin' order by idoperador limit 1`
  );
  const id = Number(data?.idoperador);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error(
      'Definí DEVOLUCION_MASIVA_USUARIO_ID o asegurate de tener un operador superadmin'
    );
  }
  return id;
}

/**
 * Marca como devueltos los productos elegibles de «para devolver» en todas las sucursales.
 * Replica PATCH ?devolver_todos=1 sucursal por sucursal.
 */
export async function ejecutarDevolucionMasivaTodasSucursales(
  opts?: { dryRun?: boolean; hoyYmd?: string; sucursalIds?: number[] }
): Promise<ResultadoDevolucionMasiva> {
  const dryRun = opts?.dryRun !== false;
  const hoy = opts?.hoyYmd ?? fechaHoyArgentinaYmd();
  const usuarioId = dryRun ? 0 : await resolverUsuarioId();

  const sucRows = await query<{ sucursal: number; nombrefantasia: string | null }>(
    'select sucursal, nombrefantasia from sucursales order by sucursal'
  );

  const filtro = opts?.sucursalIds?.length
    ? new Set(opts.sucursalIds.map((x) => Number(x)))
    : null;

  const sucursales = sucRows.filter((s) => (filtro ? filtro.has(Number(s.sucursal)) : true));

  const resumen: ResumenDevolucionMasivaSucursal[] = [];
  let totalElegibles = 0;
  let totalDevueltos = 0;

  for (const suc of sucursales) {
    const sucursalId = Number(suc.sucursal);
    const nombre = String(suc.nombrefantasia ?? `Sucursal ${sucursalId}`);

    try {
      const elegibles = await listarDetallesParaDevolverPorSucursal(sucursalId, hoy);
      totalElegibles += elegibles.length;

      if (elegibles.length === 0) {
        resumen.push({ sucursal_id: sucursalId, nombre, elegibles: 0 });
        continue;
      }

      if (dryRun) {
        resumen.push({ sucursal_id: sucursalId, nombre, elegibles: elegibles.length });
        continue;
      }

      const { devolucion_id, cantidad } = await registrarDevolucionMasiva(
        sucursalId,
        usuarioId,
        elegibles
      );
      totalDevueltos += cantidad;
      resumen.push({
        sucursal_id: sucursalId,
        nombre,
        elegibles: cantidad,
        devolucion_id,
      });
    } catch (e) {
      resumen.push({
        sucursal_id: sucursalId,
        nombre,
        elegibles: 0,
        error: (e as Error).message,
      });
    }
  }

  return {
    hoy,
    dry_run: dryRun,
    usuario_id: usuarioId,
    total_elegibles: totalElegibles,
    total_devueltos: totalDevueltos,
    sucursales: resumen,
  };
}
