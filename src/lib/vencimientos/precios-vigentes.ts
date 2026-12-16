/**
 * PVP de las líneas de vencimientos, corrigiendo códigos de producto viejos.
 *
 * El precio es el de la última lista de plexdr (`productoscostos.PrecioAlfabeta`) del código
 * cargado en la línea. Algunas líneas quedaron con un código viejo del mismo producto cuya
 * última lista es de hace años (p. ej. Capilatis 2053900054: lista de 2013 a $46,50, cuando el
 * código vigente con el mismo código de barras vale $14.400). Si la lista del código tiene más
 * de `MESES_LISTA_VIGENTE` meses o no existe, se usa la del código vigente que comparte el
 * código de barras (lista más reciente). Si no hay ninguno vigente, queda el precio viejo.
 */

import { getUltimaListaPlexdr } from '@/lib/legacy-db/plexdr-precios';
import { getIdsPorCodebarsOnze, normalizarCodebar } from '@/lib/legacy-db/onze-medicamentos';
import { fechaHoyArgentinaYmd, ymdAddDays } from '@/lib/utils';

export const MESES_LISTA_VIGENTE = 6;

type LineaPrecio = { producto_id_sistema: number | string; codigo_barras?: string | null };

export async function cargarPreciosVigentes(
  lineas: LineaPrecio[]
): Promise<(linea: LineaPrecio) => number | null> {
  return (await cargarPreciosVigentesConCodigo(lineas)).precio;
}

/**
 * Igual que `cargarPreciosVigentes`, pero además dice de qué código de producto sale el precio
 * de cada línea (el propio o el vigente que comparte el código de barras). Sirve para buscar el
 * precio histórico de ese mismo código en otra fecha.
 */
export async function cargarPreciosVigentesConCodigo(lineas: LineaPrecio[]): Promise<{
  precio: (linea: LineaPrecio) => number | null;
  codigoPrecio: (linea: LineaPrecio) => string;
}> {
  const corte = ymdAddDays(fechaHoyArgentinaYmd(), -Math.round(MESES_LISTA_VIGENTE * 30.5));
  const key = (id: number | string) => String(Math.trunc(Number(id)));

  const { listas } = await getUltimaListaPlexdr(lineas.map((l) => l.producto_id_sistema));
  const esVigente = (id: number | string) => {
    const l = listas.get(key(id));
    return l != null && l.precio != null && l.fecha >= corte;
  };

  // Códigos de barras de las líneas con precio viejo o sin precio.
  const codebarsViejos = Array.from(
    new Set(
      lineas
        .filter((l) => !esVigente(l.producto_id_sistema) && String(l.codigo_barras ?? '').trim())
        .map((l) => String(l.codigo_barras).trim())
    )
  );

  /** codebar normalizado → precio y código del producto vigente. */
  const reemplazo = new Map<string, number>();
  const reemplazoId = new Map<string, string>();
  if (codebarsViejos.length > 0) {
    const idsPorCodebar = await getIdsPorCodebarsOnze(codebarsViejos);
    const otros = Array.from(new Set(Array.from(idsPorCodebar.values()).flat()));
    const { listas: listasOtros } = await getUltimaListaPlexdr(otros);
    for (const [cb, ids] of idsPorCodebar) {
      let mejor: { fecha: string; id: number; precio: number } | null = null;
      for (const id of ids) {
        const l = listasOtros.get(key(id));
        if (!l || l.precio == null || l.fecha < corte) continue;
        if (!mejor || l.fecha > mejor.fecha || (l.fecha === mejor.fecha && id > mejor.id)) {
          mejor = { fecha: l.fecha, id, precio: l.precio };
        }
      }
      if (mejor) {
        reemplazo.set(cb, mejor.precio);
        reemplazoId.set(cb, key(mejor.id));
      }
    }
  }

  const cbDe = (linea: LineaPrecio) => {
    const cb = String(linea.codigo_barras ?? '').trim();
    return cb ? normalizarCodebar(cb) : '';
  };

  return {
    precio: (linea) => {
      if (esVigente(linea.producto_id_sistema)) {
        return listas.get(key(linea.producto_id_sistema))?.precio ?? null;
      }
      const cb = cbDe(linea);
      const alt = cb ? reemplazo.get(cb) : undefined;
      return alt ?? listas.get(key(linea.producto_id_sistema))?.precio ?? null;
    },
    codigoPrecio: (linea) => {
      if (esVigente(linea.producto_id_sistema)) return key(linea.producto_id_sistema);
      const cb = cbDe(linea);
      return (cb ? reemplazoId.get(cb) : undefined) ?? key(linea.producto_id_sistema);
    },
  };
}
