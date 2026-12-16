import ExcelJS from 'exceljs';
import {
  getPadronMeta,
  normalizeCellValue,
  quoteIdent,
  type PadronColumnMeta,
  type PadronMeta,
} from '@/lib/padron-final-crud';
import { getPadronPool } from '@/lib/padron-final-db';
import { COLUMNAS_PADRON_CON_CATALOGO } from '@/lib/padron/valores-catalogo';
import { esColumnaCompra, normalizarColumnaCompra } from '@/lib/padron/compra-droguerias';
import { leerDrogueriasCompra } from '@/lib/padron/droguerias-compra-db';
import { fechaHoyArgentinaYmd, formatDateForFilename } from '@/lib/utils';

/**
 * Plantilla de modificación del padrón: un Excel con `idproducto` y columnas editables que
 * el operador completa y vuelve a subir. La importación cruza por la clave primaria y solo
 * escribe las columnas editables (las sincronizadas desde plexdr / onze_center se ignoran).
 *
 * Dos variantes de exportación, mismo formato de importación:
 *  - vacía: solo cabeceras (idproducto + las columnas editables elegidas);
 *  - con datos: lo que muestra la tabla, con las columnas no editables en salmón.
 */

export const HOJA_PLANTILLA = 'Plantilla';
export const MAX_FILAS_IMPORTACION = 200_000;
export const MAX_BYTES_IMPORTACION = 40 * 1024 * 1024;

/** Colores ARGB de la plantilla. */
export const COLOR_NO_EDITABLE = 'FFFAD4C0'; // salmón claro (celdas)
export const COLOR_NO_EDITABLE_HEADER = 'FFF4A582'; // salmón (cabecera)
export const COLOR_EDITABLE_HEADER = 'FF1F4E78';
export const COLOR_PK_HEADER = 'FF595959';

/** Tipos de Postgres que se pueden castear desde texto en el UPDATE. */
function tipoSoportado(col: PadronColumnMeta): boolean {
  const t = col.dataType.toLowerCase();
  return t !== 'user-defined' && t !== 'array';
}

export function columnaEditable(meta: PadronMeta, col: PadronColumnMeta): boolean {
  return col.name !== meta.primaryKey && !col.syncedFrom && tipoSoportado(col);
}

export function plantillaFileName(conDatos: boolean): string {
  const base = conDatos ? 'padron-plantilla-con-datos' : 'padron-plantilla-modificacion';
  return `${base}_${formatDateForFilename(fechaHoyArgentinaYmd())}.xlsx`;
}

const INSTRUCCIONES = [
  'Completá los valores nuevos y volvé a subir este archivo con «Importar modificaciones» en Padrón productos.',
  'La columna de la clave (idproducto) es obligatoria: identifica cada producto. No la modifiques.',
  'Solo se actualizan las columnas editables (cabecera azul). Las columnas en salmón se sincronizan desde Plex / Onze y se ignoran al importar.',
  'Solo se guardan los valores que cambiaron respecto del padrón. Antes de aplicar, la app muestra un resumen para confirmar.',
  'Las celdas vacías no modifican nada, salvo que al importar se tilde «Las celdas vacías borran el valor».',
  'Se pueden borrar filas o columnas editables que no se quieran tocar.',
  'centralizado: S (se compra por la app de Abastecimiento) o N (no se compra por la app). Vacío equivale a S.',
  'compra_exclusiva: TODAS, o uno o más códigos de droguería separados por coma (ej.: DELSUD,COFARMEN). Vacío equivale a TODAS. Los códigos válidos son los de Parámetros droguerías en Abastecimiento; un código inexistente se informa como error en la vista previa.',
];

function agregarInstrucciones(wb: ExcelJS.Workbook) {
  const ws = wb.addWorksheet('Instrucciones');
  ws.columns = [{ header: 'Cómo usar esta plantilla', key: 't', width: 120 }];
  ws.getRow(1).font = { bold: true };
  for (const t of INSTRUCCIONES) ws.addRow([t]);
}

