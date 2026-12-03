/**
 * Facturas cargadas en el ERP con diferencia entre lo facturado y lo recibido, emitidas en los
 * últimos 21 días. Misma regla que la pestaña «Cargado con diferencia» de `/facturas-sin-erp` en
 * Abastecimiento (los números tienen que coincidir el mismo día).
 *
 * «Factura» es un comprobante de compra (factura o remito). Cuenta si al menos un producto tiene
 * `Cantidad` (facturado) distinta de `CantidadRecibida`, salvo los packs (ver abajo).
 *
 *  - Sucursales: onze_center `stocklotes` + `comprascabecera`, unidas por IDComprobante + Sucursal
 *    (IDComprobante solo se repite entre sucursales). Todos los proveedores, incluidos los remitos
 *    de Marrone.
 *  - Droguería Marrone (13 en esta app, 901 en Abastecimiento): plexdr `compraslineas` +
 *    `comprascabecera`, solo por IDComprobante y solo compras cerradas (`Estado = 'C'`: en 'A' la
 *    recepción está en curso y todo figura recibido en 0).
 *
 * Packs: Cofarmen factura algunos productos por pack y la sucursal los carga por unidad (1 pack ×12
 * → 12). El pack no está en ningún lado: se deduce del historial por proveedor y producto, como el
 * múltiplo exacto (×6 o más) que más se repite en 365 días, con al menos 2 apariciones (empate: el
 * más chico). Si lo recibido es facturado × pack, la línea no es diferencia; si no cuadra, se
 * compara contra facturado × pack.
 *
 * Descartadas: a veces está bien cargar con diferencia. Esas facturas se guardan en
 * `facturas_carga_descartadas` (migración 045) y dejan de contar; se siguen listando aparte.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getOnzePool } from '@/lib/legacy-db/mysql-stock';
import { getQuantioPool, isQuantioDatabaseConfigured } from '@/lib/legacy-db/quantio-mysql';
import { conTimeout } from '@/lib/legacy-db/ventas-legacy-types';
import { getPadronPool } from '@/lib/padron-final-db';
import { SUCURSAL_ID_DROGUERIA } from '@/lib/sucursales/drogueria';

/** Abastecimiento usa 14 por defecto; acá se pidió una ventana más larga. */
export const DIAS_FACTURAS_CON_DIFERENCIA = 21;
const TIMEOUT_MS = 20_000;
/** El pack de un producto no cambia de un día para el otro: se recalcula cada 6 horas. */
const CACHE_PACKS_MS = 6 * 60 * 60 * 1000;
const PACK_MINIMO = 6;
const PACK_VECES_MINIMAS = 2;

export type TipoDiferenciaCarga = 'no_recibido' | 'faltante' | 'sobrante' | 'no_facturado' | 'por_pack';

export type LineaCargaConDiferencia = {
  idproducto: string;
  facturado: number;
  recibido: number;
  /** Pack confirmado por el historial (la diferencia se mide contra facturado × pack). */
  pack: number | null;
  tipo: TipoDiferenciaCarga;
};

export type FacturaCargadaConDiferencia = {
  /** Único dentro de la respuesta: sucursal de origen + IDComprobante. */
  clave: string;
  comprobante: string;
  /** YYYY-MM-DD */
  fecha_emision: string;
  proveedor: string;
  drogueria: string;
  /** Usuario del ERP que cargó la compra (`comprascabecera.IDUsuario`). */
  cargado_por: string | null;
  lineas: LineaCargaConDiferencia[];
  /** Dada por buena: no cuenta. */
  descartada: { motivo: string; por: string | null; at: string } | null;
};

export type ResumenFacturasConDiferencia = {
  facturas: number;
  lineas: number;
  /** Ids de esta app (la 901 de Abastecimiento aparece como 13). */
  por_sucursal: Array<{ sucursal_id: number; facturas: number }>;
  por_drogueria: Array<{ drogueria: string; facturas: number }>;
};

type Origen = 'onze' | 'plexdr';

type FilaLinea = {
  sid: number;
  idc: number;
  prov: number;
  pid: number;
  f: number | string;
  r: number | string;
  tipo: string | null;
  letra: string | null;
  pv: number | null;
  numero: number | null;
  emision: string;
  proveedor: string | null;
  usuario_id: number | null;
  usuario: string | null;
};

