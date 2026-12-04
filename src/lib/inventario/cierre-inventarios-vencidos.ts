import { query } from '@/lib/db/app-db';
import { cerrarControlInventario } from '@/lib/inventario/cerrar-control-inventario';
import { medianocheHoyArgentinaIso } from '@/lib/utils';

export const HORAS_ABIERTO_CIERRE_AUTOMATICO_DEFAULT = 72;

export interface CierreInventariosVencidosResult {
  candidatos: number;
  cerrados: number;
  omitidos: number;
  errores: Array<{ controlId: string; message: string }>;
  fechaCierre: string;
  horasAbiertas: number;
}

export async function listarControlesInventarioParaCierreAutomatico(
  horasAbiertas: number,
  ahoraMs = Date.now()
): Promise<Array<{ id: string; fecha_inicio: string; sucursal_id: number }>> {
  const cutoffIso = new Date(ahoraMs - horasAbiertas * 3600_000).toISOString();

  return query<{ id: string; fecha_inicio: string; sucursal_id: number }>(
    `select id, fecha_inicio, sucursal_id
       from controles_inventario
      where estado = 'en_progreso' and fecha_inicio <= $1::timestamptz
      order by fecha_inicio, id`,
    [cutoffIso]
  );
}

export async function ejecutarCierreInventariosVencidos(opts?: {
  horasAbiertas?: number;
  fechaCierreIso?: string;
  ahoraMs?: number;
}): Promise<CierreInventariosVencidosResult> {
  const horasAbiertas = opts?.horasAbiertas ?? HORAS_ABIERTO_CIERRE_AUTOMATICO_DEFAULT;
  const fechaCierre = opts?.fechaCierreIso ?? medianocheHoyArgentinaIso();
  const candidatos = await listarControlesInventarioParaCierreAutomatico(horasAbiertas, opts?.ahoraMs);

  const resultado: CierreInventariosVencidosResult = {
    candidatos: candidatos.length,
    cerrados: 0,
    omitidos: 0,
    errores: [],
    fechaCierre,
    horasAbiertas,
  };

  for (const row of candidatos) {
    const res = await cerrarControlInventario(row.id, {
      fechaCierreIso: fechaCierre,
      consolidarDiferencias: true,
    });

    if (res.ok) {
      resultado.cerrados += 1;
      console.log(
        `[inventario-cierre] Cerrado ${row.id} (sucursal ${row.sucursal_id}, abierto ${row.fecha_inicio})` +
          (res.lineasConDiferencia > 0 ? ` · ${res.lineasConDiferencia} líneas con diferencia` : '')
      );
      continue;
    }

    if (res.code === 'ya_cerrado') {
      resultado.omitidos += 1;
      continue;
    }

    resultado.errores.push({ controlId: row.id, message: res.message });
    console.error(`[inventario-cierre] Error en ${row.id}:`, res.message);
  }

  return resultado;
}