/** Plantilla vacía: cabeceras con la clave primaria y las columnas editables elegidas. */
export async function generarPlantillaVacia(columnasPedidas: string[]): Promise<Buffer> {
  const meta = await getPadronMeta();
  const porNombre = new Map(meta.columns.map((c) => [c.name.toLowerCase(), c]));
  const elegidas: string[] = [];
  const rechazadas: string[] = [];
  for (const nombre of columnasPedidas) {
    const col = porNombre.get(nombre.trim().toLowerCase());
    if (!col || col.name === meta.primaryKey) continue;
    if (!columnaEditable(meta, col)) rechazadas.push(col.name);
    else if (!elegidas.includes(col.name)) elegidas.push(col.name);
  }
  if (rechazadas.length > 0) {
    throw new Error(`Estas columnas no son editables: ${rechazadas.join(', ')}`);
  }
  if (elegidas.length === 0) throw new Error('Elegí al menos una columna editable');

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(HOJA_PLANTILLA, { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [
    // Texto: Excel no le borra los ceros a la izquierda ni lo pasa a notación científica.
    { header: meta.primaryKey, key: meta.primaryKey, width: 16, style: { numFmt: '@' } },
    ...elegidas.map((c) => ({ header: c, key: c, width: Math.max(14, c.length + 4) })),
  ];
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.eachCell((cell, i) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: i === 1 ? COLOR_PK_HEADER : COLOR_EDITABLE_HEADER },
    };
  });
  agregarInstrucciones(wb);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

// ---------------------------------------------------------------------------
// Importación
// ---------------------------------------------------------------------------

export type CambioImportacion = {
  pk: string;
  /** Para identificar el producto en la vista previa. */
  producto: string | null;
  presentacion: string | null;
  columna: string;
  antes: string | null;
  despues: string | null;
};

export type ErrorImportacion = { fila: number; pk: string; columna: string; valor: string; motivo: string };

/**
 * Valor corregido a mano en la vista previa para una celda del archivo (id + columna).
 * `valor: null` = omitir esa celda (no se guarda).
 */
export type CorreccionImportacion = { pk: string; columna: string; valor: string | null };

/** Máximo de correcciones por envío (las que se muestran en la vista previa son menos). */
export const MAX_CORRECCIONES = 5_000;

export type ResultadoImportacion = {
  aplicado: boolean;
  hoja: string;
  filas: number;
  filasSinId: number;
  idsDuplicados: number;
  productosEnArchivo: number;
  noEncontrados: number;
  muestraNoEncontrados: string[];
  columnasAplicables: string[];
  columnasIgnoradasSync: string[];
  columnasDesconocidas: string[];
  productosConCambios: number;
  totalCambios: number;
  cambiosPorColumna: Record<string, number>;
  muestraCambios: CambioImportacion[];
  errores: ErrorImportacion[];
  totalErrores: number;
  /** Valores de categoria / sub_categoria que no existen todavía en el padrón. */
  valoresNuevos: Array<{ columna: string; valor: string; productos: number }>;
  actualizados: number;
};

const MAX_MUESTRA = 300;

/** Texto de una celda de Excel (o null si está vacía). */
function textoCelda(v: ExcelJS.CellValue): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso;
  }
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return textoCelda((v as { result?: ExcelJS.CellValue }).result ?? null);
    if ('formula' in v || 'sharedFormula' in v) return null;
    if ('text' in v) return String((v as { text: unknown }).text ?? '');
    if ('error' in v) return null;
  }
  return String(v);
}

function esTipoNumerico(t: string): boolean {
  return t.includes('int') || t === 'numeric' || t === 'double precision' || t === 'real' || t === 'decimal';
}

function esTipoFecha(t: string): boolean {
  return t === 'date' || t.startsWith('timestamp');
}

const RE_NUM = /^-?\d+(\.\d+)?$/;

/** Valor de la base como texto comparable. */
function textoValor(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v).trim();
  return s === '' ? null : s;
}

