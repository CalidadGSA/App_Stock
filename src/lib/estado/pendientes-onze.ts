/**
 * Pendientes de una sucursal en el ERP (Onze), para la vista «Estado»:
 *  - Envíos interfarmacia que le mandaron y todavía no confirmó como recibidos
 *    (`envios.SucDestino` = sucursal, `IDEstado` = 9 «ENVIADO A SUCURSAL»).
 *  - Vales (pendientes de entrega) que generó y siguen sin entregar
 *    (`factlineasptesentrega.SucOrigen` = sucursal, `Estado` = 'P').
 *
 * Los dos desde `DESDE_PENDIENTES`: hay vales abiertos desde 2017 que ya nadie va a resolver.
 */

import { getOnzePool } from '@/lib/legacy-db/mysql-stock';
import { conTimeout } from '@/lib/legacy-db/ventas-legacy-types';

export const DESDE_PENDIENTES = '2026-06-01';

/** `envios.IDEstado` = «ENVIADO A SUCURSAL» (pendiente de confirmar la recepción). */
export const ESTADO_ENVIO_ENVIADO = 9;

export type ProductoPendiente = { idproducto: string; cajas: number; unidades: number; costo: number | null };

export type EnvioPendiente = {
  id_envio: number;
  numero: number | null;
  fecha_envio: string;
  hora_envio: string | null;
  descripcion: string;
  suc_origen: number;
  productos: ProductoPendiente[];
  cajas: number;
  valor: number;
};

export type ValePendiente = {
  id_comprobante: number;
  comprobante: string;
  fecha: string;
  productos: ProductoPendiente[];
  cajas: number;
};

async function pool() {
  const p = await getOnzePool();
  if (!p) throw new Error('La base del ERP de sucursales (Onze) no está configurada');
  return p;
}

function n(v: unknown): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
}

/** DATE/DATETIME de MySQL → YYYY-MM-DD (el driver los trae como Date en UTC de medianoche AR). */
function ymd(v: unknown): string {
  if (v instanceof Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(v);
  }
  return String(v ?? '').slice(0, 10);
}

export async function enviosPendientesDeRecibir(sucursalId: number): Promise<EnvioPendiente[]> {
  const p = await pool();
  const [envios] = (await conTimeout(
    p.query(
      `SELECT IDEnvio, NumeroInterno, FechaEnvio, HoraEnvio, Descripcion, SucOrigen
         FROM envios
        WHERE SucDestino = ? AND IDEstado = ? AND FechaEnvio >= ?
        ORDER BY FechaEnvio ASC, HoraEnvio ASC`,
      [sucursalId, ESTADO_ENVIO_ENVIADO, DESDE_PENDIENTES]
    ) as Promise<[Array<Record<string, unknown>>, unknown]>,
    20_000,
    'Onze envíos pendientes'
  )) as [Array<Record<string, unknown>>, unknown];
  if (envios.length === 0) return [];

  const ids = envios.map((e) => n(e.IDEnvio));
  const [lineas] = (await conTimeout(
    p.query(
      `SELECT IDEnvio, IDProducto, Cantidad, Unidades, UltimoCosto
         FROM envioslineas WHERE IDEnvio IN (?) ORDER BY IDEnvio, Orden`,
      [ids]
    ) as Promise<[Array<Record<string, unknown>>, unknown]>,
    20_000,
    'Onze líneas de envíos'
  )) as [Array<Record<string, unknown>>, unknown];

  const porEnvio = new Map<number, ProductoPendiente[]>();
  for (const l of lineas) {
    const lista = porEnvio.get(n(l.IDEnvio)) ?? [];
    lista.push({
      idproducto: String(l.IDProducto),
      cajas: n(l.Cantidad),
      unidades: n(l.Unidades),
      costo: l.UltimoCosto == null ? null : n(l.UltimoCosto),
    });
    porEnvio.set(n(l.IDEnvio), lista);
  }

  return envios.map((e) => {
    const productos = porEnvio.get(n(e.IDEnvio)) ?? [];
    return {
      id_envio: n(e.IDEnvio),
      numero: e.NumeroInterno == null ? null : n(e.NumeroInterno),
      fecha_envio: ymd(e.FechaEnvio),
      hora_envio: e.HoraEnvio ? String(e.HoraEnvio).slice(0, 5) : null,
      descripcion: String(e.Descripcion ?? '').trim(),
      suc_origen: n(e.SucOrigen),
      productos,
      cajas: productos.reduce((a, x) => a + x.cajas, 0),
      valor: Math.round(productos.reduce((a, x) => a + x.cajas * (x.costo ?? 0), 0) * 100) / 100,
    };
  });
}

export async function valesPendientesDeEntrega(sucursalId: number): Promise<ValePendiente[]> {
  const p = await pool();
  const [rows] = (await conTimeout(
    p.query(
      `SELECT IDComprobante, Comprobante, FechaHoraFactura, IDProducto, Cantidad
         FROM factlineasptesentrega
        WHERE SucOrigen = ? AND Estado = 'P' AND FechaHoraFactura >= ?
        ORDER BY FechaHoraFactura ASC, IDComprobante, Orden`,
      [sucursalId, DESDE_PENDIENTES]
    ) as Promise<[Array<Record<string, unknown>>, unknown]>,
    20_000,
    'Onze vales pendientes'
  )) as [Array<Record<string, unknown>>, unknown];

  const porVale = new Map<number, ValePendiente>();
  for (const r of rows) {
    const id = n(r.IDComprobante);
    let vale = porVale.get(id);
    if (!vale) {
      vale = {
        id_comprobante: id,
        comprobante: String(r.Comprobante ?? '').trim(),
        fecha: ymd(r.FechaHoraFactura),
        productos: [],
        cajas: 0,
      };
      porVale.set(id, vale);
    }
    vale.productos.push({ idproducto: String(r.IDProducto), cajas: n(r.Cantidad), unidades: 0, costo: null });
    vale.cajas += n(r.Cantidad);
  }
  return [...porVale.values()];
}
