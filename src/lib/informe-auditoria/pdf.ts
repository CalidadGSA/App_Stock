import { jsPDF } from 'jspdf';
import autoTable, { type UserOptions } from 'jspdf-autotable';
import {
  PROCEDIMIENTOS,
  PUNTAJE_INICIAL,
  RANGOS_PENDIENTES,
  calcularInforme,
  type DatosInforme,
} from '@/lib/informe-auditoria/puntaje';

/** Mismo estilo que el listado de psicotrópicos en stock (`lib/stock/pdf-psicotropicos.ts`). */
const GRIS: [number, number, number] = [107, 114, 128];
const TEXTO: [number, number, number] = [17, 24, 39];
const FONDO: [number, number, number] = [243, 244, 246];
const LINEA: [number, number, number] = [229, 231, 235];

export type EncabezadoInforme = {
  domicilio: string;
  telefono: string;
  /** Quién genera el PDF. */
  generado_por: string;
};

function ddmmaaaa(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return y && m && d ? `${d}/${m}/${y}` : ymd;
}

function num(n: number): string {
  return n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
}

function fechaLarga(ymd: string): string {
  const [y, m, d] = ymd.split('-').map((x) => parseInt(x, 10));
  if (!y || !m || !d) return ymd;
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'America/Argentina/Buenos_Aires',
  });
}

function horaArgentina(): string {
  return new Date().toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'America/Argentina/Buenos_Aires',
  });
}

