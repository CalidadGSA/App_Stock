/**
 * Generación de las bases de inventario de un trimestre (sucursales + droguería).
 *
 * Tarda varios minutos, así que corre en segundo plano y deja el progreso en memoria:
 * la app corre con una sola instancia de PM2 en modo fork, así que alcanza. Si el proceso
 * se reinicia en el medio, el job se pierde y hay que volver a dispararlo.
 */

import { execute, insertRows, queryOne } from '@/lib/db/app-db';
import { SUCURSAL_ID_DROGUERIA } from '@/lib/sucursales/drogueria';
import { contarDiasHabiles } from '@/lib/fechas/feriados-argentina';
import {
  leerCategoriaMacroPadronCompleto,
  leerPadronActivos,
  type PadronProducto,
} from '@/lib/inventario/generar-base/padron';
import { construirBaseSucursales } from '@/lib/inventario/generar-base/sucursales';
import { construirBaseDrogueria } from '@/lib/inventario/generar-base/drogueria';
import {
  construirCantidadInventario,
  leerVueltasPsicos,
  type EntradaCantidad,
} from '@/lib/inventario/generar-base/cantidad-inventario';
import {
  rangoCalendarioCuatrimestre,
  type Cuatrimestre,
} from '@/lib/inventario/trimestre-periodo';

const TAM_LOTE_INSERT = 1000;

export interface ParametrosGeneracion {
  anio: number;
  cuatrimestre: Cuatrimestre;
  /** Sucursales elegidas; puede incluir la droguería. */
  sucursales: number[];
  reemplazar: boolean;
}

export interface ResumenGeneracion {
  trimestre: string;
  fechaInicio: string;
  fechaFin: string;
  diasHabiles: number;
  sucursalesGeneradas: number[];
  incluyeDrogueria: boolean;
  filasSucursales: number;
  filasDrogueria: number;
  filasCantidadInventario: number;
  porCategoria: Record<string, number>;
  detalleSucursales: Array<{ idsucursal: number; filas: number }>;
  excluidos: {
    hospitalarios: number;
    precioMinimo: number;
    sinMovimiento: number;
    drogueriaSinPadron: number;
  };
  segundos: number;
}

export type EstadoGeneracion = 'inactivo' | 'corriendo' | 'completado' | 'error';

export interface ProgresoGeneracion {
  id: string;
  estado: EstadoGeneracion;
  paso: string;
  porcentaje: number;
  iniciado: string | null;
  terminado: string | null;
  operador: string | null;
  parametros: (ParametrosGeneracion & { trimestre: string }) | null;
  resumen: ResumenGeneracion | null;
  error: string | null;
  /** Los datos viejos ya se borraron: si falla acá, el trimestre queda incompleto. */
  escrituraIniciada: boolean;
}

const PROGRESO_INICIAL: ProgresoGeneracion = {
  id: '',
  estado: 'inactivo',
  paso: '',
  porcentaje: 0,
  iniciado: null,
  terminado: null,
  operador: null,
  parametros: null,
  resumen: null,
  error: null,
  escrituraIniciada: false,
};

type EstadoGlobal = { progreso: ProgresoGeneracion };

function estado(): EstadoGlobal {
  const g = globalThis as typeof globalThis & { __generarBaseProductos?: EstadoGlobal };
  if (!g.__generarBaseProductos) {
    g.__generarBaseProductos = { progreso: { ...PROGRESO_INICIAL } };
  }
  return g.__generarBaseProductos;
}

export function progresoGeneracion(): ProgresoGeneracion {
  return { ...estado().progreso };
}

export function etiquetaTrimestre(anio: number, cuatrimestre: Cuatrimestre): string {
  return `Q${cuatrimestre}${anio}`;
}

function actualizar(cambios: Partial<ProgresoGeneracion>): void {
  estado().progreso = { ...estado().progreso, ...cambios };
}

export type InicioGeneracion =
  | { ok: true; progreso: ProgresoGeneracion }
  | { ok: false; error: string; progreso: ProgresoGeneracion };

/**
 * Arranca la generación en segundo plano. Devuelve enseguida; el avance se consulta
 * con `progresoGeneracion()`.
 */
export function iniciarGeneracion(
  params: ParametrosGeneracion,
  operador: string
): InicioGeneracion {
  if (estado().progreso.estado === 'corriendo') {
    return {
      ok: false,
      error: 'Ya hay una generación en curso. Esperá a que termine.',
      progreso: progresoGeneracion(),
    };
  }

  const trimestre = etiquetaTrimestre(params.anio, params.cuatrimestre);

  estado().progreso = {
    ...PROGRESO_INICIAL,
    id: `${trimestre}-${Date.now()}`,
    estado: 'corriendo',
    paso: 'Preparando',
    iniciado: new Date().toISOString(),
    operador,
    parametros: { ...params, trimestre },
  };

  void ejecutar(params, trimestre).catch((e) => {
    actualizar({
      estado: 'error',
      terminado: new Date().toISOString(),
      error: e instanceof Error ? e.message : String(e),
    });
  });

  return { ok: true, progreso: progresoGeneracion() };
}

