import { execute, query, queryOne } from '@/lib/db/app-db';
import type { PadronProductoFicha } from '@/lib/padron-productos-lookup';
import {
  esCategoriaMacro,
  esCategoriaMacroSinPadron,
  sqlFiltroMacro,
  type CategoriaMacroInventarioDiario,
} from '@/lib/inventario/categoria-macro';
import { leerVueltasPsicosSucursal } from '@/lib/inventario/vueltas-psicos-sucursal';
import { filtrarIdsSinConflictoMacroPadron } from '@/lib/padron-productos-lookup';
import { baseRequiereFiltroMacroPadron } from '@/lib/inventario/macro-base-legacy';
import type { UbicacionDrogueria } from '@/lib/inventario/ubicacion-drogueria';

export type { UbicacionDrogueria } from '@/lib/inventario/ubicacion-drogueria';
export { formatearUbicacionDrogueria } from '@/lib/inventario/ubicacion-drogueria';

export const TABLA_BASE_PRODUCTOS_DROGUERIA = 'base_productos_drogueria';

export type BaseProductoDrogueriaRow = {
  idproducto: number;
  categoriamacro: string | null;
  sector: number | null;
  modulo: string | null;
  fila: number | null;
  posicion: number | null;
  producto: string | null;
  presentacion: string | null;
  orden: number | null;
  trimestre: string;
  vecesinventariado: number;
  fechainicio: string;
  fechafin: string;
};

export async function obtenerTrimestreVigenteDrogueria(
  hoyYmd: string,
  categoriaMacro?: string | null
): Promise<{ trimestre: string; fechainicio: string; fechafin: string } | null> {
  const conMacro = Boolean(categoriaMacro && !esCategoriaMacroSinPadron(categoriaMacro));
  let row: { trimestre: string; fechainicio: string; fechafin: string } | null;
  try {
    row = await queryOne(
      `select trimestre, fechainicio, fechafin
         from base_productos_drogueria
        where fechainicio <= $1 and fechafin >= $1 ${conMacro ? 'and categoriamacro ilike $2' : ''}
        limit 1`,
      conMacro ? [hoyYmd, categoriaMacro] : [hoyYmd]
    );
  } catch (e) {
    console.error('obtenerTrimestreVigenteDrogueria:', e instanceof Error ? e.message : e);
    return null;
  }
  const trimestre = String(row?.trimestre ?? '').trim();
  if (!trimestre) return null;
  return {
    trimestre,
    fechainicio: String(row?.fechainicio ?? '').trim(),
    fechafin: String(row?.fechafin ?? '').trim(),
  };
}

export async function seleccionarIdsInventarioDiarioDrogueria(
  categoriaMacro: CategoriaMacroInventarioDiario,
  trimestreActual: string,
  objetivo: number,
  idsExcluidos: Set<number>,
  /** Si se pasa, marca si algún pendiente quedó afuera por estar en otro inventario abierto. */
  stats?: { enOtroAbierto: boolean }
): Promise<number[]> {
  if (objetivo <= 0) return [];

  const seleccionados: number[] = [];
  const vistos = new Set<number>();

  if (categoriaMacro === 'PSICOTROPICOS') {
    const vueltasMax = await leerVueltasPsicosSucursal(13);

    const rows = await query<{ idproducto: number; vecesinventariado: number }>(
      `select idproducto, vecesinventariado
         from base_productos_drogueria
        where categoriamacro ilike $1 and trimestre = $2 and vecesinventariado < $3
        order by vecesinventariado, sector, modulo, fila, posicion, orden`,
      [categoriaMacro, trimestreActual, vueltasMax]
    );
    const niveles = Array.from(new Set(rows.map((row) => Number(row.vecesinventariado) || 0)));

    for (const nivel of niveles) {
      const candidatos: number[] = [];
      for (const row of rows) {
        if (Number(row.vecesinventariado) !== nivel) continue;
        const id = Number(row.idproducto);
        if (!Number.isFinite(id) || vistos.has(id)) continue;
        if (idsExcluidos.has(id)) {
          if (stats) stats.enOtroAbierto = true;
          continue;
        }
        vistos.add(id);
        candidatos.push(id);
      }
      const validos = baseRequiereFiltroMacroPadron(trimestreActual)
        ? await filtrarIdsSinConflictoMacroPadron(candidatos, 'PSICOTROPICOS')
        : candidatos;

      for (const id of validos) {
        seleccionados.push(id);
        if (seleccionados.length === objetivo) return seleccionados;
      }
    }
    return seleccionados;
  }

  let offset = 0;
  const fetchSize = 200;
  const filtroMacro = sqlFiltroMacro(categoriaMacro, '$2');

  while (seleccionados.length < objetivo) {
    const baseRows = await query<{ idproducto: number }>(
      `select idproducto
         from base_productos_drogueria
        where trimestre = $1 and vecesinventariado = 0 and ${filtroMacro.sql}
        order by sector, modulo, fila, posicion, orden
        limit $3 offset $4`,
      [trimestreActual, filtroMacro.valor, fetchSize, offset]
    );
    if (baseRows.length === 0) break;

    const candidatos: number[] = [];
    for (const r of baseRows) {
      const id = Number(r.idproducto);
      if (!Number.isFinite(id) || vistos.has(id)) continue;
      if (idsExcluidos.has(id)) {
        if (stats) stats.enOtroAbierto = true;
        continue;
      }
      vistos.add(id);
      candidatos.push(id);
    }

    const validos =
      baseRequiereFiltroMacroPadron(trimestreActual) && esCategoriaMacro(categoriaMacro)
        ? await filtrarIdsSinConflictoMacroPadron(candidatos, categoriaMacro)
        : candidatos;

    for (const id of validos) {
      seleccionados.push(id);
      if (seleccionados.length === objetivo) break;
    }

    offset += baseRows.length;
  }

  return seleccionados;
}

