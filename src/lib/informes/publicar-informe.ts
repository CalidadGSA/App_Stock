/**
 * Publicación de un informe ya generado: lo sube a SharePoint (carpeta por año y mes) y lo manda
 * por correo a la sucursal.
 *
 * No sabe nada del contenido: recibe el archivo terminado (PDF hoy; Excel o Word si el formato
 * cambia). Para cambiar el formato alcanza con cambiar el generador; esto no se toca.
 *
 * Carpeta: `<carpeta del enlace INFORMES_SP_AUDITORIAS_URL>/<año>/<mes>`, con el nombre de las
 * carpetas de año y mes armado según `INFORMES_SP_FORMATO_ANIO` y `INFORMES_SP_FORMATO_MES` (ver
 * `nombreCarpeta`), para que coincida con la estructura que ya existe en SharePoint.
 *
 * El mes es el período auditado, que puede no ser el de la fecha del informe (una auditoría de
 * noviembre hecha a principios de diciembre va a la carpeta de noviembre).
 */

import { insertRows, queryOne } from '@/lib/db/app-db';
import { graphConfigurado } from '@/lib/microsoft/graph';
import { subirArchivoSharepoint, type ArchivoSubido } from '@/lib/microsoft/sharepoint';
import {
  LIMITE_ADJUNTO_BYTES,
  correoConfigurado,
  enviarCorreo,
  parsearDirecciones,
} from '@/lib/microsoft/correo';

const MESES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

export type TipoInforme = 'auditoria';

/** Lo propio de cada tipo de informe: dónde va y cómo se presenta en el correo. */
const TIPOS: Record<
  TipoInforme,
  { carpetaUrl: () => string; variableCarpeta: string; titulo: string }
> = {
  auditoria: {
    carpetaUrl: () => String(process.env.INFORMES_SP_AUDITORIAS_URL ?? '').trim(),
    variableCarpeta: 'INFORMES_SP_AUDITORIAS_URL',
    titulo: 'Informe de auditoría de stock',
  },
};

/**
 * Nombre de carpeta a partir de una plantilla. Marcadores: `{yyyy}` 2026, `{yy}` 26, `{mm}` 03,
 * `{m}` 3, `{Mes}` Marzo, `{mes}` marzo, `{MES}` MARZO.
 */
export function nombreCarpeta(plantilla: string, periodo: string): string {
  const [yyyy = '', mm = ''] = periodo.split('-');
  const mes = MESES[parseInt(mm, 10) - 1] ?? mm;
  return plantilla
    .replaceAll('{yyyy}', yyyy)
    .replaceAll('{yy}', yyyy.slice(2))
    .replaceAll('{mm}', mm)
    .replaceAll('{m}', String(parseInt(mm, 10)))
    .replaceAll('{Mes}', mes.charAt(0).toUpperCase() + mes.slice(1))
    .replaceAll('{MES}', mes.toUpperCase())
    .replaceAll('{mes}', mes);
}

/** Subcarpetas de año y mes del período (`YYYY-MM`), p. ej. `['2026', 'Noviembre']`. */
export function carpetaInforme(periodo: string): string[] {
  return [
    nombreCarpeta(process.env.INFORMES_SP_FORMATO_ANIO || '{yyyy}', periodo),
    nombreCarpeta(process.env.INFORMES_SP_FORMATO_MES || '{Mes}', periodo),
  ]
    .map((s) => s.trim())
    .filter(Boolean);
}