/** Línea ya evaluada, con la sucursal de esta app. */
type LineaEvaluada = LineaCargaConDiferencia & { origen: Origen; fila: FilaLinea; sucursalApp: number };

const SQL_ONZE = `
  SELECT sl.Sucursal AS sid, sl.IDComprobante AS idc, cc.IDProveedor AS prov, sl.IDProducto AS pid,
         sl.Cantidad AS f, sl.CantidadRecibida AS r,
         cc.Tipo AS tipo, cc.Letra AS letra, cc.PuntoVta AS pv, cc.Numero AS numero,
         DATE_FORMAT(cc.FechaEmision, '%Y-%m-%d') AS emision, p.Razon AS proveedor,
         cc.IDUsuario AS usuario_id, COALESCE(NULLIF(TRIM(o.NombreCompleto), ''), o.Operador) AS usuario
    FROM stocklotes sl
    JOIN comprascabecera cc ON cc.IDComprobante = sl.IDComprobante AND cc.Sucursal = sl.Sucursal
    LEFT JOIN proveedores p ON p.CodProve = cc.IDProveedor
    LEFT JOIN operadores o ON o.IDOperador = cc.IDUsuario
   WHERE cc.FechaEmision >= CURDATE() - INTERVAL ${DIAS_FACTURAS_CON_DIFERENCIA} DAY
     AND sl.Cantidad <> sl.CantidadRecibida`;

const SQL_PLEXDR = `
  SELECT 901 AS sid, cl.IDComprobante AS idc, cc.IDProveedor AS prov, cl.IDProducto AS pid,
         cl.Cantidad AS f, cl.CantidadRecibida AS r,
         cc.Tipo AS tipo, cc.Letra AS letra, cc.PuntoVta AS pv, cc.Numero AS numero,
         DATE_FORMAT(cc.FechaEmision, '%Y-%m-%d') AS emision, p.Nombre AS proveedor,
         cc.IDUsuario AS usuario_id, COALESCE(NULLIF(TRIM(u.NombreCompleto), ''), u.Nombre) AS usuario
    FROM compraslineas cl
    JOIN comprascabecera cc ON cc.IDComprobante = cl.IDComprobante
    LEFT JOIN proveedores p ON p.IDProveedor = cc.IDProveedor
    LEFT JOIN usuarios u ON u.IDUsuario = cc.IDUsuario
   WHERE cc.FechaEmision >= CURDATE() - INTERVAL ${DIAS_FACTURAS_CON_DIFERENCIA} DAY
     AND cl.Cantidad <> cl.CantidadRecibida
     AND COALESCE(cc.Estado, 'C') = 'C'`;

const SQL_PACKS: Record<Origen, string> = {
  onze: `
    SELECT cc.IDProveedor AS prov, sl.IDProducto AS pid,
           sl.CantidadRecibida DIV sl.Cantidad AS pack, COUNT(*) AS veces
      FROM comprascabecera cc
      JOIN stocklotes sl ON sl.IDComprobante = cc.IDComprobante AND sl.Sucursal = cc.Sucursal
     WHERE cc.FechaEmision >= CURDATE() - INTERVAL 365 DAY
       AND sl.IDProducto IN (?)
       AND sl.Cantidad > 0
       AND sl.CantidadRecibida >= sl.Cantidad * ${PACK_MINIMO}
       AND MOD(sl.CantidadRecibida, sl.Cantidad) = 0
     GROUP BY 1, 2, 3`,
  plexdr: `
    SELECT cc.IDProveedor AS prov, cl.IDProducto AS pid,
           cl.CantidadRecibida DIV cl.Cantidad AS pack, COUNT(*) AS veces
      FROM comprascabecera cc
      JOIN compraslineas cl ON cl.IDComprobante = cc.IDComprobante
     WHERE cc.FechaEmision >= CURDATE() - INTERVAL 365 DAY
       AND cl.IDProducto IN (?)
       AND cl.Cantidad > 0
       AND cl.CantidadRecibida >= cl.Cantidad * ${PACK_MINIMO}
       AND MOD(cl.CantidadRecibida, cl.Cantidad) = 0
     GROUP BY 1, 2, 3`,
};

