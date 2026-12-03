/**
 * Subida de archivos a una carpeta de SharePoint vía Microsoft Graph.
 *
 * La carpeta se indica con su enlace, tal como se copia de SharePoint:
 *  - la barra del navegador estando dentro de la carpeta
 *    (`https://x.sharepoint.com/sites/Calidad/Shared%20Documents/Forms/AllItems.aspx?id=%2Fsites%2F...`),
 *  - la ruta directa (`https://x.sharepoint.com/sites/Calidad/Documentos%20compartidos/Auditorias`),
 *  - o «Copiar vínculo» (`https://x.sharepoint.com/:f:/s/Calidad/Ab12...`). Este último se resuelve con
 *    `/shares`, que con permisos `Sites.Selected` puede no estar permitido: conviene la del navegador.
 */

import { ErrorGraph, graph } from '@/lib/microsoft/graph';

/** Hasta este tamaño se sube en un solo PUT; arriba, con sesión de carga (límite de Graph: 4 MB). */
const LIMITE_PUT_SIMPLE = 4 * 1024 * 1024;
/** Los fragmentos de una sesión de carga tienen que ser múltiplos de 320 KiB. */
const FRAGMENTO = 12 * 320 * 1024;

export type ArchivoSubido = { id: string; webUrl: string; nombre: string; ruta: string };

/** Carpeta de destino resuelta: biblioteca (drive) y ruta dentro de ella. */
type CarpetaBase = { drive: string; segmentos: string[] };

const cacheCarpetas = new Map<string, CarpetaBase>();

function rutaGraph(segmentos: string[]): string {
  return segmentos.map(encodeURIComponent).join('/');
}