function mismoValor(actual: string | null, nuevo: string | null, col: PadronColumnMeta): boolean {
  if (actual === nuevo) return true;
  if (actual === null || nuevo === null) return false;
  const t = col.dataType.toLowerCase();
  // En padron_final casi todo es texto: "12.50" en la base y 12,5 en Excel son lo mismo.
  if (RE_NUM.test(actual) && RE_NUM.test(nuevo)) return Number(actual) === Number(nuevo);
  if (t === 'boolean') return actual.toLowerCase() === nuevo.toLowerCase();
  if (esTipoFecha(t)) {
    const a = Date.parse(actual);
    const b = Date.parse(nuevo);
    return Number.isFinite(a) && a === b;
  }
  return false;
}

/** El número como lo hubiera escrito una persona (sin 0.30000000000000004). */
function limpiarNumeroExcel(s: string): string {
  if (!/^-?\d+\.\d{10,}$/.test(s)) return s;
  return String(Number(Number(s).toPrecision(12)));
}

type FilaArchivo = { fila: number; pk: string; valores: Map<string, string | null> };

async function leerArchivo(buffer: ArrayBuffer, meta: PadronMeta) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw new Error('No se pudo leer el archivo. Subí un Excel (.xlsx) exportado desde el padrón.');
  }
  const ws =
    wb.getWorksheet(HOJA_PLANTILLA) ??
    wb.getWorksheet('Padron') ??
    wb.worksheets.find((w) => w.name !== 'Instrucciones' && w.name !== 'Info');
  if (!ws) throw new Error('El archivo no tiene hojas con datos');
  if (ws.rowCount - 1 > MAX_FILAS_IMPORTACION) {
    throw new Error(
      `El archivo tiene ${ws.rowCount - 1} filas; el máximo por importación es ${MAX_FILAS_IMPORTACION}.`
    );
  }

  const porNombre = new Map(meta.columns.map((c) => [c.name.toLowerCase(), c]));
  let colPk = 0;
  const aplicables = new Map<number, PadronColumnMeta>();
  const ignoradasSync: string[] = [];
  const desconocidas: string[] = [];
  ws.getRow(1).eachCell((cell, n) => {
    const titulo = String(textoCelda(cell.value) ?? '').trim();
    if (!titulo) return;
    const col = porNombre.get(titulo.toLowerCase());
    if (!col) desconocidas.push(titulo);
    else if (col.name === meta.primaryKey) colPk = n;
    else if (columnaEditable(meta, col)) aplicables.set(n, col);
    else ignoradasSync.push(col.name);
  });
  if (!colPk) {
    throw new Error(
      `Falta la columna «${meta.primaryKey}» en la primera fila: es la que identifica cada producto.`
    );
  }

  const filas: FilaArchivo[] = [];
  let filasSinId = 0;
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const valores = new Map<string, string | null>();
    let algo = false;
    for (const [i, col] of aplicables) {
      const t = textoCelda(row.getCell(i).value);
      const limpio = t == null ? null : t.trim() === '' ? null : limpiarNumeroExcel(t.trim());
      valores.set(col.name, limpio);
      if (limpio !== null) algo = true;
    }
    const pk = String(textoCelda(row.getCell(colPk).value) ?? '').trim();
    if (!pk) {
      if (algo) filasSinId += 1;
      return;
    }
    filas.push({ fila: n, pk, valores });
  });

  return {
    hoja: ws.name,
    filas,
    filasSinId,
    aplicables: Array.from(aplicables.values()),
    ignoradasSync,
    desconocidas,
  };
}

async function leerActuales(
  meta: PadronMeta,
  pks: string[],
  columnas: PadronColumnMeta[]
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (pks.length === 0) return out;
  const p = getPadronPool();
  // producto / presentacion se leen siempre: identifican el producto en la vista previa.
  const nombres = new Set(columnas.map((c) => c.name));
  for (const extra of ['producto', 'presentacion']) {
    if (meta.columns.some((c) => c.name === extra)) nombres.add(extra);
  }
  const select = Array.from(nombres).map((n) => quoteIdent(n)).join(', ');
  for (let i = 0; i < pks.length; i += 5_000) {
    const lote = pks.slice(i, i + 5_000);
    const res = await p.query(
      `select ${quoteIdent(meta.primaryKey)}::text as "__pk"${select ? `, ${select}` : ''}
         from "padron_final"
        where ${quoteIdent(meta.primaryKey)}::text = any($1::text[])`,
      [lote]
    );
    for (const r of res.rows) out.set(String(r.__pk), r);
  }
  return out;
}