export async function getUbicacionesDrogueriaPorIds(
  ids: number[],
  trimestre?: string | null
): Promise<Map<number, UbicacionDrogueria & { producto?: string | null; presentacion?: string | null }>> {
  const out = new Map<
    number,
    UbicacionDrogueria & { producto?: string | null; presentacion?: string | null }
  >();
  const unicos = Array.from(new Set(ids.filter((n) => Number.isFinite(n) && n > 0)));
  if (unicos.length === 0) return out;

  let data: Array<{
    idproducto: number;
    sector: number | null;
    modulo: string | null;
    fila: number | null;
    posicion: number | null;
    producto: string | null;
    presentacion: string | null;
  }>;
  try {
    data = await query(
      `select idproducto, sector, modulo, fila, posicion, producto, presentacion
         from base_productos_drogueria
        where idproducto = any($1::bigint[]) ${trimestre ? 'and trimestre = $2' : ''}`,
      trimestre ? [unicos, trimestre] : [unicos]
    );
  } catch (e) {
    console.warn('getUbicacionesDrogueriaPorIds:', e instanceof Error ? e.message : e);
    return out;
  }

  for (const row of data) {
    const id = Number(row.idproducto);
    if (!Number.isFinite(id) || out.has(id)) continue;
    out.set(id, {
      sector: row.sector ?? null,
      modulo: row.modulo ?? null,
      fila: row.fila ?? null,
      posicion: row.posicion ?? null,
      producto: row.producto ?? null,
      presentacion: row.presentacion ?? null,
    });
  }

  return out;
}

/** Completa sector/módulo/fila/posición (y nombre) desde el padrón trimestral vigente. */
export async function enriquecerFichaConUbicacionDrogueria(
  ficha: PadronProductoFicha,
  hoyYmd?: string
): Promise<PadronProductoFicha> {
  const id = Number(ficha.producto_id_sistema);
  if (!Number.isFinite(id)) return ficha;

  const hoy =
    hoyYmd ??
    new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  const vigente = await obtenerTrimestreVigenteDrogueria(hoy);
  const map = await getUbicacionesDrogueriaPorIds([id], vigente?.trimestre ?? null);
  const ub = map.get(id);
  if (!ub) return ficha;

  return {
    ...ficha,
    descripcion: String(ub.producto ?? '').trim() || ficha.descripcion,
    presentacion:
      ub.presentacion != null && String(ub.presentacion).trim() !== ''
        ? String(ub.presentacion)
        : ficha.presentacion,
    sector: ub.sector,
    modulo: ub.modulo,
    fila: ub.fila,
    posicion: ub.posicion,
  };
}

