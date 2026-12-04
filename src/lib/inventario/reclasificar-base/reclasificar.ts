/**
 * Pasa la base de sucursales (`base_productos`) de un trimestre ya generado a la clasificación
 * por `padron_final.categoriastock`, sin regenerarla: conserva qué productos están y cuántas
 * veces se inventariaron, y solo cambia la categoría macro, el orden del recorrido y las
 * cantidades diarias de las sucursales.
 *
 * La droguería NO se toca (ni `base_productos_drogueria` ni sus cantidades diarias): sigue
 * clasificada por `proveedormarrone`.
 *
 * Lo usan el botón de /admin/base-productos (ver `job.ts`) y el script
 * scripts/reclasificar-base-categoriastock.ts. Necesita las migraciones 035 y 036.
 *
 * Se puede correr con la app en uso:
 *  - Cada sucursal se escribe de una sola vez (función SQL), nunca queda a medias.
 *  - Los productos que están en un inventario abierto también se mueven: desde la 036 el cierre
 *    les suma la vuelta aunque hayan cambiado de categoría.
 *  - Antes de escribir deja un respaldo en backups/ con categoría, orden y cantidades diarias,
 *    que `restaurarReclasificacion` vuelve a poner.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { execute, insertRows, query, queryOne } from '@/lib/db/app-db';
import { SUCURSAL_ID_DROGUERIA } from '@/lib/sucursales/drogueria';
import { contarDiasHabiles } from '@/lib/fechas/feriados-argentina';
import {
  leerPadronActivos,
  type CategoriaMacro,
  type PadronProducto,
} from '@/lib/inventario/generar-base/padron';
import { compararRecorridoSucursal } from '@/lib/inventario/generar-base/sucursales';
import {
  construirCantidadInventario,
  leerVueltasPsicos,
  type EntradaCantidad,
} from '@/lib/inventario/generar-base/cantidad-inventario';

type FilaSucursal = {
  idsucursal: number;
  idproducto: number;
  categoriamacro: string;
  orden: number | null;
  vecesinventariado: number;
  fechainicio: string;
  fechafin: string;
};

type FilaCantidad = {
  id: number;
  idSucursal: number;
  categoriaMacro: string;
  trimestre: string;
  cantidadTotal: number;
  cantidadDiaria: number;
  dias: number;
};

type CambioFila = { idproducto: number; categoriamacro: string; orden: number };

type Respaldo = {
  trimestre: string;
  creado: string;
  sucursales: Record<string, CambioFila[]>;
  /** Solo las de las sucursales de `base_productos` (nunca la droguería). */
  cantidades: FilaCantidad[];
};

export type CambioCantidadDiaria = {
  idSucursal: number;
  categoriaMacro: string;
  totalAntes: number | null;
  totalDespues: number;
  diariaAntes: number | null;
  diariaDespues: number;
};

export type ResumenReclasificacion = {
  trimestre: string;
  aplicado: boolean;
  filas: number;
  sucursales: number;
  diasHabiles: number;
  porCategoriaAntes: Record<string, number>;
  porCategoriaDespues: Record<string, number>;
  /** "Bienestar → Farma": cantidad de filas. */
  cambiosDeCategoria: Record<string, number>;
  cambianDeCategoria: number;
  /** De las que cambian, cuántas ya se habían inventariado (conservan el conteo). */
  yaInventariadas: number;
  /** Filas a escribir (categoría u orden). */
  filasAEscribir: number;
  cantidadesDiarias: CambioCantidadDiaria[];
  /** Solo al aplicar. */
  filasEscritas: number;
  /** Productos que la función SQL no movió por estar en un inventario abierto (sin la 036). */
  retenidas: number;
  cantidadesGuardadas: { actualizadas: number; agregadas: number; borradas: number } | null;
  archivoRespaldo: string | null;
  segundos: number;
};

// ── Utilidades ────────────────────────────────────────────────────────────────

