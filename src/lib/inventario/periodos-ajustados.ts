import { query } from '@/lib/db/app-db';
import { ymdDesdeIsoArgentina } from '@/lib/utils';

/**
 * Los ajustes se exportan por período (sucursal + rango de fechas de cierre + origen). Una línea sin
 * diferencia nunca se ajusta, pero una vez exportado el ajuste de su período ya no se puede corregir:
 * si pasara a tener diferencia quedaría fuera del ajuste que ya se cargó en Plex.
 */
export type OrigenAjuste = 'Sucursal' | 'Auditoria';

export type PeriodoAjustado = {
  sucursal_id: number;
  desde: string;
  hasta: string;
  /** null = el ajuste incluyó los dos orígenes (TODOS, o ajustes viejos sin sufijo en el nombre). */
  origen: OrigenAjuste | null;
};

/** El origen solo queda en el nombre del archivo (`… SUCURSAL.csv`, `… AUDITORIA.csv`, `… TODOS.csv`). */
export function origenDeArchivoAjuste(nombre: string | null | undefined): OrigenAjuste | null {
  const sufijo = String(nombre ?? '').match(/(\w+)\.csv$/i)?.[1]?.toUpperCase();
  if (sufijo === 'SUCURSAL') return 'Sucursal';
  if (sufijo === 'AUDITORIA') return 'Auditoria';
  return null;
}

/** Ajustes cuyo período se superpone con [desde, hasta] (YYYY-MM-DD). */
export async function cargarPeriodosAjustados(opts: {
  sucursalId?: number;
  desde: string;
  hasta: string;
}): Promise<PeriodoAjustado[]> {
  const params: unknown[] = [opts.hasta, opts.desde];
  let filtroSucursal = '';
  if (opts.sucursalId != null) {
    params.push(opts.sucursalId);
    filtroSucursal = ' and sucursal_id = $3';
  }
  const rows = await query<{
    sucursal_id: number;
    fecha_desde: string | null;
    fecha_hasta: string | null;
    archivo_nombre: string | null;
  }>(
    `select sucursal_id, fecha_desde, fecha_hasta, archivo_nombre
       from ajustes
      where fecha_desde <= $1::date and fecha_hasta >= $2::date${filtroSucursal}
      order by id`,
    params
  );
  return rows.map((a) => ({
    sucursal_id: Number(a.sucursal_id),
    desde: String(a.fecha_desde),
    hasta: String(a.fecha_hasta),
    origen: origenDeArchivoAjuste(a.archivo_nombre),
  }));
}

/** El export de ajustes filtra por la fecha de cierre del control, así que se usa la misma. */
export function periodoYaAjustado(
  periodos: PeriodoAjustado[],
  linea: { sucursalId: number; fechaFinControl: string | null | undefined; origenControl: string | null | undefined }
): boolean {
  const ymd = linea.fechaFinControl ? ymdDesdeIsoArgentina(linea.fechaFinControl) : null;
  if (!ymd) return false;
  const origen: OrigenAjuste = linea.origenControl === 'Auditoria' ? 'Auditoria' : 'Sucursal';
  return periodos.some(
    (p) =>
      p.sucursal_id === linea.sucursalId &&
      p.desde <= ymd &&
      ymd <= p.hasta &&
      (p.origen == null || p.origen === origen)
  );
}