export async function getFichasDesdeBaseProductosDrogueria(
  ids: number[],
  trimestre?: string | null
): Promise<PadronProductoFicha[]> {
  const ubicaciones = await getUbicacionesDrogueriaPorIds(ids, trimestre);
  const { getFichasDesdeProductosQuantio } = await import('@/lib/quantio-productos-lookup');
  const quantio = await getFichasDesdeProductosQuantio(ids);
  const quantioPorId = new Map(quantio.map((f) => [Number(f.producto_id_sistema), f]));

  return ids.flatMap((id) => {
    if (!Number.isFinite(id) || id <= 0) return [];
    const ub = ubicaciones.get(id);
    const q = quantioPorId.get(id);
    const descripcion =
      String(ub?.producto ?? '').trim() ||
      q?.descripcion ||
      `Producto ${id}`;
    const presentacion =
      ub?.presentacion != null && String(ub.presentacion).trim() !== ''
        ? String(ub.presentacion)
        : q?.presentacion ?? null;

    return [
      {
        producto_id_sistema: String(id),
        codigo_barras: q?.codigo_barras ?? null,
        troquel: q?.troquel ?? null,
        descripcion,
        presentacion,
        laboratorio: q?.laboratorio ?? null,
        cat_macro: null,
        fraccionable: q?.fraccionable,
        refrigerado: q?.refrigerado,
        codigos_secundarios: q?.codigos_secundarios ?? [],
        sector: ub?.sector ?? null,
        modulo: ub?.modulo ?? null,
        fila: ub?.fila ?? null,
        posicion: ub?.posicion ?? null,
      },
    ];
  });
}

/** Incrementa vecesinventariado en base_productos_drogueria. */
export async function incrementarVecesInventariadoDrogueria(
  trimestre: string,
  idProductos: number[]
): Promise<void> {
  const unicos = Array.from(new Set(idProductos.filter((n) => Number.isFinite(n) && n > 0)));
  if (unicos.length === 0) return;
  try {
    // Un solo update atómico (antes: leer y escribir producto por producto).
    await execute(
      `update base_productos_drogueria
          set vecesinventariado = vecesinventariado + 1
        where trimestre = $1 and idproducto = any($2::bigint[])`,
      [trimestre, unicos]
    );
  } catch (e) {
    console.warn('incrementarVecesInventariadoDrogueria:', e instanceof Error ? e.message : e);
  }
}

export async function sumarVecesInventariadoPsicotropicosDrogueria(
  trimestreDb: string
): Promise<{ cantidadProductos: number; sumaVecesInventariado: number }> {
  try {
    const fila = await queryOne<{ cantidad: number; suma: number }>(
      `select count(*) as cantidad, coalesce(sum(greatest(vecesinventariado, 0)), 0) as suma
         from base_productos_drogueria
        where trimestre = $1 and categoriamacro ilike 'PSICOTROPICOS'`,
      [trimestreDb]
    );
    return {
      cantidadProductos: Number(fila?.cantidad ?? 0),
      sumaVecesInventariado: Number(fila?.suma ?? 0),
    };
  } catch (e) {
    console.error('sumarVecesInventariadoPsicotropicosDrogueria:', e instanceof Error ? e.message : e);
    return { cantidadProductos: 0, sumaVecesInventariado: 0 };
  }
}

export async function obtenerProgresoPorMacroDrogueria(
  trimestreDb: string,
  vueltasPsicos: number
): Promise<
  Array<{
    macro: 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS';
    total: number;
    inventariados: number;
    pendientes: number;
    porcentaje: number;
  }>
> {
  const { calcularProgresoPsicotropicos } = await import(
    '@/lib/inventario/vueltas-psicos-sucursal'
  );
  const macros = ['FARMA', 'BIENESTAR', 'PSICOTROPICOS'] as const;
  const porMacro = [];

  for (const macro of macros) {
    if (macro === 'PSICOTROPICOS') {
      const { cantidadProductos, sumaVecesInventariado } =
        await sumarVecesInventariadoPsicotropicosDrogueria(trimestreDb);
      const psico = calcularProgresoPsicotropicos(
        cantidadProductos,
        sumaVecesInventariado,
        vueltasPsicos
      );
      porMacro.push({ macro, ...psico });
      continue;
    }

    let fila: { total: number; inventariados: number } | null;
    try {
      fila = await queryOne(
        `select count(*) as total, count(*) filter (where vecesinventariado > 0) as inventariados
           from base_productos_drogueria
          where trimestre = $1 and categoriamacro ilike $2`,
        [trimestreDb, macro]
      );
    } catch {
      continue;
    }

    const t = Number(fila?.total ?? 0);
    const inv = Number(fila?.inventariados ?? 0);
    porMacro.push({
      macro,
      total: t,
      inventariados: inv,
      pendientes: Math.max(0, t - inv),
      porcentaje: t > 0 ? Math.round((inv / t) * 100) : 0,
    });
  }

  return porMacro;
}
