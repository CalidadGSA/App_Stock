import { once } from 'events';
import type { Writable } from 'stream';
import ExcelJS from 'exceljs';
import { MAX_PADRON_EXPORT_ROWS, type PadronExportCursor } from '@/lib/padron-final-crud';
import { fechaHoyArgentinaYmd, formatDateForFilename } from '@/lib/utils';
import {
  COLOR_EDITABLE_HEADER,
  COLOR_NO_EDITABLE,
  COLOR_NO_EDITABLE_HEADER,
  COLOR_PK_HEADER,
  HOJA_PLANTILLA,
  columnaEditable,
} from '@/lib/padron-plantilla-modificacion';

/**
 * Columnas que van al Excel como número. En `padron_final` todas son texto, así que se
 * eligen a mano: importes y cantidades. Los códigos (idproducto, troquel, codebar*, gtin,
 * codalfabeta, cod_prod_proveedor) quedan como texto aunque sean dígitos: Excel les
 * borraría los ceros a la izquierda y mostraría los códigos de barras en notación científica.
 */
const COLUMNAS_NUMERICAS = new Set([
  'precio',
  'costo',
  'costoppp',
  'ultimocosto',
  'margen',
  'margenpvp',
  'ivaalicuota',
  'unidades',
  'cantidadbulto',
  'concentracion',
  'stock_q',
]);

const RE_NUMERO = /^-?\d+(\.\d+)?$/;

function cellValue(value: unknown, numerica = false): string | number | boolean {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  const texto = String(value);
  if (numerica) {
    // Lo que no tenga forma de número (vacío, "N/D") queda tal cual.
    const limpio = texto.trim();
    if (RE_NUMERO.test(limpio)) return Number(limpio);
  }
  return texto;
}

/** Ancho según el encabezado y las filas de muestra (el primer bloque: el resto no llegó). */
function anchoColumna(col: string, muestra: Record<string, unknown>[]): number {
  let max = col.length;
  for (const row of muestra) {
    const len = String(cellValue(row[col])).length;
    if (len > max) max = len;
  }
  return Math.min(48, max + 2);
}

/**
 * Escribe el Excel en `destino` a medida que llegan los bloques del cursor: en memoria hay
 * un bloque a la vez, no todo el padrón. `primerBloque` ya se leyó (sirve para los anchos).
 * Devuelve cuántas filas se escribieron.
 *
 * Con `plantilla` arma la plantilla de modificación con datos: hoja «Plantilla», las columnas
 * que no se editan (sincronizadas desde plexdr / onze_center) pintadas de salmón, y una hoja
 * de instrucciones. Se vuelve a subir con «Importar modificaciones».
 */
export async function escribirPadronExcel(
  destino: Writable,
  cursor: PadronExportCursor,
  primerBloque: Record<string, unknown>[],
  opciones: { plantilla?: boolean } = {}
): Promise<number> {
  const { columns, meta, total } = cursor;
  const plantilla = opciones.plantilla === true;
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: destino,
    useStyles: plantilla,
    useSharedStrings: false,
  });

  const colMeta = new Map(meta.columns.map((c) => [c.name, c]));
  const editable = columns.map((col) => {
    const c = colMeta.get(col);
    return !!c && columnaEditable(meta, c);
  });

  const ws = wb.addWorksheet(
    plantilla ? HOJA_PLANTILLA : 'Padron',
    plantilla ? { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] } : undefined
  );
  ws.columns = columns.map((col, i) => ({
    header: col,
    key: col,
    width: anchoColumna(col, primerBloque),
    // Las celdas heredan el estilo de la columna: salmón = no editable.
    style:
      plantilla && !editable[i]
        ? { fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NO_EDITABLE } } }
        : undefined,
  }));
  if (plantilla) {
    const header = ws.getRow(1);
    columns.forEach((col, i) => {
      const cell = header.getCell(i + 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      const color =
        col === meta.primaryKey ? COLOR_PK_HEADER : editable[i] ? COLOR_EDITABLE_HEADER : COLOR_NO_EDITABLE_HEADER;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
    });
  }
  // El total sale de la misma foto de datos que el cursor: el rango del filtro es exacto.
  const filasAExportar = Math.min(total, MAX_PADRON_EXPORT_ROWS);
  if (filasAExportar > 0) {
    ws.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: filasAExportar + 1, column: columns.length },
    };
  }

  const numericas = columns.map((col) => COLUMNAS_NUMERICAS.has(col.toLowerCase()));

  let escritas = 0;
  let bloque = primerBloque;
  while (bloque.length > 0) {
    for (const row of bloque) {
      ws.addRow(columns.map((col, i) => cellValue(row[col], numericas[i]))).commit();
    }
    escritas += bloque.length;
    // Si el navegador descarga más lento de lo que se lee la base, se espera.
    if (destino.writableNeedDrain && !destino.destroyed) {
      await Promise.race([once(destino, 'drain'), once(destino, 'close')]);
    }
    if (destino.destroyed) throw new Error('Descarga cancelada');
    bloque = await cursor.siguiente();
  }
  ws.commit();

  if (plantilla) {
    const inst = wb.addWorksheet('Instrucciones');
    inst.columns = [{ header: 'Cómo usar esta plantilla', key: 't', width: 120 }];
    for (const t of [
      'Modificá los valores de las columnas editables (cabecera azul) y volvé a subir este archivo con «Importar modificaciones» en Padrón productos.',
      `La columna ${meta.primaryKey} (cabecera gris) identifica cada producto: no la modifiques.`,
      'Las columnas en salmón se sincronizan desde Plex / Onze: se ignoran al importar aunque las cambies.',
      'Solo se guardan los valores que cambiaron. Antes de aplicar, la app muestra un resumen para confirmar.',
      'Las celdas vacías no modifican nada, salvo que al importar se tilde «Las celdas vacías borran el valor».',
      `Productos exportados: ${escritas}.`,
    ]) inst.addRow([t]).commit();
    inst.commit();
    await wb.commit();
    return escritas;
  }

  const info = wb.addWorksheet('Info');
  info.columns = [
    { header: 'Campo', key: 'campo', width: 22 },
    { header: 'Valor', key: 'valor', width: 40 },
  ];
  info.addRow(['Tabla', 'padron_final']).commit();
  info.addRow(['Clave primaria', meta.primaryKey]).commit();
  info.addRow(['Columnas exportadas', columns.length]).commit();
  info.addRow(['Filas exportadas', escritas]).commit();
  if (total > escritas) {
    info.addRow(['Filas sin exportar (límite de Excel)', total - escritas]).commit();
  }
  info.commit();

  await wb.commit();
  return escritas;
}

export function padronExportFileName(): string {
  return `padron-productos_${formatDateForFilename(fechaHoyArgentinaYmd())}.xlsx`;
}