// ── Caché de packs (por base) ────────────────────────────────────────────────

const cachePacks: Record<Origen, { consultado: Map<number, number>; pack: Map<string, number> }> = {
  onze: { consultado: new Map(), pack: new Map() },
  plexdr: { consultado: new Map(), pack: new Map() },
};

async function poolDe(origen: Origen): Promise<Pool> {
  if (origen === 'plexdr') return getQuantioPool() as unknown as Pool;
  const p = await getOnzePool();
  if (!p) throw new Error('MySQL Onze no configurado');
  return p as unknown as Pool;
}

/** Pack confirmado por (proveedor|producto), consultando solo los productos que no están en caché. */
async function packsConfirmados(origen: Origen, productos: number[]): Promise<Map<string, number>> {
  const c = cachePacks[origen];
  const ahora = Date.now();
  const pendientes = [...new Set(productos)].filter((p) => (c.consultado.get(p) ?? 0) < ahora - CACHE_PACKS_MS);
  if (pendientes.length > 0) {
    const pool = await poolDe(origen);
    const [rows] = (await conTimeout(
      pool.query(SQL_PACKS[origen], [pendientes]) as Promise<[RowDataPacket[], unknown]>,
      TIMEOUT_MS,
      `packs ${origen}`
    )) as [RowDataPacket[], unknown];
    const pendientesSet = new Set(pendientes);
    for (const k of [...c.pack.keys()]) {
      if (pendientesSet.has(Number(k.split('|')[1]))) c.pack.delete(k);
    }
    const mejor = new Map<string, { pack: number; veces: number }>();
    for (const r of rows) {
      const veces = Number(r.veces);
      const pack = Number(r.pack);
      if (veces < PACK_VECES_MINIMAS || !Number.isFinite(pack)) continue;
      const k = `${Number(r.prov)}|${Number(r.pid)}`;
      const b = mejor.get(k);
      if (!b || veces > b.veces || (veces === b.veces && pack < b.pack)) mejor.set(k, { pack, veces });
    }
    for (const [k, v] of mejor) c.pack.set(k, v.pack);
    for (const p of pendientes) c.consultado.set(p, ahora);
  }
  return c.pack;
}

// ── Droguerías ───────────────────────────────────────────────────────────────

let cacheMarrone: { at: number; razones: Set<string> } | null = null;

const normalizar = (s: unknown) => String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');

/** Razones sociales de los proveedores internos de Marrone (padrón de Abastecimiento). */
async function razonesMarrone(): Promise<Set<string>> {
  if (cacheMarrone && cacheMarrone.at > Date.now() - CACHE_PACKS_MS) return cacheMarrone.razones;
  const { rows } = await getPadronPool().query(
    `SELECT DISTINCT proveedormarrone FROM padron_final WHERE COALESCE(proveedormarrone, '') <> ''`
  );
  const razones = new Set(rows.map((r) => normalizar(r.proveedormarrone)));
  cacheMarrone = { at: Date.now(), razones };
  return razones;
}

function drogueriaOnze(prov: number, razon: string | null, marrone: Set<string>): string {
  if (prov === 4) return 'Del Sud';
  if (prov === 5) return 'Cofarmen';
  if (prov === 6) return 'Americana';
  return marrone.has(normalizar(razon)) ? 'Marrone' : 'Otro proveedor';
}

function drogueriaPlexdr(nombre: string | null): string {
  const n = normalizar(nombre);
  if (n.includes('MONROE') || n.includes('AMERICANA')) return 'Americana';
  if (n.includes('COOPERATIVA FARMAC')) return 'Cofarmen';
  if (n.includes('DEL SUD')) return 'Del Sud';
  return 'Otro proveedor';
}

// ── Evaluación ───────────────────────────────────────────────────────────────

