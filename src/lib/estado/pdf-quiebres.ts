import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatDate, formatDateTime } from '@/lib/utils';
import type { LineaQuiebre } from '@/lib/estado/quiebres';
import { esRepuesto, textoAccion, textoExcluido } from '@/lib/estado/quiebres-textos';

export interface DatosPdfQuiebres {
  sucursal: string;
  /** Pestaña: «Quiebres», «Baja rotación» o «Stock negativo». */
  titulo: string;
  /** Día del pedido de Abastecimiento (YYYY-MM-DD). */
  fecha_pedido: string;
  /** Filtros aplicados, para el encabezado («Macro: Farma · Clase A · Búsqueda: …»). */
  filtros: string[];
  generado_at: string;
  lineas: LineaQuiebre[];
}

const GRIS: [number, number, number] = [107, 114, 128];
const TEXTO: [number, number, number] = [17, 24, 39];

function importe(n: number): string {
  return n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function stock(l: LineaQuiebre): string {
  const cajas = l.stock_actual ?? l.stock;
  return (l.stock_actual_unidades ?? 0) > 0 ? `${cajas} + ${l.stock_actual_unidades} u.` : String(cajas);
}

/** PDF de los quiebres que se están mostrando (pestaña y filtros de la pantalla Estado). */
export function descargarPdfQuiebres(datos: DatosPdfQuiebres): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const ancho = doc.internal.pageSize.getWidth();
  const alto = doc.internal.pageSize.getHeight();
  const margen = 36;
  const derecha = ancho - margen;
  const { sucursal, titulo, fecha_pedido, filtros, generado_at, lineas } = datos;

  // Los excluidos por Compras se imprimen marcados pero no suman (igual que en pantalla).
  const queCuentan = lineas.filter((l) => !l.excluido);
  const totalSugerido = queCuentan.reduce((a, l) => a + l.cantidad_sugerida, 0);
  const totalCosto = queCuentan.reduce((a, l) => a + l.costo_estimado, 0);
  const excluidos = lineas.length - queCuentan.length;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(...TEXTO);
  doc.text(`${titulo} · ${sucursal}`, margen, 44);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Pedido de Abastecimiento del ${formatDate(fecha_pedido)}`, margen, 60);
  doc.text(`Generado: ${formatDateTime(generado_at)}`, derecha, 60, { align: 'right' });

  doc.setTextColor(...GRIS);
  const resumen = [
    `${queCuentan.length.toLocaleString('es-AR')} productos`,
    excluidos > 0 ? `+ ${excluidos} excluidos por Compras (no suman)` : null,
    filtros.length > 0 ? `Filtros: ${filtros.join(' · ')}` : 'Sin filtros',
  ]
    .filter(Boolean)
    .join(' · ');
  doc.text(resumen, margen, 74, { maxWidth: ancho - margen * 2 });

  autoTable(doc, {
    startY: 86,
    margin: { left: margen, right: margen, bottom: 36 },
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 7.5, cellPadding: 3, textColor: TEXTO },
    headStyles: { fontStyle: 'bold', fillColor: [243, 244, 246] },
    footStyles: { fontStyle: 'bold', fillColor: [243, 244, 246] },
    columnStyles: {
      0: { cellWidth: 78 },
      2: { cellWidth: 110 },
      3: { cellWidth: 52 },
      4: { cellWidth: 30, halign: 'center' },
      5: { cellWidth: 48, halign: 'right' },
      6: { cellWidth: 48, halign: 'right' },
      7: { cellWidth: 52, halign: 'right' },
      8: { cellWidth: 46, halign: 'right' },
      9: { cellWidth: 68, halign: 'right' },
    },
    head: [['CÓDIGO', 'PRODUCTO', 'PROVEEDOR', 'MACRO', 'ABC', 'STOCK', 'MARRONE', 'MÍN./OBJ.', 'SUGERIDO', 'COSTO EST.']],
    body: lineas.map((l) => [
      l.codebar ?? l.producto_id,
      // Mismos badges que en pantalla (exclusión de Compras y acción comercial), uno por renglón.
      [l.nombre_producto, textoExcluido(l), textoAccion(l)].filter(Boolean).join('\n'),
      l.proveedor_nombre ?? '—',
      l.macro === 'Sin padron' ? 'Sin clasif.' : l.macro === 'Psicotropicos' ? 'Psicotróp.' : l.macro,
      l.clase_abc ?? '—',
      esRepuesto(l) ? `${stock(l)}\nrepuesto` : stock(l),
      l.stock_marrone == null ? '—' : String(l.stock_marrone),
      `${l.minimo} / ${l.objetivo}`,
      String(l.cantidad_sugerida),
      importe(l.costo_estimado),
    ]),
    foot: [['', 'TOTAL', '', '', '', '', '', '', totalSugerido.toLocaleString('es-AR'), importe(totalCosto)]],
    showFoot: 'lastPage',
    didParseCell: (data) => {
      if (data.section !== 'body' && data.column.index >= 5) data.cell.styles.halign = 'right';
      if (data.section === 'body' && lineas[data.row.index]?.excluido) data.cell.styles.textColor = GRIS;
    },
    didDrawCell: (data) => {
      if (data.section !== 'body') return;
      doc.setDrawColor(229, 231, 235);
      doc.line(data.cell.x, data.cell.y + data.cell.height, data.cell.x + data.cell.width, data.cell.y + data.cell.height);
    },
  });

  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i += 1) {
    doc.setPage(i);
    doc.setFontSize(7.5);
    doc.setTextColor(...GRIS);
    doc.text(`${sucursal} · ${titulo} · ${formatDateTime(generado_at)}`, margen, alto - 18);
    doc.text(`Página ${i} de ${paginas}`, derecha, alto - 18, { align: 'right' });
  }

  doc.setProperties({ title: `${titulo} - ${sucursal}` });
  const nombre = `${titulo}_${sucursal}`.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '');
  doc.save(`${nombre.toLowerCase()}_${fecha_pedido}.pdf`);
}
