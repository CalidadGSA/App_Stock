/**
 * `padron_final.categoriastock` → categoría macro (Farma / Bienestar / Psicotrópicos). Módulo sin
 * acceso a base de datos: lo usan el servidor y las pantallas (vencimientos, inventario).
 */

export type CategoriaMacro = 'Farma' | 'Bienestar' | 'Psicotropicos' | 'Sin padron';

/** Minúsculas, sin acentos y sin espacios en los extremos. */
export function normalizarTexto(valor: unknown): string {
  return String(valor ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * `padron_final.categoriastock` → categoría macro con la que se inventaría en las sucursales
 * (la droguería sigue con `proveedormarrone`, ver `resolverCategoriaMacroDrogueria`). Es la fuente de
 * verdad desde Q42026: la carga abastecimiento en el padrón y reemplaza a la clasificación
 * por `proveedormarrone` (que necesitaba forzar a mano nutrición, ortopedia, leches, etc.).
 * No hay excepciones en el código: si un producto va mal clasificado, se corrige su
 * `categoriastock` en el padrón.
 */
const MACRO_POR_CATEGORIA_STOCK: ReadonlyArray<[Exclude<CategoriaMacro, 'Sin padron'>, string[]]> = [
  [
    'Farma',
    [
      'NUTRICION DEPORTIVA',
      'NUTRICION',
      'ETICOS',
      'HOSPITALARIOS',
      'OTC',
      'HIPOGLUCEMIANTES',
      'CRONICO',
      'PRIMEROS AUXILIOS',
      'CUIDADO DEL ADULTO',
      'ORTOPEDIA',
      'ANTI PARKINSONIANO',
      'PILAS',
      'VACUNAS',
      'SERVICIOS',
    ],
  ],
  [
    'Bienestar',
    [
      'KIOSCO',
      'ACCESORIOS',
      'FRAGANCIAS',
      'CUIDADO PERSONAL',
      'DESODORANTES',
      'REGALERIA',
      'CUIDADO CAPILAR',
      'TESTER',
      'COLORACION',
      'CUIDADO DE LA PIEL',
      'DERMOCOSMETICA',
      'HOGAR',
      'CUIDADO DEL BEBE',
      'CUIDADO ORAL',
      'AFEITADA',
      'ELECTRO BELLEZA',
      'PROTECCION FEMENINA',
      'MAQUILLAJE',
      'OPTICA',
      'BEBIDAS',
      'ALIMENTOS',
      'ELECTRO SALUD',
      'PERFUMERIA SELECTIVA',
      'LIMPIEZA',
      'DEPILACION',
      'SOLARES DERMO',
    ],
  ],
  ['Psicotropicos', ['PSICOTROPICOS']],
];

const MACRO_POR_CATEGORIA_STOCK_NORMALIZADA = new Map<string, CategoriaMacro>(
  MACRO_POR_CATEGORIA_STOCK.flatMap(([macro, categorias]) =>
    categorias.map((c) => [normalizarTexto(c), macro] as const)
  )
);

/**
 * Categoría macro según `categoriastock`. Lo vacío, el "0" que traen los productos sin
 * clasificar o una categoría que todavía no está en la tabla de arriba cae en «Sin padrón».
 */
export function macroDesdeCategoriaStock(categoriastock: unknown): CategoriaMacro {
  return MACRO_POR_CATEGORIA_STOCK_NORMALIZADA.get(normalizarTexto(categoriastock)) ?? 'Sin padron';
}

/** Categorías que los inventarios abren como Farma pero en vencimientos se tratan como Bienestar. */
const BIENESTAR_SOLO_EN_VENCIMIENTOS = new Set(
  ['NUTRICION', 'NUTRICION DEPORTIVA'].map(normalizarTexto)
);

/**
 * Categoría macro para vencimientos: filtro «Cat. macro» de Por vencer y días de anticipación de
 * Para devolver. Igual que `macroDesdeCategoriaStock`, salvo nutrición y nutrición deportiva, que
 * acá son Bienestar. Los inventarios NO usan esta función.
 */
export function macroVencimientosDesdeCategoriaStock(categoriastock: unknown): CategoriaMacro {
  if (BIENESTAR_SOLO_EN_VENCIMIENTOS.has(normalizarTexto(categoriastock))) return 'Bienestar';
  return macroDesdeCategoriaStock(categoriastock);
}

/** ¿La categoría está en la tabla? Para avisar de valores nuevos que caen en «Sin padrón». */
export function esCategoriaStockConocida(categoriastock: unknown): boolean {
  return MACRO_POR_CATEGORIA_STOCK_NORMALIZADA.has(normalizarTexto(categoriastock));
}