/** null = no es diferencia (pack recibido completo). */
function clasificar(f: number, r: number, pack: number | null): TipoDiferenciaCarga | null {
  if (pack != null) {
    const esperado = f * pack;
    if (r === esperado) return null;
    if (r === 0 && f > 0) return 'no_recibido';
    return r < esperado ? 'faltante' : 'sobrante';
  }
  if (f > 0 && r === 0) return 'no_recibido';
  if (f === 0 && r > 0) return 'no_facturado';
  if (f > 0 && r >= f * PACK_MINIMO && r % f === 0) return 'por_pack';
  return r < f ? 'faltante' : 'sobrante';
}

async function leerLineas(origen: Origen, filtroSucursal: number | null): Promise<LineaEvaluada[]> {
  const pool = await poolDe(origen);
  const sql = origen === 'onze' && filtroSucursal != null ? `${SQL_ONZE} AND sl.Sucursal = ?` : origen === 'onze' ? SQL_ONZE : SQL_PLEXDR;
  const [rows] = (await conTimeout(
    pool.query(sql, filtroSucursal != null && origen === 'onze' ? [filtroSucursal] : []) as Promise<
      [RowDataPacket[], unknown]
    >,
    TIMEOUT_MS,
    `compras ${origen}`
  )) as [RowDataPacket[], unknown];
  const filas = rows as unknown as FilaLinea[];
  if (filas.length === 0) return [];

  const packs = await packsConfirmados(origen, filas.map((x) => Number(x.pid)));
  const out: LineaEvaluada[] = [];
  for (const x of filas) {
    const f = Number(x.f);
    const r = Number(x.r);
    const pack = packs.get(`${Number(x.prov)}|${Number(x.pid)}`) ?? null;
    const tipo = clasificar(f, r, pack);
    if (!tipo) continue;
    out.push({
      idproducto: String(x.pid),
      facturado: f,
      recibido: r,
      pack,
      tipo,
      origen,
      fila: x,
      sucursalApp: origen === 'plexdr' ? SUCURSAL_ID_DROGUERIA : Number(x.sid),
    });
  }
  return out;
}

function comprobante(x: FilaLinea): string {
  const pv = String(x.pv ?? 0).padStart(4, '0');
  const nro = String(x.numero ?? 0).padStart(8, '0');
  return `${String(x.tipo ?? '').trim()} ${String(x.letra ?? '').trim()} ${pv}-${nro}`.replace(/\s+/g, ' ');
}

async function agrupar(lineas: LineaEvaluada[]): Promise<Map<string, FacturaCargadaConDiferencia & { sucursal: number }>> {
  const marrone = lineas.some((l) => l.origen === 'onze') ? await razonesMarrone() : new Set<string>();
  const facturas = new Map<string, FacturaCargadaConDiferencia & { sucursal: number }>();
  for (const l of lineas) {
    const clave = `${l.origen}-${l.fila.sid}-${l.fila.idc}`;
    let fc = facturas.get(clave);
    if (!fc) {
      fc = {
        clave,
        sucursal: l.sucursalApp,
        comprobante: comprobante(l.fila),
        fecha_emision: String(l.fila.emision),
        proveedor: String(l.fila.proveedor ?? '').trim() || `Proveedor ${l.fila.prov}`,
        drogueria:
          l.origen === 'onze'
            ? drogueriaOnze(Number(l.fila.prov), l.fila.proveedor, marrone)
            : drogueriaPlexdr(l.fila.proveedor),
        cargado_por:
          String(l.fila.usuario ?? '').trim() || (l.fila.usuario_id != null ? `Usuario ${l.fila.usuario_id}` : null),
        lineas: [],
        descartada: null,
      };
      facturas.set(clave, fc);
    }
    fc.lineas.push({ idproducto: l.idproducto, facturado: l.facturado, recibido: l.recibido, pack: l.pack, tipo: l.tipo });
  }
  return facturas;
}

// ── Descartadas ──────────────────────────────────────────────────────────────

export const CLAVE_FACTURA_CARGA = /^(onze|plexdr)-[0-9]+-[0-9]+$/;

type Descarte = { clave: string; motivo: string; descartada_por: number | null; descartada_at: string };

