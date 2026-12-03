/**
 * Facturas de droguería emitidas hace más de 2 días que todavía no se cargaron en el ERP, por
 * sucursal. Misma regla que «Facturas sin cargar en ERP» (`/facturas-sin-erp`) de Abastecimiento:
 * se lee `facturas_drogueria` (base de Abastecimiento), que llena su sync de las 3:00 AM.
 *
 * Se excluyen notas de crédito/débito, remitos de droguerías externas (solo Marrone se carga por
 * remito), COFA GLUCEMIA y lo anulado o descartado. Cuenta desde los 2 días de emitida, igual que
 * «ocultar recientes» de Abastecimiento (así los números coinciden con esa vista).
 */

import { getPadronPool } from '@/lib/padron-final-db';
import { SUCURSAL_ID_DROGUERIA } from '@/lib/sucursales/drogueria';

/**
 * Droguería Marrone es la 901 en Abastecimiento y la 13 en esta app. Ahí van los transfers de
 * laboratorio: los carga la droguería, no la sucursal a la que se le facturó.
 */
const SUCURSAL_DROGUERIA_ABASTECIMIENTO = 901;
/** Administración y Pruebas: no son sucursales operativas. */
const SUCURSALES_NO_OPERATIVAS = [15, 999];
export const DIAS_MINIMOS_SIN_CARGAR = 2;

/** Id de esta app → id en `facturas_drogueria`. */
function sucursalEnAbastecimiento(sucursalId: number): number {
  return sucursalId === SUCURSAL_ID_DROGUERIA ? SUCURSAL_DROGUERIA_ABASTECIMIENTO : sucursalId;
}

/** Id en `facturas_drogueria` → id de esta app. */
function sucursalEnApp(sucursalId: number): number {
  return sucursalId === SUCURSAL_DROGUERIA_ABASTECIMIENTO ? SUCURSAL_ID_DROGUERIA : sucursalId;
}

const NOMBRE_DROGUERIA: Record<string, string> = {
  marrone: 'Marrone',
  delsud: 'Del Sud',
  monroe: 'Americana',
  cooperativa: 'Cofarmen',
};

export type FacturaSinCargar = {
  id: number;
  drogueria: string;
  comprobante: string;
  /** YYYY-MM-DD */
  fecha_emision: string;
  dias: number;
  total: number | null;
  /** Transfer de laboratorio (droguería): sucursal a la que se le facturó. */
  transfer_de: string | null;
};

export type ResumenFacturasSinCargar = {
  sucursal_id: number;
  sucursal_nombre: string;
  cantidad: number;
  /** YYYY-MM-DD */
  mas_vieja: string;
};

const HOY_AR = `(NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`;
const FECHA = `COALESCE(f.fecha_emision, f.primera_deteccion::date)`;

const SQL_PENDIENTE = `
      f.en_erp = FALSE
  AND f.anulada_at IS NULL
  AND f.descartada_at IS NULL
  AND f.drogueria IN ('marrone', 'delsud', 'monroe', 'cooperativa')
  AND f.tipo NOT IN ('NC', 'ND')
  AND COALESCE(f.motivo_canal, '') !~* '^(NC|N/C)\\M'
  AND NOT (f.drogueria <> 'marrone' AND f.tipo = 'RM')
  AND COALESCE(f.motivo_canal, '') !~* 'cofa\\s*glucemia'
  AND ${FECHA} <= ${HOY_AR} - ${DIAS_MINIMOS_SIN_CARGAR}`;

function comprobante(r: Record<string, unknown>): string {
  const pv = String(r.punto_vta ?? 0).padStart(4, '0');
  const nro = String(r.numero ?? 0).padStart(8, '0');
  return `${String(r.tipo ?? '').trim()} ${String(r.letra ?? '').trim()} ${pv}-${nro}`.replace(/\s+/g, ' ');
}

/** Detalle de una sucursal (id de esta app), de la más vieja a la más nueva. */
export async function facturasSinCargar(sucursalId: number): Promise<FacturaSinCargar[]> {
  const { rows } = await getPadronPool().query(
    `SELECT f.id, f.drogueria, f.tipo, f.letra, f.punto_vta, f.numero, f.total,
            to_char(${FECHA}, 'YYYY-MM-DD') AS fecha,
            (${HOY_AR} - ${FECHA})::int AS dias,
            f.sucursal_origen_id,
            COALESCE(so.nombre, 'Sucursal ' || f.sucursal_origen_id) AS origen_nombre
       FROM facturas_drogueria f
       LEFT JOIN public.sucursales so ON so.sucursal_id = f.sucursal_origen_id
      WHERE f.sucursal_id = $1 AND ${SQL_PENDIENTE}
      ORDER BY ${FECHA}, f.drogueria, f.numero`,
    [sucursalEnAbastecimiento(sucursalId)]
  );
  return rows.map((r) => ({
    id: Number(r.id),
    drogueria: NOMBRE_DROGUERIA[String(r.drogueria)] ?? String(r.drogueria),
    comprobante: comprobante(r),
    fecha_emision: String(r.fecha),
    dias: Number(r.dias),
    total: r.total == null ? null : Number(r.total),
    transfer_de: r.sucursal_origen_id != null ? String(r.origen_nombre) : null,
  }));
}

/** Resumen de todas las sucursales operativas, con los ids de esta app (la 901 aparece como 13). */
export async function resumenFacturasSinCargar(): Promise<ResumenFacturasSinCargar[]> {
  const { rows } = await getPadronPool().query(
    `SELECT f.sucursal_id, COALESCE(s.nombre, 'Sucursal ' || f.sucursal_id) AS nombre,
            COUNT(*)::int AS cantidad, to_char(MIN(${FECHA}), 'YYYY-MM-DD') AS mas_vieja
       FROM facturas_drogueria f
       LEFT JOIN public.sucursales s ON s.sucursal_id = f.sucursal_id
      WHERE ${SQL_PENDIENTE}
        AND f.sucursal_id <> ALL($1::int[])
      GROUP BY f.sucursal_id, s.nombre`,
    [SUCURSALES_NO_OPERATIVAS]
  );
  return rows
    .map((r) => ({
      sucursal_id: sucursalEnApp(Number(r.sucursal_id)),
      sucursal_nombre: String(r.nombre),
      cantidad: Number(r.cantidad),
      mas_vieja: String(r.mas_vieja),
    }))
    .sort((a, b) => a.sucursal_id - b.sucursal_id);
}