async function cargarLogo(): Promise<string | null> {
  try {
    const res = await fetch('/logo-gsa-light.png');
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export type ArchivoInforme = { blob: Blob; nombre: string };

/**
 * Arma el PDF del informe. Devuelve el archivo (no lo descarga) para poder descargarlo y además
 * publicarlo (SharePoint + correo) sin depender del formato.
 */
export async function generarPdfInformeAuditoria(d: DatosInforme, enc: EncabezadoInforme): Promise<ArchivoInforme> {
  const r = calcularInforme(d);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const ancho = doc.internal.pageSize.getWidth();
  const alto = doc.internal.pageSize.getHeight();
  const margen = 40;
  const derecha = ancho - margen;

  // Encabezado: sucursal, domicilio y teléfono a la izquierda, logo a la derecha.
  const logo = await cargarLogo();
  if (logo) doc.addImage(logo, 'PNG', derecha - 72, 38, 72, 72);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(...TEXTO);
  doc.text(d.sucursal.toUpperCase(), margen, 62);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  let y = 80;
  if (enc.domicilio) {
    doc.text(enc.domicilio, margen, y);
    y += 13;
  }
  if (enc.telefono) {
    doc.text(`Tel.: ${enc.telefono}`, margen, y);
    y += 13;
  }

  y = Math.max(y, 118) + 10;
  doc.text(`Generado por: ${enc.generado_por || '—'}`, margen, y);
  doc.text(`${fechaLarga(d.fecha)} · ${horaArgentina()} hs`, derecha, y, { align: 'right' });

  y += 10;
  doc.setDrawColor(209, 213, 219);
  doc.line(margen, y, derecha, y);

  y += 26;
  doc.setFontSize(14);
  doc.text('Auditoría de Stock y Cumplimiento de Procedimientos', ancho / 2, y, { align: 'center' });
  y += 18;
  doc.setFontSize(12);
  doc.text(`Sucursal: ${d.sucursal}`, ancho / 2, y, { align: 'center' });
  y += 15;
  doc.setFontSize(8.5);
  doc.setTextColor(...GRIS);
  doc.text(
    `${r.auditados.toLocaleString('es-AR')} productos auditados · ${r.pct_diferencia} % de diferencia · Puntaje final ${r.puntaje_final}`,
    ancho / 2,
    y,
    { align: 'center' }
  );
  y += 14;

  // Tablas: mismo estilo «plain» con encabezado gris y una línea fina bajo cada fila.
  const base: Partial<UserOptions> = {
    margin: { left: margen, right: margen, bottom: 40 },
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 8.5,
      cellPadding: { top: 4, bottom: 4, left: 4, right: 4 },
      textColor: TEXTO,
    },
    headStyles: { fontStyle: 'bold', textColor: TEXTO, fillColor: FONDO },
    footStyles: { fontStyle: 'bold', textColor: TEXTO, fillColor: FONDO },
    didDrawCell: (data) => {
      if (data.section !== 'body') return;
      doc.setDrawColor(...LINEA);
      doc.line(data.cell.x, data.cell.y + data.cell.height, data.cell.x + data.cell.width, data.cell.y + data.cell.height);
    },
  };
  const finTabla = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  const seccion = (titulo: string) => {
    if (y > alto - 110) {
      doc.addPage();
      y = 48;
    }
    y += 16;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...TEXTO);
    doc.text(titulo.toUpperCase(), margen, y);
    y += 6;
  };
  const alinearDerecha = (columnas: number[]) => (c: { column: { index: number }; cell: { styles: { halign?: string } } }) => {
    if (columnas.includes(c.column.index)) c.cell.styles.halign = 'right';
  };

  // 1. Datos generales
  seccion('1. Datos generales de la auditoría');
  autoTable(doc, {
    ...base,
    startY: y,
    body: [
      ['FECHA', ddmmaaaa(d.fecha), 'SUCURSAL', d.sucursal],
      ['AUDITOR/A', d.auditor || '—', 'RESPONSABLE PRESENTE', d.responsable || '—'],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', fillColor: FONDO, cellWidth: 72 },
      2: { fontStyle: 'bold', fillColor: FONDO, cellWidth: 130 },
    },
  });
  y = finTabla();

  // 2. Resumen cuantitativo
  seccion('2. Resumen cuantitativo de stock');
  const avance = d.avance
    ? `${num(d.avance.real_pct)} % real / ${num(d.avance.esperado_pct)} % esperado (${d.avance.trimestre})`
    : '—';
  autoTable(doc, {
    ...base,
    startY: y,
    head: [['INDICADOR', 'CANTIDAD']],
    body: [
      ['Productos auditados', String(r.auditados)],
      ['Bien contados', String(Math.max(0, Math.floor(d.bien_contados)))],
      ['Mal recontados', String(Math.max(0, Math.floor(d.mal_recontados)))],
      ['Mal facturados', String(Math.max(0, Math.floor(d.mal_facturados)))],
      ['Origen no detectado', String(Math.max(0, Math.floor(d.origen_no_detectado || 0)))],
      ['Productos con diferencia', String(r.con_diferencia)],
      ['% de diferencia', `${r.pct_diferencia} %`],
      ['Productos pendientes de entrega sin confirmar', String(r.pendientes_total)],
      ['Interfarmacias sin confirmar', String(Math.max(0, Math.floor(d.interfarmacias)))],
      ['Avance del inventario diario', avance],
      ['Retraso del inventario diario', `${num(d.atraso_inventario_pp)} puntos porcentuales`],
    ],
    columnStyles: { 1: { halign: 'right', cellWidth: 200 } },
    didParseCell: alinearDerecha([1]),
  });
  y = finTabla();

  // 3. Pendientes por antigüedad
  seccion('3. Pendientes de entrega sin confirmar por antigüedad');
  const cantidades = RANGOS_PENDIENTES.map((rg) => Math.max(0, Math.floor(d.pendientes[rg.clave] || 0)));
  const puntosPendientes = RANGOS_PENDIENTES.reduce((a, rg, i) => a + cantidades[i] * rg.puntos, 0);
  autoTable(doc, {
    ...base,
    startY: y,
    head: [['RANGO DE ANTIGÜEDAD', 'SIN CONFIRMAR', 'PENALIZACIÓN POR UNIDAD', 'PUNTOS DESCONTADOS']],
    body: RANGOS_PENDIENTES.map((rg, i) => [
      rg.etiqueta,
      String(cantidades[i]),
      `${rg.puntos} puntos`,
      String(cantidades[i] * rg.puntos),
    ]),
    foot: [['TOTAL', String(r.pendientes_total), '', String(puntosPendientes)]],
    didParseCell: alinearDerecha([1, 2, 3]),
  });
  y = finTabla();

  // 4. Checklist
  seccion('4. Checklist de cumplimiento de procedimientos');
  autoTable(doc, {
    ...base,
    startY: y,
    head: [['PROCEDIMIENTO EVALUADO', 'CUMPLE', 'NO CUMPLE', 'EVIDENCIA / COMENTARIO']],
    body: PROCEDIMIENTOS.map((p) => {
      const item = d.checklist[p.clave];
      return [p.etiqueta, item?.cumple === true ? 'X' : '', item?.cumple === false ? 'X' : '', item?.comentario || ''];
    }),
    columnStyles: {
      0: { cellWidth: 210 },
      1: { halign: 'center', cellWidth: 52 },
      2: { halign: 'center', cellWidth: 62 },
    },
    didParseCell: (c) => {
      if (c.column.index === 1 || c.column.index === 2) c.cell.styles.halign = 'center';
    },
  });
  y = finTabla();

  // 5. Puntaje
  seccion('5. Cálculo del puntaje final');
  autoTable(doc, {
    ...base,
    startY: y,
    head: [['CONCEPTO', 'CRITERIO', 'PUNTOS']],
    body: [
      ['Puntaje inicial', 'Base de la auditoría', String(PUNTAJE_INICIAL)],
      ...r.descuentos.map((x) => [x.concepto, x.criterio, x.puntos > 0 ? `− ${x.puntos}` : '0']),
    ],
    foot: [['PUNTAJE FINAL', '', String(r.puntaje_final)]],
    columnStyles: { 0: { cellWidth: 170 }, 2: { cellWidth: 60 } },
    didParseCell: alinearDerecha([2]),
  });
  y = finTabla();

  // 6. Anotaciones
  seccion('6. Anotaciones finales');
  const seguimiento = [
    d.responsable_acciones ? `Responsable de las acciones: ${d.responsable_acciones}` : '',
    d.fecha_seguimiento ? `Fecha de seguimiento: ${ddmmaaaa(d.fecha_seguimiento)}` : '',
  ]
    .filter(Boolean)
    .join('   ·   ');
  autoTable(doc, {
    ...base,
    startY: y,
    body: [
      [{ content: 'OBSERVACIONES GENERALES', styles: { fontStyle: 'bold', fillColor: FONDO } }],
      [{ content: d.observaciones.trim() || '—', styles: { minCellHeight: 44 } }],
      [{ content: 'COMPROMISOS / ACCIONES CORRECTIVAS ACORDADAS', styles: { fontStyle: 'bold', fillColor: FONDO } }],
      [{ content: [d.compromisos.trim() || '—', seguimiento].filter(Boolean).join('\n\n'), styles: { minCellHeight: 44 } }],
    ],
  });

  const pie = `${d.sucursal} · Auditoría de stock · ${ddmmaaaa(d.fecha)} · ${d.auditor}`;
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i += 1) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...GRIS);
    doc.text(pie, margen, alto - 20, { maxWidth: ancho - margen * 2 - 80 });
    doc.text(`Página ${i} de ${paginas}`, derecha, alto - 20, { align: 'right' });
  }

  doc.setProperties({ title: `Auditoría de stock - ${d.sucursal} - ${ddmmaaaa(d.fecha)}` });
  const [yy, mm, dd] = d.fecha.split('-');
  const nombreSucursal = d.sucursal.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return {
    blob: doc.output('blob'),
    nombre: `${dd}-${mm}-${(yy ?? '').slice(2)} ${nombreSucursal || 'Sucursal'}.pdf`,
  };
}

export function descargarArchivo({ blob, nombre }: ArchivoInforme): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function descargarPdfInformeAuditoria(d: DatosInforme, enc: EncabezadoInforme): Promise<void> {
  descargarArchivo(await generarPdfInformeAuditoria(d, enc));
}