function partirRuta(ruta: string): string[] {
  return ruta
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Ruta del servidor (`/sites/Calidad/Shared Documents/Auditorias`) que indica el enlace, o null si es
 * un vínculo para compartir (`/:f:/s/...`) que hay que resolver con Graph.
 */
export function rutaDesdeEnlace(enlace: string): { host: string; ruta: string } | null {
  const url = new URL(enlace.trim());
  const id = url.searchParams.get('id') ?? url.searchParams.get('RootFolder');
  if (id) return { host: url.hostname, ruta: id };

  const ruta = decodeURIComponent(url.pathname);
  // Vínculo con la ruta a la vista: /:f:/r/sites/Calidad/Shared Documents/Auditorias
  const conRuta = ruta.match(/^\/:[a-z]:\/r(\/.*)$/i);
  if (conRuta) return { host: url.hostname, ruta: conRuta[1] };
  if (/^\/:[a-z]:\//i.test(ruta)) return null;
  return { host: url.hostname, ruta: ruta.replace(/\/Forms\/[^/]+\.aspx$/i, '') };
}

async function resolverPorRuta(host: string, ruta: string): Promise<CarpetaBase> {
  const segmentos = partirRuta(ruta);
  const enSitio = /^(sites|teams)$/i.test(segmentos[0] ?? '') && segmentos.length >= 2;
  const site = await graph<{ id: string }>(
    enSitio ? `/sites/${host}:/${rutaGraph(segmentos.slice(0, 2))}` : `/sites/${host}`
  );

  // La biblioteca es la que tiene la URL más larga que sea prefijo de la ruta.
  const { value } = await graph<{ value: Array<{ id: string; name: string; webUrl: string }> }>(
    `/sites/${site.id}/drives?$select=id,name,webUrl`
  );
  const completa = segmentos.join('/').toLowerCase();
  let elegida: { id: string; largo: number } | null = null;
  for (const d of value) {
    const segDrive = partirRuta(decodeURIComponent(new URL(d.webUrl).pathname));
    const prefijo = segDrive.join('/').toLowerCase();
    if ((completa === prefijo || completa.startsWith(`${prefijo}/`)) && segDrive.length > (elegida?.largo ?? -1)) {
      elegida = { id: d.id, largo: segDrive.length };
    }
  }
  if (!elegida) {
    throw new Error(
      `El enlace no apunta a una biblioteca del sitio (hay: ${value.map((d) => d.name).join(', ')}).`
    );
  }
  return { drive: elegida.id, segmentos: segmentos.slice(elegida.largo) };
}

async function resolverPorVinculo(enlace: string): Promise<CarpetaBase> {
  const codificado = Buffer.from(enlace.trim(), 'utf8')
    .toString('base64')
    .replace(/=+$/, '')
    .replace(/\//g, '_')
    .replace(/\+/g, '-');
  const item = await graph<{ name: string; folder?: unknown; parentReference: { driveId: string; path?: string } }>(
    `/shares/u!${codificado}/driveItem?$select=name,folder,parentReference`
  );
  if (!item.folder) throw new Error('El enlace de SharePoint no es de una carpeta.');
  const padre = item.parentReference.path?.split('root:')[1] ?? '';
  // La raíz de la biblioteca no tiene padre.
  const segmentos = item.parentReference.path ? [...partirRuta(decodeURIComponent(padre)), item.name] : [];
  return { drive: item.parentReference.driveId, segmentos };
}

/** Biblioteca y ruta de la carpeta del enlace; verifica que exista. */
export async function resolverCarpeta(enlace: string): Promise<CarpetaBase> {
  const guardada = cacheCarpetas.get(enlace);
  if (guardada) return guardada;

  let ruta: ReturnType<typeof rutaDesdeEnlace>;
  try {
    ruta = rutaDesdeEnlace(enlace);
  } catch {
    throw new Error(`El enlace de la carpeta de SharePoint no es válido: ${enlace}`);
  }
  const carpeta = ruta ? await resolverPorRuta(ruta.host, ruta.ruta) : await resolverPorVinculo(enlace);
  try {
    await graph(
      carpeta.segmentos.length
        ? `/drives/${carpeta.drive}/root:/${rutaGraph(carpeta.segmentos)}?$select=id`
        : `/drives/${carpeta.drive}/root?$select=id`
    );
  } catch (e) {
    if (e instanceof ErrorGraph && e.status === 404) {
      throw new Error(`No existe la carpeta «${carpeta.segmentos.join('/')}» en SharePoint.`);
    }
    throw e;
  }
  cacheCarpetas.set(enlace, carpeta);
  return carpeta;
}

/** Crea las carpetas que falten de `segmentos` (p. ej. `['Auditorías', '2026', 'Noviembre']`). */
async function asegurarCarpetas(drive: string, segmentos: string[]): Promise<void> {
  for (let i = 0; i < segmentos.length; i += 1) {
    const actual = segmentos.slice(0, i + 1);
    try {
      await graph(`/drives/${drive}/root:/${rutaGraph(actual)}?$select=id`);
      continue;
    } catch (e) {
      if (!(e instanceof ErrorGraph) || e.status !== 404) throw e;
    }
    const padre = segmentos.slice(0, i);
    try {
      await graph(padre.length ? `/drives/${drive}/root:/${rutaGraph(padre)}:/children` : `/drives/${drive}/root/children`, {
        method: 'POST',
        body: { name: segmentos[i], folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
      });
    } catch (e) {
      // Otro pedido la creó en el medio.
      if (!(e instanceof ErrorGraph) || e.status !== 409) throw e;
    }
  }
}

/**
 * Sube `contenido` a `<carpeta del enlace>/<subcarpetas>/nombre` creando las subcarpetas que falten.
 * Si ya existe un archivo con ese nombre lo reemplaza: volver a generar el informe del día lo corrige
 * en vez de duplicarlo.
 */
export async function subirArchivoSharepoint(
  enlaceCarpeta: string,
  subcarpetas: string[],
  nombre: string,
  contenido: Uint8Array,
  contentType: string
): Promise<ArchivoSubido> {
  const base = await resolverCarpeta(enlaceCarpeta);
  const drive = base.drive;
  const segmentos = [...base.segmentos, ...subcarpetas.map((s) => s.trim()).filter(Boolean)];
  await asegurarCarpetas(drive, segmentos);
  const ruta = rutaGraph([...segmentos, nombre]);

  let item: { id: string; webUrl: string; name: string };
  if (contenido.byteLength <= LIMITE_PUT_SIMPLE) {
    item = await graph(`/drives/${drive}/root:/${ruta}:/content?@microsoft.graph.conflictBehavior=replace`, {
      method: 'PUT',
      body: contenido,
      headers: { 'Content-Type': contentType },
    });
  } else {
    const sesion = await graph<{ uploadUrl: string }>(`/drives/${drive}/root:/${ruta}:/createUploadSession`, {
      method: 'POST',
      body: { item: { '@microsoft.graph.conflictBehavior': 'replace' } },
    });
    let res: Response | null = null;
    for (let desde = 0; desde < contenido.byteLength; desde += FRAGMENTO) {
      const parte = contenido.subarray(desde, Math.min(desde + FRAGMENTO, contenido.byteLength));
      // La URL de la sesión ya va firmada: no lleva token.
      res = await fetch(sesion.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(parte.byteLength),
          'Content-Range': `bytes ${desde}-${desde + parte.byteLength - 1}/${contenido.byteLength}`,
        },
        body: parte as BodyInit,
      });
      if (!res.ok && res.status !== 202) {
        throw new ErrorGraph(`Falló la carga del archivo (${res.status}): ${await res.text()}`, res.status);
      }
    }
    item = (await res!.json()) as typeof item;
  }

  return { id: item.id, webUrl: item.webUrl, nombre: item.name, ruta: [...segmentos, nombre].join('/') };
}
