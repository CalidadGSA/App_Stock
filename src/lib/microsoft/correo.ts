/**
 * Envío de correo desde un buzón de Microsoft 365 vía Graph (`/users/{remitente}/sendMail`).
 *
 * Variable: `INFORMES_CORREO_REMITENTE` (p. ej. `auditoria@farmaciassantaana.com.ar`). Tiene que ser
 * un buzón real (o compartido) del tenant; el mensaje queda en sus Elementos enviados.
 */

import { graph } from '@/lib/microsoft/graph';

/** Graph acepta pedidos de hasta ~4 MB; en base64 el adjunto crece un tercio. */
export const LIMITE_ADJUNTO_BYTES = 3 * 1024 * 1024;

export type Adjunto = { nombre: string; contentType: string; contenido: Uint8Array };

export function correoConfigurado(): boolean {
  return Boolean(String(process.env.INFORMES_CORREO_REMITENTE ?? '').trim());
}

/** Lista de direcciones separadas por coma o punto y coma, sin repetidos ni vacías. */
export function parsearDirecciones(texto: string | null | undefined): string[] {
  return [
    ...new Set(
      String(texto ?? '')
        .split(/[;,]/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))
    ),
  ];
}

export async function enviarCorreo(m: {
  para: string[];
  cc?: string[];
  asunto: string;
  html: string;
  adjuntos?: Adjunto[];
}): Promise<void> {
  const remitente = String(process.env.INFORMES_CORREO_REMITENTE ?? '').trim();
  const direcciones = (lista: string[] = []) => lista.map((address) => ({ emailAddress: { address } }));

  await graph(`/users/${encodeURIComponent(remitente)}/sendMail`, {
    method: 'POST',
    body: {
      message: {
        subject: m.asunto,
        body: { contentType: 'HTML', content: m.html },
        toRecipients: direcciones(m.para),
        ccRecipients: direcciones(m.cc),
        attachments: (m.adjuntos ?? []).map((a) => ({
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: a.nombre,
          contentType: a.contentType,
          contentBytes: Buffer.from(a.contenido).toString('base64'),
        })),
      },
      saveToSentItems: true,
    },
  });
}
