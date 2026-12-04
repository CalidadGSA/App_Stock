/**
 * Agregados por sucursal para los informes mensual y trimestral, resueltos en Postgres.
 *
 * Las dos consultas más caras de esas pantallas se hacían por sucursal y traían miles de filas
 * por PostgREST para contarlas en Node. Con las funciones de la migración 030 se resuelven en
 * una sola llamada para todas las sucursales.
 *
 * Si la migración todavía no está aplicada, las funciones devuelven `null` y el llamador sigue
 * por el camino viejo: la pantalla anda igual, solo más lenta.
 */

import { query } from '@/lib/db/app-db';
import { rangoFechasArgentinaIso } from '@/lib/utils';
import { productosExcluidosDeMetricasDiferencias } from '@/lib/inventario/exclusion-metricas-diferencias';
import {
  calcularProgresoPsicotropicos,
  VUELTAS_PSICOS_DEFAULT,
} from '@/lib/inventario/vueltas-psicos-sucursal';
import type { ProgresoTrimestreMacro } from '@/lib/inventario/trimestre-base';

const MACROS: ReadonlyArray<ProgresoTrimestreMacro['macro']> = [
  'FARMA',
  'BIENESTAR',
  'PSICOTROPICOS',
];

/** Una función que falta (migración sin aplicar) no es un error a propagar: se cae al camino viejo. */
function faltaLaFuncion(mensaje: string): boolean {
  return /does not exist|could not find the function|schema cache|PGRST202/i.test(mensaje);
}

/**
 * Productos distintos con diferencia por sucursal en el período, sin los productos baratos.
 * `auditoria=false` son los controles de sucursal, que es lo que muestran los informes.
 * Sin la migración 037 la función no acepta la exclusión: devuelve `null` y el llamador usa
 * el camino viejo, que también excluye.
 */
export async function cargarProductosConDiferenciaPorSucursal(
  fechaInicio: string,
  fechaFin: string,
  auditoria = false
): Promise<Map<number, number> | null> {
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(fechaInicio, fechaFin);
  const excluidos = await productosExcluidosDeMetricasDiferencias();

  let data: Array<{ sucursal_id: number; productos: number }>;
  try {
    data = await query(
      `select * from admin_productos_con_diferencia_por_sucursal(
         p_desde => $1::timestamptz, p_hasta => $2::timestamptz,
         p_auditoria => $3::boolean, p_excluir_productos => $4::text[])`,
      [desdeIso, hastaIso, auditoria, [...excluidos]]
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!faltaLaFuncion(msg)) console.warn('cargarProductosConDiferenciaPorSucursal:', msg);
    return null;
  }

  const out = new Map<number, number>();
  for (const row of data) {
    out.set(Number(row.sucursal_id), Number(row.productos ?? 0));
  }
  return out;
}

/**
 * Avance del padrón por sucursal y categoría macro, con el mismo formato que
 * `obtenerProgresoPorTrimestreLabel`. Los psicotrópicos cuentan vueltas completas.
 */
export async function cargarProgresoBasePorSucursal(
  trimestre: string,
  vueltasPsicos: Map<number, number>
): Promise<Map<number, ProgresoTrimestreMacro[]> | null> {
  if (!trimestre.trim()) return null;

  type Fila = {
    idsucursal: number;
    categoriamacro: string;
    total: number;
    inventariados: number;
    suma_veces: number;
  };

  let data: Fila[];
  try {
    data = await query<Fila>('select * from admin_progreso_base_productos(p_trimestre => $1::text)', [trimestre]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!faltaLaFuncion(msg)) console.warn('cargarProgresoBasePorSucursal:', msg);
    return null;
  }

  const porSucursal = new Map<number, Map<string, Fila>>();
  for (const row of data) {
    const suc = Number(row.idsucursal);
    if (!Number.isFinite(suc)) continue;
    const macro = String(row.categoriamacro ?? '').trim().toUpperCase();
    let m = porSucursal.get(suc);
    if (!m) {
      m = new Map<string, Fila>();
      porSucursal.set(suc, m);
    }
    m.set(macro, row);
  }

  const out = new Map<number, ProgresoTrimestreMacro[]>();
  for (const [suc, porMacro] of porSucursal) {
    const vueltas = vueltasPsicos.get(suc) ?? VUELTAS_PSICOS_DEFAULT;

    out.set(
      suc,
      MACROS.map((macro) => {
        const fila = porMacro.get(macro);
        const productos = Number(fila?.total ?? 0);

        if (macro === 'PSICOTROPICOS') {
          const psico = calcularProgresoPsicotropicos(
            productos,
            Number(fila?.suma_veces ?? 0),
            vueltas
          );
          return {
            macro,
            total: psico.total,
            inventariados: psico.inventariados,
            pendientes: psico.pendientes,
            porcentaje: psico.porcentaje,
          };
        }

        const inventariados = Number(fila?.inventariados ?? 0);
        return {
          macro,
          total: productos,
          inventariados,
          pendientes: Math.max(0, productos - inventariados),
          porcentaje: productos > 0 ? Math.round((inventariados / productos) * 100) : 0,
        };
      })
    );
  }

  return out;
}

/** Totales de un arreglo por macro, igual que `totalesDesdeProgresoPorMacro`. */
export function totalesProgresoMacro(porMacro: ProgresoTrimestreMacro[]): {
  total: number;
  inventariados: number;
  pendientes: number;
  porcentaje: number;
} {
  const total = porMacro.reduce((acc, m) => acc + m.total, 0);
  const inventariados = porMacro.reduce((acc, m) => acc + m.inventariados, 0);
  return {
    total,
    inventariados,
    pendientes: Math.max(0, total - inventariados),
    porcentaje: total > 0 ? Math.round((inventariados / total) * 100) : 0,
  };
}