/** `YYYY-MM` del mes anterior. */
export function periodoAnterior(periodo: string): string {
  const [y, m] = periodo.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Hasta este día del mes se sugiere el mes anterior si la sucursal no tiene informe de ese mes. */
const DIA_LIMITE_MES_ANTERIOR = 10;

/**
 * Período sugerido para un informe del día `fechaYmd`: el mes de la fecha, salvo en los primeros
 * días del mes si la sucursal todavía no tiene informe del mes anterior (la auditoría que no se llegó
 * a hacer). Es solo la sugerencia: el auditor lo puede cambiar.
 */
export async function periodoSugerido(
  tipo: TipoInforme,
  sucursalId: number,
  fechaYmd: string
): Promise<string> {
  const periodo = fechaYmd.slice(0, 7);
  if (parseInt(fechaYmd.slice(8, 10), 10) > DIA_LIMITE_MES_ANTERIOR) return periodo;
  const anterior = periodoAnterior(periodo);
  try {
    const fila = await queryOne(
      `select id from informes_publicados
        where tipo = $1 and sucursal_id = $2 and periodo = $3
        limit 1`,
      [tipo, sucursalId, anterior]
    );
    return fila ? periodo : anterior;
  } catch {
    // Sin el registro (migración 047 sin aplicar) no se puede saber: el mes de la fecha.
    return periodo;
  }
}

/** `2026-11` → `noviembre 2026`. */
export function nombrePeriodo(periodo: string): string {
  return nombreCarpeta('{mes} {yyyy}', periodo);
}

function escaparHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function ddmmaaaa(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}

export type ResultadoPublicacion = {
  sharepoint: { ok: true; url: string; ruta: string } | { ok: false; error: string } | null;
  correo: { ok: true; para: string[]; cc: string[]; adjunto: boolean } | { ok: false; error: string } | null;
};

export type PedidoPublicacion = {
  tipo: TipoInforme;
  sucursalId: number;
  sucursalNombre: string;
  /** Correo(s) de la sucursal, separados por coma o punto y coma. */
  sucursalEmail: string | null;
  fechaYmd: string;
  /** Mes auditado (`YYYY-MM`): define la carpeta. */
  periodo: string;
  archivo: { nombre: string; contentType: string; contenido: Uint8Array };
  /** Líneas cortas para el cuerpo del correo (p. ej. el puntaje). Las arma el generador. */
  resumen: string[];
  generadoPor: { id: number; nombre: string };
};

/** Qué falta configurar, para avisarlo en pantalla en vez de fallar a medias. */
export function faltantesConfiguracion(): string[] {
  const faltan: string[] = [];
  if (!graphConfigurado()) faltan.push('MS_TENANT_ID / MS_CLIENT_ID / MS_CLIENT_SECRET');
  if (!TIPOS.auditoria.carpetaUrl()) faltan.push(TIPOS.auditoria.variableCarpeta);
  if (!correoConfigurado()) faltan.push('INFORMES_CORREO_REMITENTE');
  return faltan;
}

/**
 * Sube y envía. Cada paso es independiente: si SharePoint falla igual se manda el correo con el
 * adjunto, y al revés. El resultado queda registrado en `informes_publicados`.
 */
export async function publicarInforme(p: PedidoPublicacion): Promise<ResultadoPublicacion> {
  const resultado: ResultadoPublicacion = { sharepoint: null, correo: null };
  const conGraph = graphConfigurado();

  let subido: ArchivoSubido | null = null;
  const carpetaUrl = TIPOS[p.tipo].carpetaUrl();
  if (conGraph && carpetaUrl) {
    try {
      subido = await subirArchivoSharepoint(
        carpetaUrl,
        carpetaInforme(p.periodo),
        p.archivo.nombre,
        p.archivo.contenido,
        p.archivo.contentType
      );
      resultado.sharepoint = { ok: true, url: subido.webUrl, ruta: subido.ruta };
    } catch (e) {
      resultado.sharepoint = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  const para = parsearDirecciones(p.sucursalEmail);
  const cc = parsearDirecciones(process.env.INFORMES_CORREO_CC);
  if (conGraph && correoConfigurado()) {
    if (para.length === 0) {
      resultado.correo = { ok: false, error: `La sucursal ${p.sucursalNombre} no tiene correo cargado (Administración → Correos de sucursales).` };
    } else {
      // Un adjunto grande no entra en el pedido: se manda el enlace de SharePoint.
      const adjuntar = p.archivo.contenido.byteLength <= LIMITE_ADJUNTO_BYTES || !subido;
      const titulo = TIPOS[p.tipo].titulo;
      const html = [
        `<p>Hola,</p>`,
        `<p>Les enviamos el ${escaparHtml(titulo.toLowerCase())} de <b>${escaparHtml(p.sucursalNombre)}</b> correspondiente a ${nombrePeriodo(p.periodo)} (realizado el ${ddmmaaaa(p.fechaYmd)})${adjuntar ? ', adjunto a este correo' : ''}.</p>`,
        p.resumen.length ? `<ul>${p.resumen.map((l) => `<li>${escaparHtml(l)}</li>`).join('')}</ul>` : '',
        subido ? `<p>También queda guardado en <a href="${escaparHtml(subido.webUrl)}">SharePoint</a>.</p>` : '',
        `<p>Generado por ${escaparHtml(p.generadoPor.nombre)}.</p>`,
      ].join('');
      try {
        await enviarCorreo({
          para,
          cc,
          asunto: `${titulo} · ${p.sucursalNombre} · ${nombreCarpeta('{Mes} {yyyy}', p.periodo)}`,
          html,
          adjuntos: adjuntar ? [p.archivo] : [],
        });
        resultado.correo = { ok: true, para, cc, adjunto: adjuntar };
      } catch (e) {
        resultado.correo = { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }
  }

  try {
    await insertRows('informes_publicados', [
      {
        tipo: p.tipo,
        sucursal_id: p.sucursalId,
        fecha_informe: p.fechaYmd,
        periodo: p.periodo,
        archivo_nombre: p.archivo.nombre,
        archivo_bytes: p.archivo.contenido.byteLength,
        sharepoint_url: subido?.webUrl ?? null,
        sharepoint_ruta: subido?.ruta ?? null,
        sharepoint_error: resultado.sharepoint?.ok === false ? resultado.sharepoint.error : null,
        correo_para: resultado.correo?.ok ? resultado.correo.para : para,
        correo_enviado: resultado.correo?.ok === true,
        correo_error: resultado.correo?.ok === false ? resultado.correo.error : null,
        generado_por: p.generadoPor.id,
      },
    ]);
  } catch (e) {
    // La tabla puede no existir todavía (migración 047 sin aplicar): no frena la publicación.
    console.warn('publicarInforme (registro):', e instanceof Error ? e.message : String(e));
  }

  return resultado;
}