async function valoresExistentes(columna: string, valores: string[]): Promise<Set<string>> {
  if (valores.length === 0) return new Set();
  const res = await getPadronPool().query<{ v: string }>(
    `select distinct trim(${quoteIdent(columna)}::text) as v
       from "padron_final"
      where trim(${quoteIdent(columna)}::text) = any($1::text[])`,
    [valores]
  );
  return new Set(res.rows.map((r) => r.v));
}

/**
 * Lee el Excel, lo compara con el padrón y, con `aplicar`, escribe los cambios en una sola
 * transacción. Sin `aplicar` solo devuelve el resumen (vista previa).
 */
export async function importarPlantillaPadron(
  buffer: ArrayBuffer,
  opts: { aplicar: boolean; vaciar: boolean; correcciones?: CorreccionImportacion[] }
): Promise<ResultadoImportacion> {
  const meta = await getPadronMeta();
  const archivo = await leerArchivo(buffer, meta);
  if (archivo.aplicables.length === 0) {
    throw new Error(
      'El archivo no tiene columnas editables para actualizar' +
        (archivo.ignoradasSync.length > 0
          ? ` (las que trae se sincronizan desde Plex / Onze: ${archivo.ignoradasSync.join(', ')}).`
          : '.')
    );
  }

  // Si un id se repite, vale la última fila (como si se hubieran aplicado en orden).
  const porPk = new Map<string, FilaArchivo>();
  let idsDuplicados = 0;
  for (const f of archivo.filas) {
    if (porPk.has(f.pk)) idsDuplicados += 1;
    porPk.set(f.pk, f);
  }
  // Correcciones hechas en la vista previa: reemplazan la celda del archivo y se validan igual.
  const claveCelda = (pk: string, columna: string) => `${pk}\u0000${columna}`;
  const correcciones = new Map<string, string | null>();
  for (const c of opts.correcciones ?? []) correcciones.set(claveCelda(c.pk, c.columna), c.valor);

  const pks = Array.from(porPk.keys());
  const actuales = await leerActuales(meta, pks, archivo.aplicables);

  const noEncontrados = pks.filter((pk) => !actuales.has(pk));
  const errores: ErrorImportacion[] = [];
  let totalErrores = 0;
  const cambios: Array<CambioImportacion & { valorDb: string | null }> = [];
  const cambiosPorColumna: Record<string, number> = {};
  // centralizado / compra_exclusiva se validan y normalizan acá, como lo hará la base: un código
  // mal escrito queda como error de la vista previa (no hace fallar toda la importación al
  // aplicar) y «del sud» no aparece como cambio si ya está guardado como DELSUD.
  const droguerias = archivo.aplicables.some((c) => esColumnaCompra(c.name))
    ? await leerDrogueriasCompra()
    : [];

  for (const [pk, f] of porPk) {
    const actual = actuales.get(pk);
    if (!actual) continue;
    for (const col of archivo.aplicables) {
      const clave = claveCelda(pk, col.name);
      const corregida = correcciones.has(clave);
      if (corregida && correcciones.get(clave) === null) continue; // omitida a mano
      const crudo = corregida ? (correcciones.get(clave) ?? null) : (f.valores.get(col.name) ?? null);
      if (crudo === null && !opts.vaciar) continue;

      const t = col.dataType.toLowerCase();
      let nuevo: string | null = null;
      if (crudo !== null) {
        const norm = normalizeCellValue(crudo, col);
        nuevo = norm === null ? null : String(norm);
        const invalido =
          (esTipoNumerico(t) && nuevo !== null && !Number.isFinite(Number(nuevo))) ||
          (esTipoFecha(t) && nuevo !== null && !Number.isFinite(Date.parse(nuevo)));
        if (invalido) {
          totalErrores += 1;
          if (errores.length < MAX_MUESTRA) {
            errores.push({
              fila: f.fila,
              pk,
              columna: col.name,
              valor: crudo,
              motivo: esTipoNumerico(t) ? 'No es un número' : 'No es una fecha',
            });
          }
          continue;
        }
      } else if (!col.isNullable) {
        nuevo = '';
      }

      const compra = normalizarColumnaCompra(col.name, nuevo, droguerias);
      if (compra) {
        if (!compra.ok) {
          totalErrores += 1;
          if (errores.length < MAX_MUESTRA) {
            errores.push({ fila: f.fila, pk, columna: col.name, valor: crudo ?? '', motivo: compra.error });
          }
          continue;
        }
        // Vacío queda en el valor por defecto (S / TODAS), igual que en la base.
        nuevo = compra.valor;
      }

      const antes = textoValor(actual[col.name]);
      if (mismoValor(antes, nuevo === '' ? null : nuevo, col)) continue;
      cambios.push({
        pk,
        producto: textoValor(actual.producto),
        presentacion: textoValor(actual.presentacion),
        columna: col.name,
        antes,
        despues: nuevo,
        valorDb: nuevo,
      });
      cambiosPorColumna[col.name] = (cambiosPorColumna[col.name] ?? 0) + 1;
    }
  }

  // Valores de clasificación nuevos (posibles errores de tipeo).
  const valoresNuevos: ResultadoImportacion['valoresNuevos'] = [];
  for (const columna of COLUMNAS_PADRON_CON_CATALOGO) {
    const col = archivo.aplicables.find((c) => c.name.toLowerCase() === columna);
    if (!col) continue;
    const conteo = new Map<string, number>();
    for (const c of cambios) {
      if (c.columna !== col.name || !c.despues) continue;
      conteo.set(c.despues, (conteo.get(c.despues) ?? 0) + 1);
    }
    const existentes = await valoresExistentes(col.name, Array.from(conteo.keys()));
    for (const [valor, productos] of conteo) {
      if (!existentes.has(valor)) valoresNuevos.push({ columna: col.name, valor, productos });
    }
  }

  const productosConCambios = new Set(cambios.map((c) => c.pk)).size;
  let actualizados = 0;

  if (opts.aplicar && cambios.length > 0) {
    const client = await getPadronPool().connect();
    try {
      await client.query('begin');
      const porColumna = new Map<string, { pks: string[]; vals: (string | null)[] }>();
      for (const c of cambios) {
        const g = porColumna.get(c.columna) ?? { pks: [], vals: [] };
        g.pks.push(c.pk);
        g.vals.push(c.valorDb);
        porColumna.set(c.columna, g);
      }
      for (const [nombre, g] of porColumna) {
        const col = archivo.aplicables.find((c) => c.name === nombre)!;
        for (let i = 0; i < g.pks.length; i += 10_000) {
          await client.query(
            `update "padron_final" p
                set ${quoteIdent(col.name)} = v.val::${col.dataType}
               from unnest($1::text[], $2::text[]) as v(pk, val)
              where p.${quoteIdent(meta.primaryKey)}::text = v.pk`,
            [g.pks.slice(i, i + 10_000), g.vals.slice(i, i + 10_000)]
          );
        }
      }
      await client.query('commit');
      actualizados = productosConCambios;
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  return {
    aplicado: opts.aplicar && cambios.length > 0,
    hoja: archivo.hoja,
    filas: archivo.filas.length,
    filasSinId: archivo.filasSinId,
    idsDuplicados,
    productosEnArchivo: pks.length,
    noEncontrados: noEncontrados.length,
    muestraNoEncontrados: noEncontrados.slice(0, 50),
    columnasAplicables: archivo.aplicables.map((c) => c.name),
    columnasIgnoradasSync: archivo.ignoradasSync,
    columnasDesconocidas: archivo.desconocidas,
    productosConCambios,
    totalCambios: cambios.length,
    cambiosPorColumna,
    muestraCambios: cambios.slice(0, MAX_MUESTRA).map(({ pk, producto, presentacion, columna, antes, despues }) => ({
      pk,
      producto,
      presentacion,
      columna,
      antes,
      despues,
    })),
    errores,
    totalErrores,
    valoresNuevos,
    actualizados,
  };
}
