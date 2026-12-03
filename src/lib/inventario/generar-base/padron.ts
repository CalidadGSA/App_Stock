/**
 * Padrón de productos para armar las bases de inventario, leído de `padron_final`
 * (Postgres de abastecimiento). Reemplaza al Excel que usaban los scripts de n8n.
 */

import { getPadronPool } from '@/lib/padron-final-db';
import { macroDesdeProveedorMarrone } from '@/lib/vencimientos-drogueria-lab';
import { macroDesdeCategoriaStock, normalizarTexto, type CategoriaMacro } from '@/lib/inventario/categoria-stock';

export {
  esCategoriaStockConocida,
  macroDesdeCategoriaStock,
  normalizarTexto,
  type CategoriaMacro,
} from '@/lib/inventario/categoria-stock';

export interface PadronProducto {
  idproducto: number;
  precio: number | null;
  categoria: string;
  catMacro: string;
  nombreLab: string;
  nombreProducto: string;
  formadesc: string;
  /** Categoría con la que se inventaría, ya resuelta. */
  macro: CategoriaMacro;
}

/**
 * Droguería: categorías y formas que van a FARMA aunque el proveedor diga otra cosa. Es una
 * decisión del negocio: se cuentan con Farma aunque Marrone los provea por otra vía.
 */
const CATEGORIAS_FORZAR_FARMA_DROGUERIA = new Set([
  'primeros auxilios',
  'nutricion',
  'nutricion deportiva',
  'ortopedia',
]);

const FORMAS_FORZAR_FARMA_DROGUERIA = new Set([
  'leches enteras/descremadas',
  'leches maternizadas',
  'leches medicamentosas',
]);

/**
 * Categoría macro de la droguería. A diferencia de las sucursales, sigue clasificando por
 * `proveedormarrone` (no por `categoriastock`): es como se organiza el depósito.
 * Lo que no tiene proveedor cargado («Sin proveedor» o vacío) cae en «Sin padrón».
 */
export function resolverCategoriaMacroDrogueria(
  proveedormarrone: string,
  categoria: string,
  formadesc: string
): CategoriaMacro {
  if (
    CATEGORIAS_FORZAR_FARMA_DROGUERIA.has(normalizarTexto(categoria)) ||
    FORMAS_FORZAR_FARMA_DROGUERIA.has(normalizarTexto(formadesc))
  ) {
    return 'Farma';
  }

  switch (macroDesdeProveedorMarrone(proveedormarrone)) {
    case 'PSICOTROPICOS':
      return 'Psicotropicos';
    case 'BIENESTAR':
      return 'Bienestar';
    case 'FARMA':
      return 'Farma';
    default:
      return 'Sin padron';
  }
}

/** Un producto está activo si el ERP lo marca activo o si se lo activó a mano desde la app. */
const ACTIVO_SQL =
  "(UPPER(BTRIM(COALESCE(activo, ''))) = 'S' OR UPPER(BTRIM(COALESCE(activomanual, ''))) = 'S')";

/** Todas las columnas de padron_final son text: lo no numérico queda en NULL. */
const PRECIO_SQL =
  "CASE WHEN BTRIM(COALESCE(precio, '')) ~ '^-?[0-9]+([.,][0-9]+)?$' " +
  "THEN REPLACE(BTRIM(precio), ',', '.')::numeric END";

function aNumero(valor: unknown): number | null {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

export interface PadronActivos {
  porProducto: Map<number, PadronProducto>;
}

/** Productos activos, con su categoría macro ya resuelta. Para las bases de sucursales. */
export async function leerPadronActivos(): Promise<PadronActivos> {
  const { rows } = await getPadronPool().query(
    `SELECT
       idproducto::bigint                 AS idproducto,
       ${PRECIO_SQL}                      AS precio,
       COALESCE(BTRIM(categoria), '')     AS categoria,
       COALESCE(BTRIM(cat_macro), '')     AS cat_macro,
       COALESCE(BTRIM(nombrelab), '')     AS nombre_lab,
       COALESCE(BTRIM(producto), '')      AS producto,
       COALESCE(BTRIM(presentacion), '')  AS presentacion,
       COALESCE(BTRIM(formadesc), '')          AS formadesc,
       COALESCE(BTRIM(categoriastock), '')     AS categoriastock
     FROM padron_final
     WHERE BTRIM(COALESCE(idproducto, '')) ~ '^[0-9]+$'
       AND ${ACTIVO_SQL}`
  );

  const porProducto = new Map<number, PadronProducto>();

  for (const row of rows as Array<Record<string, unknown>>) {
    const categoria = String(row.categoria ?? '');
    const formadesc = String(row.formadesc ?? '');
    const catMacro = String(row.cat_macro ?? '');

    const producto = String(row.producto ?? '');
    const presentacion = String(row.presentacion ?? '');

    porProducto.set(Number(row.idproducto), {
      idproducto: Number(row.idproducto),
      precio: aNumero(row.precio),
      categoria,
      catMacro,
      nombreLab: String(row.nombre_lab ?? ''),
      nombreProducto: `${producto} ${presentacion}`.trim(),
      formadesc,
      macro: macroDesdeCategoriaStock(row.categoriastock),
    });
  }

  if (porProducto.size === 0) {
    throw new Error('padron_final no devolvió productos activos.');
  }

  return { porProducto };
}

/**
 * Categoría macro de todo el padrón, sin filtrar por activo, con el criterio de la droguería
 * (`proveedormarrone`). La droguería inventaría lo que tiene físicamente aunque el ERP marque
 * el producto inactivo.
 */
export async function leerCategoriaMacroPadronCompleto(): Promise<Map<number, CategoriaMacro>> {
  const { rows } = await getPadronPool().query(
    `SELECT
       idproducto::bigint                    AS idproducto,
       COALESCE(BTRIM(categoria), '')        AS categoria,
       COALESCE(BTRIM(formadesc), '')        AS formadesc,
       COALESCE(BTRIM(proveedormarrone), '') AS proveedormarrone
     FROM padron_final
     WHERE BTRIM(COALESCE(idproducto, '')) ~ '^[0-9]+$'`
  );

  const porProducto = new Map<number, CategoriaMacro>();
  for (const row of rows as Array<Record<string, unknown>>) {
    porProducto.set(
      Number(row.idproducto),
      resolverCategoriaMacroDrogueria(
        String(row.proveedormarrone ?? ''),
        String(row.categoria ?? ''),
        String(row.formadesc ?? '')
      )
    );
  }

  if (porProducto.size === 0) {
    throw new Error('padron_final no devolvió productos.');
  }

  return porProducto;
}