/** 'FARMA', 'farma' y 'Farma' son la misma categoría (la app compara con ilike). */
function mismaMacro(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function contar<T>(items: T[], clave: (t: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) out[clave(it)] = (out[clave(it)] ?? 0) + 1;
  return out;
}

function mensajeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ── Lectura ───────────────────────────────────────────────────────────────────

async function leerBaseSucursales(trimestre: string): Promise<FilaSucursal[]> {
  return query<FilaSucursal>(
    `select idsucursal, idproducto, categoriamacro, orden, vecesinventariado, fechainicio, fechafin
       from base_productos
      where trimestre = $1
      order by idsucursal, idproducto`,
    [trimestre]
  );
}

/** Cantidades diarias de las sucursales indicadas (la droguería se excluye siempre). */
async function leerCantidades(trimestre: string, sucursales: number[]): Promise<FilaCantidad[]> {
  const ids = sucursales.filter((s) => s !== SUCURSAL_ID_DROGUERIA);
  if (ids.length === 0) return [];
  try {
    return await query<FilaCantidad>(
      `select id, "idSucursal", "categoriaMacro", trimestre, "cantidadTotal", "cantidadDiaria", dias
         from cantidad_inventario
        where trimestre = $1 and "idSucursal" = any($2::int[])`,
      [trimestre, ids]
    );
  } catch (e) {
    throw new Error(`cantidad_inventario: ${mensajeError(e)}`);
  }
}

// ── Cálculo ───────────────────────────────────────────────────────────────────

type PlanSucursal = {
  idsucursal: number;
  cambios: CambioFila[];
  moverMacro: number;
  moverInventariados: number;
  porMovimiento: Record<string, number>;
};

/**
 * Categoría nueva de cada fila (como la pondría el generador: sin ficha activa en el padrón,
 * «Sin padrón») y orden renumerado por sucursal y categoría con el criterio del generador.
 */
function planificarSucursales(
  filas: FilaSucursal[],
  padron: Map<number, PadronProducto>
): { planes: PlanSucursal[]; finales: Array<{ idsucursal: number; categoriamacro: string }> } {
  const porSucursal = new Map<number, FilaSucursal[]>();
  for (const f of filas) {
    const g = porSucursal.get(f.idsucursal);
    if (g) g.push(f);
    else porSucursal.set(f.idsucursal, [f]);
  }

  const planes: PlanSucursal[] = [];
  const finales: Array<{ idsucursal: number; categoriamacro: string }> = [];

  for (const [idsucursal, grupo] of [...porSucursal].sort((a, b) => a[0] - b[0])) {
    let moverInventariados = 0;
    const porMovimiento: Record<string, number> = {};

    const destino = grupo.map((f) => {
      const ficha = padron.get(f.idproducto) ?? null;
      const nueva: CategoriaMacro = ficha ? ficha.macro : 'Sin padron';
      if (!mismaMacro(f.categoriamacro, nueva)) {
        const clave = `${f.categoriamacro} → ${nueva}`;
        porMovimiento[clave] = (porMovimiento[clave] ?? 0) + 1;
        if (f.vecesinventariado > 0) moverInventariados += 1;
      }
      return { fila: f, ficha, macro: nueva as string };
    });

    // Renumerar cada categoría desde 1, con el recorrido del generador.
    const porMacro = new Map<string, typeof destino>();
    for (const d of destino) {
      const g = porMacro.get(d.macro);
      if (g) g.push(d);
      else porMacro.set(d.macro, [d]);
    }

    const cambios: CambioFila[] = [];
    for (const [macro, items] of porMacro) {
      items.sort((a, b) =>
        compararRecorridoSucursal(
          macro as CategoriaMacro,
          { idproducto: a.fila.idproducto, padron: a.ficha },
          { idproducto: b.fila.idproducto, padron: b.ficha }
        )
      );
      items.forEach((d, i) => {
        const orden = i + 1;
        finales.push({ idsucursal, categoriamacro: macro });
        if (d.fila.categoriamacro !== macro || d.fila.orden !== orden) {
          cambios.push({ idproducto: d.fila.idproducto, categoriamacro: macro, orden });
        }
      });
    }

    planes.push({
      idsucursal,
      cambios,
      moverMacro: Object.values(porMovimiento).reduce((a, b) => a + b, 0),
      moverInventariados,
      porMovimiento,
    });
  }

  return { planes, finales };
}

/** Cantidades diarias con la misma cuenta que el generador, a partir de cómo queda la base. */
async function calcularCantidades(
  trimestre: string,
  entradas: EntradaCantidad[],
  fechaInicio: string,
  fechaFin: string
) {
  const sucursales = [...new Set(entradas.map((e) => e.idsucursal))];
  const vueltasPsicos = await leerVueltasPsicos(sucursales);
  return construirCantidadInventario({ entradas, trimestre, fechaInicio, fechaFin, vueltasPsicos });
}

/**
 * Actualiza las filas que existen, agrega las nuevas y borra las categorías que quedaron vacías.
 * `actuales` tiene que venir solo de las sucursales de `base_productos`: lo que esté ahí y no
 * en `nuevas` se borra.
 */
async function guardarCantidades(
  trimestre: string,
  actuales: FilaCantidad[],
  nuevas: Array<Omit<FilaCantidad, 'id'>>
): Promise<{ actualizadas: number; agregadas: number; borradas: number }> {
  if (
    actuales.some((a) => a.idSucursal === SUCURSAL_ID_DROGUERIA) ||
    nuevas.some((n) => n.idSucursal === SUCURSAL_ID_DROGUERIA)
  ) {
    throw new Error('Las cantidades de la droguería no se tocan desde la reclasificación.');
  }

  const clave = (s: number, m: string) => `${s}|${m.trim().toLowerCase()}`;
  const porClave = new Map(actuales.map((a) => [clave(a.idSucursal, a.categoriaMacro), a]));
  let actualizadas = 0;
  let agregadas = 0;
  let borradas = 0;

  for (const n of nuevas) {
    const actual = porClave.get(clave(n.idSucursal, n.categoriaMacro));
    porClave.delete(clave(n.idSucursal, n.categoriaMacro));
    if (actual) {
      if (
        actual.cantidadTotal === n.cantidadTotal &&
        actual.cantidadDiaria === n.cantidadDiaria &&
        actual.dias === n.dias
      ) {
        continue;
      }
      try {
        await execute(
          `update cantidad_inventario
              set "cantidadTotal" = $1, "cantidadDiaria" = $2, dias = $3, updated_at = $4::timestamptz
            where id = $5`,
          [n.cantidadTotal, n.cantidadDiaria, n.dias, new Date().toISOString(), actual.id]
        );
      } catch (e) {
        throw new Error(`cantidad_inventario (${n.idSucursal} ${n.categoriaMacro}): ${mensajeError(e)}`);
      }
      actualizadas += 1;
    } else {
      try {
        await insertRows('cantidad_inventario', [{ ...n, trimestre }]);
      } catch (e) {
        throw new Error(`cantidad_inventario (${n.idSucursal} ${n.categoriaMacro}): ${mensajeError(e)}`);
      }
      agregadas += 1;
    }
  }

  // Lo que sobró ya no tiene productos en la base.
  for (const sobrante of porClave.values()) {
    try {
      await execute('delete from cantidad_inventario where id = $1', [sobrante.id]);
    } catch (e) {
      throw new Error(`cantidad_inventario (borrar ${sobrante.id}): ${mensajeError(e)}`);
    }
    borradas += 1;
  }

  return { actualizadas, agregadas, borradas };
}

async function escribirSucursal(
  trimestre: string,
  idsucursal: number,
  filas: CambioFila[]
): Promise<{ actualizadas: number; salteadas: number }> {
  if (filas.length === 0) return { actualizadas: 0, salteadas: 0 };
  try {
    const fila = await queryOne<{ r: { actualizadas: number; salteadas: number } }>(
      `select reclasificar_base_productos(
         p_trimestre => $1::text, p_idsucursal => $2::int, p_filas => $3::jsonb) as r`,
      [trimestre, idsucursal, JSON.stringify(filas)]
    );
    if (!fila) throw new Error('reclasificar_base_productos no devolvió resultado');
    return fila.r;
  } catch (e) {
    throw new Error(`Sucursal ${idsucursal}: ${mensajeError(e)}`);
  }
}

// ── Entrada ───────────────────────────────────────────────────────────────────

/**
 * Calcula la reclasificación y, con `aplicar`, la escribe. Sin `aplicar` no toca nada
 * (simulación). `onPaso` informa el avance (0–100) para la pantalla.
 */
export async function ejecutarReclasificacion(
  opts: {
    trimestre: string;
    aplicar: boolean;
    onPaso?: (mensaje: string, porcentaje: number) => void;
  }
): Promise<ResumenReclasificacion> {
  const comienzo = Date.now();
  const { trimestre, aplicar } = opts;
  const paso = (mensaje: string, porcentaje: number) => opts.onPaso?.(mensaje, porcentaje);

  paso('Leyendo el padrón y la base del trimestre', 5);
  const [padron, baseSuc] = await Promise.all([
    leerPadronActivos(),
    leerBaseSucursales(trimestre),
  ]);
  if (baseSuc.length === 0) throw new Error(`No hay base de sucursales cargada para ${trimestre}.`);

  const sucursales = [...new Set(baseSuc.map((f) => f.idsucursal))].sort((a, b) => a - b);
  if (sucursales.includes(SUCURSAL_ID_DROGUERIA)) {
    throw new Error('La droguería apareció en base_productos: revisar antes de seguir.');
  }
  const cantidades = await leerCantidades(trimestre, sucursales);

  paso('Calculando categorías y recorrido', 25);
  const { fechainicio: fechaInicio, fechafin: fechaFin } = baseSuc[0];
  const { planes, finales } = planificarSucursales(baseSuc, padron.porProducto);

  const cambiosDeCategoria: Record<string, number> = {};
  for (const p of planes) {
    for (const [k, v] of Object.entries(p.porMovimiento)) cambiosDeCategoria[k] = (cambiosDeCategoria[k] ?? 0) + v;
  }

  const nuevasCantidades = await calcularCantidades(
    trimestre,
    finales.map((f) => ({ idsucursal: f.idsucursal, categoriamacro: f.categoriamacro as CategoriaMacro })),
    fechaInicio,
    fechaFin
  );
  const claveCant = (s: number, m: string) => `${s}|${m.toLowerCase()}`;
  const hoy = new Map(cantidades.map((c) => [claveCant(c.idSucursal, c.categoriaMacro), c]));
  const cantidadesDiarias: CambioCantidadDiaria[] = [];
  for (const n of nuevasCantidades) {
    const h = hoy.get(claveCant(n.idSucursal, n.categoriaMacro));
    if (h && h.cantidadTotal === n.cantidadTotal && h.cantidadDiaria === n.cantidadDiaria) continue;
    cantidadesDiarias.push({
      idSucursal: n.idSucursal,
      categoriaMacro: n.categoriaMacro,
      totalAntes: h?.cantidadTotal ?? null,
      totalDespues: n.cantidadTotal,
      diariaAntes: h?.cantidadDiaria ?? null,
      diariaDespues: n.cantidadDiaria,
    });
  }

  const resumen: ResumenReclasificacion = {
    trimestre,
    aplicado: false,
    filas: baseSuc.length,
    sucursales: planes.length,
    diasHabiles: contarDiasHabiles(fechaInicio, fechaFin),
    porCategoriaAntes: contar(baseSuc, (f) => f.categoriamacro),
    porCategoriaDespues: contar(finales, (f) => f.categoriamacro),
    cambiosDeCategoria,
    cambianDeCategoria: planes.reduce((a, p) => a + p.moverMacro, 0),
    yaInventariadas: planes.reduce((a, p) => a + p.moverInventariados, 0),
    filasAEscribir: planes.reduce((a, p) => a + p.cambios.length, 0),
    cantidadesDiarias,
    filasEscritas: 0,
    retenidas: 0,
    cantidadesGuardadas: null,
    archivoRespaldo: null,
    segundos: 0,
  };

  if (!aplicar || resumen.filasAEscribir === 0) {
    resumen.segundos = Math.round((Date.now() - comienzo) / 1000);
    return resumen;
  }

  // ── Respaldo ──
  paso('Guardando un respaldo', 35);
  const respaldo: Respaldo = { trimestre, creado: new Date().toISOString(), sucursales: {}, cantidades };
  for (const f of baseSuc) {
    (respaldo.sucursales[f.idsucursal] ??= []).push({
      idproducto: f.idproducto,
      categoriamacro: f.categoriamacro,
      orden: f.orden ?? 0,
    });
  }
  const dir = path.join(process.cwd(), 'backups');
  mkdirSync(dir, { recursive: true });
  const archivo = path.join(dir, `base-productos-${trimestre}-${respaldo.creado.replace(/[:.]/g, '-')}.json`);
  writeFileSync(archivo, JSON.stringify(respaldo));
  resumen.archivoRespaldo = archivo;

  // ── Escritura ──
  for (const [i, p] of planes.entries()) {
    paso(`Guardando la sucursal ${p.idsucursal}`, 40 + Math.round((i / planes.length) * 50));
    const r = await escribirSucursal(trimestre, p.idsucursal, p.cambios);
    resumen.filasEscritas += r.actualizadas;
    resumen.retenidas += r.salteadas;
  }

  // Las cantidades se recalculan con lo que quedó escrito (por si algo quedó retenido).
  paso('Recalculando las cantidades diarias', 92);
  const baseFinal = await leerBaseSucursales(trimestre);
  const cantidadesFinales = await calcularCantidades(
    trimestre,
    baseFinal.map((f) => ({ idsucursal: f.idsucursal, categoriamacro: f.categoriamacro as CategoriaMacro })),
    fechaInicio,
    fechaFin
  );
  resumen.cantidadesGuardadas = await guardarCantidades(
    trimestre,
    await leerCantidades(trimestre, sucursales),
    cantidadesFinales
  );

  resumen.aplicado = true;
  resumen.segundos = Math.round((Date.now() - comienzo) / 1000);
  return resumen;
}

/** Vuelve a poner la categoría, el orden y las cantidades diarias de un respaldo. */
export async function restaurarReclasificacion(
  archivo: string,
  log: (linea: string) => void = () => {}
): Promise<void> {
  const respaldo = JSON.parse(readFileSync(archivo, 'utf8')) as Respaldo;
  log(`Restaurando ${respaldo.trimestre} desde ${archivo} (respaldo del ${respaldo.creado})`);

  for (const [idsucursal, filas] of Object.entries(respaldo.sucursales)) {
    const r = await escribirSucursal(respaldo.trimestre, Number(idsucursal), filas);
    log(
      `  sucursal ${idsucursal}: ${r.actualizadas} filas` +
        (r.salteadas ? `, ${r.salteadas} retenidas por inventario abierto` : '')
    );
  }

  const sucursales = Object.keys(respaldo.sucursales).map(Number);
  const actuales = await leerCantidades(respaldo.trimestre, sucursales);
  const r = await guardarCantidades(
    respaldo.trimestre,
    actuales,
    respaldo.cantidades.map((c) => ({
      idSucursal: c.idSucursal,
      categoriaMacro: c.categoriaMacro,
      trimestre: c.trimestre,
      cantidadTotal: c.cantidadTotal,
      cantidadDiaria: c.cantidadDiaria,
      dias: c.dias,
    }))
  );
  log(`  cantidades diarias: ${r.actualizadas} actualizadas, ${r.agregadas} agregadas, ${r.borradas} borradas`);
}
