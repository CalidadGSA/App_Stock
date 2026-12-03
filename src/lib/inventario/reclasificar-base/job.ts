/**
 * Reclasificación de una base ya generada (botón «Reclasificar modificados» de
 * /admin/base-productos), en segundo plano: tarda uno o dos minutos y un pedido HTTP normal
 * podría cortarse. Igual que la generación (`generar-base/job.ts`), el progreso vive en memoria
 * de la única instancia de PM2; si el proceso se reinicia en el medio, se vuelve a disparar.
 */

import { createAdminClient } from '@/lib/supabase/server';
import { progresoGeneracion } from '@/lib/inventario/generar-base/job';
import {
  ejecutarReclasificacion,
  type ResumenReclasificacion,
} from '@/lib/inventario/reclasificar-base/reclasificar';

export type EstadoReclasificacion = 'inactivo' | 'corriendo' | 'completado' | 'error';

export interface ProgresoReclasificacion {
  id: string;
  estado: EstadoReclasificacion;
  paso: string;
  porcentaje: number;
  iniciado: string | null;
  terminado: string | null;
  operador: string | null;
  trimestre: string | null;
  resumen: ResumenReclasificacion | null;
  error: string | null;
}

const PROGRESO_INICIAL: ProgresoReclasificacion = {
  id: '',
  estado: 'inactivo',
  paso: '',
  porcentaje: 0,
  iniciado: null,
  terminado: null,
  operador: null,
  trimestre: null,
  resumen: null,
  error: null,
};

function estado(): { progreso: ProgresoReclasificacion } {
  const g = globalThis as typeof globalThis & {
    __reclasificarBaseProductos?: { progreso: ProgresoReclasificacion };
  };
  g.__reclasificarBaseProductos ??= { progreso: { ...PROGRESO_INICIAL } };
  return g.__reclasificarBaseProductos;
}

function actualizar(cambios: Partial<ProgresoReclasificacion>): void {
  estado().progreso = { ...estado().progreso, ...cambios };
}

export function progresoReclasificacion(): ProgresoReclasificacion {
  return { ...estado().progreso };
}

export type InicioReclasificacion =
  | { ok: true; progreso: ProgresoReclasificacion }
  | { ok: false; error: string; progreso: ProgresoReclasificacion };

/** Arranca la reclasificación (aplicándola) y devuelve enseguida. */
export function iniciarReclasificacion(trimestre: string, operador: string): InicioReclasificacion {
  if (estado().progreso.estado === 'corriendo') {
    return { ok: false, error: 'Ya hay una reclasificación en curso.', progreso: progresoReclasificacion() };
  }
  // Las dos escriben base_productos y cantidad_inventario: no pueden pisarse.
  if (progresoGeneracion().estado === 'corriendo') {
    return {
      ok: false,
      error: 'Hay una generación de base en curso. Esperá a que termine.',
      progreso: progresoReclasificacion(),
    };
  }

  estado().progreso = {
    ...PROGRESO_INICIAL,
    id: `${trimestre}-${Date.now()}`,
    estado: 'corriendo',
    paso: 'Preparando',
    iniciado: new Date().toISOString(),
    operador,
    trimestre,
  };

  void (async () => {
    try {
      const admin = await createAdminClient();
      const resumen = await ejecutarReclasificacion(admin, {
        trimestre,
        aplicar: true,
        onPaso: (paso, porcentaje) => actualizar({ paso, porcentaje }),
      });
      actualizar({
        estado: 'completado',
        paso: 'Listo',
        porcentaje: 100,
        terminado: new Date().toISOString(),
        resumen,
      });
      console.info(
        `[base-productos] Reclasificación ${trimestre} por ${operador}: ${resumen.cambianDeCategoria} cambios de categoría, ${resumen.filasEscritas} filas escritas`
      );
    } catch (e) {
      actualizar({
        estado: 'error',
        terminado: new Date().toISOString(),
        error: e instanceof Error ? e.message : String(e),
      });
    }
  })();

  return { ok: true, progreso: progresoReclasificacion() };
}
