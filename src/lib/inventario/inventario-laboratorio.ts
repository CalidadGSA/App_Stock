/**
 * Inventario por laboratorio: productos activos de Farma de un laboratorio, desde `padron_final`.
 *
 * - Activo: igual que el resto de la app (`activo = 'S'` o activado a mano con `activomanual`).
 * - Farma: según `categoriastock` (el mismo cuadro que la base de inventario).
 * - Laboratorio: `nombrelab` del padrón.
 */

import { getPadronPool } from '@/lib/padron-final-db';
import { macroDesdeCategoriaStock } from '@/lib/inventario/generar-base/padron';

export type ProductoLaboratorio = {
  idproducto: string;
  codebar: string | null;
  producto: string;
  presentacion: string | null;
  laboratorio: string;
};

/** Los laboratorios casi no cambian: la lista se relee cada 10 minutos. */
const TTL_MS = 10 * 60 * 1000;
let cache: { productos: ProductoLaboratorio[]; expira: number } | null = null;

const ACTIVO_SQL =
  "(UPPER(BTRIM(COALESCE(activo, ''))) = 'S' OR UPPER(BTRIM(COALESCE(activomanual, ''))) = 'S')";

function cmpTexto(a: string, b: string): number {
  return a.localeCompare(b, 'es', { sensitivity: 'base' });
}

/** Todos los productos activos de Farma del padrón (con laboratorio cargado). */
async function productosActivosFarma(): Promise<ProductoLaboratorio[]> {
  if (cache && cache.expira > Date.now()) return cache.productos;
  const { rows } = await getPadronPool().query<{
    idproducto: string;
    codebar: string | null;
    producto: string | null;
    presentacion: string | null;
    laboratorio: string | null;
    categoriastock: string | null;
  }>(
    `SELECT BTRIM(idproducto)      AS idproducto,
            NULLIF(BTRIM(codebar), '') AS codebar,
            BTRIM(producto)        AS producto,
            NULLIF(BTRIM(presentacion), '') AS presentacion,
            BTRIM(nombrelab)       AS laboratorio,
            BTRIM(categoriastock)  AS categoriastock
     FROM padron_final
     WHERE BTRIM(COALESCE(idproducto, '')) ~ '^[0-9]+$'
       AND BTRIM(COALESCE(nombrelab, '')) <> ''
       AND ${ACTIVO_SQL}`
  );
  const productos = rows
    .filter((r) => macroDesdeCategoriaStock(r.categoriastock) === 'Farma')
    .map((r) => ({
      idproducto: r.idproducto,
      codebar: r.codebar,
      producto: String(r.producto ?? '').trim() || `Producto ${r.idproducto}`,
      presentacion: r.presentacion,
      laboratorio: String(r.laboratorio ?? '').trim(),
    }));
  cache = { productos, expira: Date.now() + TTL_MS };
  return productos;
}

/** Laboratorios con al menos un producto activo de Farma, con la cantidad de productos. */
export async function listarLaboratoriosFarma(): Promise<Array<{ laboratorio: string; productos: number }>> {
  const conteo = new Map<string, number>();
  for (const p of await productosActivosFarma()) {
    conteo.set(p.laboratorio, (conteo.get(p.laboratorio) ?? 0) + 1);
  }
  return [...conteo]
    .map(([laboratorio, productos]) => ({ laboratorio, productos }))
    .sort((a, b) => cmpTexto(a.laboratorio, b.laboratorio));
}

/** Productos activos de Farma del laboratorio, en orden alfabético (nombre y presentación). */
export async function productosFarmaDeLaboratorio(laboratorio: string): Promise<ProductoLaboratorio[]> {
  const buscado = laboratorio.trim().toLowerCase();
  return (await productosActivosFarma())
    .filter((p) => p.laboratorio.toLowerCase() === buscado)
    .sort(
      (a, b) =>
        cmpTexto(a.producto, b.producto) ||
        cmpTexto(a.presentacion ?? '', b.presentacion ?? '') ||
        Number(a.idproducto) - Number(b.idproducto)
    );
}