async function ejecutar(params: ParametrosGeneracion, trimestre: string): Promise<void> {
  const comienzo = Date.now();

  const { fecha_inicio: fechaInicio, fecha_fin: fechaFin } = rangoCalendarioCuatrimestre(
    params.anio,
    params.cuatrimestre
  );

  const incluyeDrogueria = params.sucursales.includes(SUCURSAL_ID_DROGUERIA);
  const sucursalesFarmacia = params.sucursales.filter((s) => s !== SUCURSAL_ID_DROGUERIA);

  const paso = (mensaje: string, porcentaje: number) =>
    actualizar({ paso: mensaje, porcentaje });

  // ── Lectura ────────────────────────────────────────────────────────────────
  paso('Leyendo el padrón de productos', 3);
  const padron = sucursalesFarmacia.length
    ? (await leerPadronActivos()).porProducto
    : new Map<number, PadronProducto>();

  const sucursales = await construirBaseSucursales({
    sucursales: sucursalesFarmacia,
    trimestre,
    fechaInicio,
    fechaFin,
    padron,
    onPaso: (m) => paso(m, 10),
  });
  paso('Base de sucursales armada', 35);

  let drogueria: Awaited<ReturnType<typeof construirBaseDrogueria>> | null = null;
  if (incluyeDrogueria) {
    const categoriaMacroPorProducto = await leerCategoriaMacroPadronCompleto();
    drogueria = await construirBaseDrogueria({
      trimestre,
      fechaInicio,
      fechaFin,
      categoriaMacroPorProducto,
      onPaso: (m) => paso(m, 40),
    });
  }
  paso('Bases armadas', 45);

  // ── Cantidades diarias ─────────────────────────────────────────────────────
  const entradas: EntradaCantidad[] = sucursales.filas.map((f) => ({
    idsucursal: f.idsucursal,
    categoriamacro: f.categoriamacro,
  }));
  for (const f of drogueria?.filas ?? []) {
    entradas.push({ idsucursal: SUCURSAL_ID_DROGUERIA, categoriamacro: f.categoriamacro });
  }

  // Incluye la droguería: su selección diaria de psicotrópicos también se corta por
  // `vueltas_psicos` (base-productos-drogueria.ts), así que la meta tiene que usar el mismo valor.
  const vueltasPsicos = await leerVueltasPsicos(params.sucursales);
  const cantidades = construirCantidadInventario({
    entradas,
    trimestre,
    fechaInicio,
    fechaFin,
    vueltasPsicos,
  });

  // ── Escritura ──────────────────────────────────────────────────────────────
  actualizar({ escrituraIniciada: true });
  paso('Borrando la base anterior del trimestre', 50);

  for (const sucursal of sucursalesFarmacia) {
    try {
      await execute('delete from base_productos where trimestre = $1 and idsucursal = $2', [
        trimestre,
        sucursal,
      ]);
    } catch (e) {
      throw new Error(`No se pudo borrar la base de la sucursal ${sucursal}: ${mensajeError(e)}`);
    }
  }

  if (incluyeDrogueria) {
    try {
      await execute('delete from base_productos_drogueria where trimestre = $1', [trimestre]);
    } catch (e) {
      throw new Error(`No se pudo borrar la base de la droguería: ${mensajeError(e)}`);
    }
  }

  try {
    await execute(
      'delete from cantidad_inventario where trimestre = $1 and "idSucursal" = any($2::int[])',
      [trimestre, params.sucursales]
    );
  } catch (e) {
    throw new Error(`No se pudo borrar cantidad_inventario: ${mensajeError(e)}`);
  }

  const totalFilas = sucursales.filas.length + (drogueria?.filas.length ?? 0);
  let escritas = 0;

  const avanceEscritura = (n: number) => {
    escritas += n;
    const proporcion = totalFilas > 0 ? escritas / totalFilas : 1;
    paso(
      `Guardando productos (${escritas.toLocaleString('es-AR')} de ${totalFilas.toLocaleString('es-AR')})`,
      55 + Math.round(proporcion * 40)
    );
  };

  await insertarEnLotes('base_productos', sucursales.filas, avanceEscritura);
  if (drogueria) {
    await insertarEnLotes('base_productos_drogueria', drogueria.filas, avanceEscritura);
  }

  paso('Guardando cantidades diarias', 97);
  await insertarEnLotes('cantidad_inventario', cantidades, () => {});

  // ── Resumen ────────────────────────────────────────────────────────────────
  const porCategoria: Record<string, number> = {};
  for (const f of sucursales.filas) {
    porCategoria[f.categoriamacro] = (porCategoria[f.categoriamacro] ?? 0) + 1;
  }
  for (const f of drogueria?.filas ?? []) {
    porCategoria[f.categoriamacro] = (porCategoria[f.categoriamacro] ?? 0) + 1;
  }

  const porSucursal = new Map<number, number>();
  for (const f of sucursales.filas) {
    porSucursal.set(f.idsucursal, (porSucursal.get(f.idsucursal) ?? 0) + 1);
  }
  if (drogueria) porSucursal.set(SUCURSAL_ID_DROGUERIA, drogueria.filas.length);

  const resumen: ResumenGeneracion = {
    trimestre,
    fechaInicio,
    fechaFin,
    diasHabiles: contarDiasHabiles(fechaInicio, fechaFin),
    sucursalesGeneradas: [...porSucursal.keys()].sort((a, b) => a - b),
    incluyeDrogueria,
    filasSucursales: sucursales.filas.length,
    filasDrogueria: drogueria?.filas.length ?? 0,
    filasCantidadInventario: cantidades.length,
    porCategoria,
    detalleSucursales: [...porSucursal.entries()]
      .map(([idsucursal, filas]) => ({ idsucursal, filas }))
      .sort((a, b) => a.idsucursal - b.idsucursal),
    excluidos: {
      hospitalarios: sucursales.conteos.excluidosHospitalarios,
      precioMinimo: sucursales.conteos.excluidosPrecio,
      sinMovimiento: sucursales.conteos.excluidosSinMovimiento,
      drogueriaSinPadron: drogueria?.conteos.sinPadron ?? 0,
    },
    segundos: Math.round((Date.now() - comienzo) / 1000),
  };

  actualizar({
    estado: 'completado',
    paso: 'Listo',
    porcentaje: 100,
    terminado: new Date().toISOString(),
    resumen,
  });
}

function mensajeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function insertarEnLotes(
  tabla: string,
  filas: object[],
  onAvance: (n: number) => void
): Promise<void> {
  for (let i = 0; i < filas.length; i += TAM_LOTE_INSERT) {
    const lote = filas.slice(i, i + TAM_LOTE_INSERT) as Array<Record<string, unknown>>;

    // Un corte de red no debería tirar abajo una corrida de varios minutos.
    let ultimoError = '';
    let insertado = false;
    for (let intento = 1; intento <= 3 && !insertado; intento += 1) {
      try {
        await insertRows(tabla, lote);
        insertado = true;
        break;
      } catch (e) {
        ultimoError = mensajeError(e);
      }
      if (intento < 3) await new Promise((r) => setTimeout(r, 1000 * intento));
    }

    if (!insertado) {
      throw new Error(
        `Falló el guardado en ${tabla} después de 3 intentos (fila ${i + 1}): ${ultimoError}`
      );
    }

    onAvance(lote.length);
  }
}

export interface BaseExistente {
  trimestre: string;
  fechaInicio: string;
  fechaFin: string;
  diasHabiles: number;
  porSucursal: Array<{ idsucursal: number; filas: number; inventariados: number }>;
  drogueria: { filas: number; inventariados: number } | null;
  total: number;
}

/** Qué hay cargado hoy para ese trimestre, para avisar antes de reemplazar. */
export async function leerBaseExistente(
  anio: number,
  cuatrimestre: Cuatrimestre,
  sucursales: number[]
): Promise<BaseExistente> {
  const trimestre = etiquetaTrimestre(anio, cuatrimestre);
  const { fecha_inicio: fechaInicio, fecha_fin: fechaFin } = rangoCalendarioCuatrimestre(
    anio,
    cuatrimestre
  );

  const porSucursal: BaseExistente['porSucursal'] = [];
  let total = 0;

  for (const sucursal of sucursales.filter((s) => s !== SUCURSAL_ID_DROGUERIA)) {
    const conteo = await queryOne<{ filas: number; inventariados: number }>(
      `select count(*)::int as filas,
              count(*) filter (where vecesinventariado > 0)::int as inventariados
         from base_productos
        where trimestre = $1 and idsucursal = $2`,
      [trimestre, sucursal]
    );
    const count = conteo?.filas ?? 0;

    if (count > 0) {
      porSucursal.push({
        idsucursal: sucursal,
        filas: count,
        inventariados: conteo?.inventariados ?? 0,
      });
      total += count;
    }
  }

  let drogueria: BaseExistente['drogueria'] = null;
  if (sucursales.includes(SUCURSAL_ID_DROGUERIA)) {
    const conteo = await queryOne<{ filas: number; inventariados: number }>(
      `select count(*)::int as filas,
              count(*) filter (where vecesinventariado > 0)::int as inventariados
         from base_productos_drogueria
        where trimestre = $1`,
      [trimestre]
    );
    const count = conteo?.filas ?? 0;

    if (count > 0) {
      drogueria = { filas: count, inventariados: conteo?.inventariados ?? 0 };
      total += count;
    }
  }

  return {
    trimestre,
    fechaInicio,
    fechaFin,
    diasHabiles: contarDiasHabiles(fechaInicio, fechaFin),
    porSucursal,
    drogueria,
    total,
  };
}