/** Descartes de las claves dadas, con el nombre de quien descartó. */
async function leerDescartes(
  admin: SupabaseClient,
  claves: string[]
): Promise<Map<string, NonNullable<FacturaCargadaConDiferencia['descartada']>>> {
  const out = new Map<string, NonNullable<FacturaCargadaConDiferencia['descartada']>>();
  if (claves.length === 0) return out;
  const filas: Descarte[] = [];
  for (let i = 0; i < claves.length; i += 200) {
    const { data, error } = await admin
      .from('facturas_carga_descartadas')
      .select('clave, motivo, descartada_por, descartada_at')
      .in('clave', claves.slice(i, i + 200));
    if (error) {
      // Sin la migración 045 la lista sigue funcionando, sin descartes.
      if (/facturas_carga_descartadas/i.test(error.message)) return out;
      throw new Error(`Descartadas: ${error.message}`);
    }
    filas.push(...((data ?? []) as Descarte[]));
  }
  const ids = [...new Set(filas.map((f) => f.descartada_por).filter((x): x is number => x != null))];
  const nombres = new Map<number, string>();
  if (ids.length > 0) {
    const { data } = await admin.from('operadores').select('idoperador, nombrecompleto').in('idoperador', ids);
    for (const o of (data ?? []) as Array<{ idoperador: number; nombrecompleto: string | null }>) {
      nombres.set(Number(o.idoperador), String(o.nombrecompleto ?? '').trim());
    }
  }
  for (const f of filas) {
    out.set(f.clave, {
      motivo: f.motivo,
      por: f.descartada_por != null ? nombres.get(f.descartada_por) || `Operador ${f.descartada_por}` : null,
      at: f.descartada_at,
    });
  }
  return out;
}

/**
 * Detalle de una sucursal (id de esta app; la 13 lee plexdr), de la más nueva a la más vieja.
 * Incluye las descartadas (con `descartada`), que no cuentan.
 */
export async function facturasCargadasConDiferencia(
  admin: SupabaseClient,
  sucursalId: number
): Promise<FacturaCargadaConDiferencia[]> {
  const esDrogueria = sucursalId === SUCURSAL_ID_DROGUERIA;
  if (esDrogueria && !isQuantioDatabaseConfigured()) throw new Error('plexdr (QUANTIO_DB_*) no configurado');
  const lineas = esDrogueria ? await leerLineas('plexdr', null) : await leerLineas('onze', sucursalId);
  const facturas = [...(await agrupar(lineas)).values()].map(({ sucursal: _s, ...f }) => f);
  const descartes = await leerDescartes(admin, facturas.map((f) => f.clave));
  return facturas
    .map((f) => ({ ...f, descartada: descartes.get(f.clave) ?? null }))
    .sort((a, b) => b.fecha_emision.localeCompare(a.fecha_emision) || a.comprobante.localeCompare(b.comprobante));
}

/** Todas las sucursales (admin), sin las descartadas. */
export async function resumenFacturasCargadasConDiferencia(
  admin: SupabaseClient
): Promise<ResumenFacturasConDiferencia> {
  const [onze, plexdr] = await Promise.all([
    leerLineas('onze', null),
    isQuantioDatabaseConfigured() ? leerLineas('plexdr', null) : Promise.resolve([] as LineaEvaluada[]),
  ]);
  const todas = [...(await agrupar([...onze, ...plexdr])).values()];
  const descartes = await leerDescartes(admin, todas.map((f) => f.clave));
  const facturas = todas.filter((f) => !descartes.has(f.clave));
  const lineas = facturas.flatMap((f) => f.lineas);
  const porSucursal = new Map<number, number>();
  const porDrogueria = new Map<string, number>();
  for (const f of facturas) {
    porSucursal.set(f.sucursal, (porSucursal.get(f.sucursal) ?? 0) + 1);
    porDrogueria.set(f.drogueria, (porDrogueria.get(f.drogueria) ?? 0) + 1);
  }
  return {
    facturas: facturas.length,
    lineas: lineas.length,
    por_sucursal: [...porSucursal]
      .map(([sucursal_id, n]) => ({ sucursal_id, facturas: n }))
      .sort((a, b) => a.sucursal_id - b.sucursal_id),
    por_drogueria: [...porDrogueria]
      .map(([drogueria, n]) => ({ drogueria, facturas: n }))
      .sort((a, b) => b.facturas - a.facturas),
  };
}
