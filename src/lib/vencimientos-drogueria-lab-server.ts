/**
 * Parte de `vencimientos-drogueria-lab` que consulta bases externas (onze_center).
 *
 * Va en un archivo aparte porque el módulo principal exporta helpers de etiquetas que usan
 * componentes cliente: si desde ahí se llega a `mysql2`, el bundle del browser no compila.
 */

import { getFichasMedicamento } from '@/lib/legacy-db/onze-medicamentos';
import { getNombresPsicofarmacosOnze } from '@/lib/legacy-db/onze-catalogos';
import { query } from '@/lib/db/app-db';
import {
  guardarMetaMedicamento,
  type DrogueriaLaboratorioRow,
  type MedicamentoDrogueriaMeta,
} from '@/lib/vencimientos-drogueria-lab';

export async function cargarMedicamentoMetaPorProducto(
  productoIds: string[]
): Promise<Map<string, MedicamentoDrogueriaMeta>> {
  const ids = Array.from(new Set(productoIds.map((id) => String(id).trim()).filter(Boolean)));
  const out = new Map<string, MedicamentoDrogueriaMeta>();
  if (ids.length === 0) return out;

  const chunkSize = 400;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const lote = ids.slice(i, i + chunkSize);
    const codplexNums = Array.from(
      new Set(
        lote
          .map((id) => Number(id))
          .filter((n) => Number.isFinite(n))
      )
    );
    if (codplexNums.length === 0) continue;

    const { fichas } = await getFichasMedicamento(codplexNums);
    for (const [codplex, f] of fichas) {
      guardarMetaMedicamento(out, codplex, {
        codlab: f.codlab,
        idpsicofarmaco: f.idpsicofarmaco,
      });
    }
  }
  return out;
}

/** `codplex` → `idsubrubro` (tabla medicamentos). */
export async function cargarIdSubrubroPorProducto(
  productoIds: string[]
): Promise<Map<string, number | null>> {
  const ids = Array.from(new Set(productoIds.map((id) => String(id).trim()).filter(Boolean)));
  const out = new Map<string, number | null>();
  if (ids.length === 0) return out;

  const chunkSize = 400;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const lote = ids.slice(i, i + chunkSize);
    const codplexNums = Array.from(
      new Set(
        lote
          .map((id) => Number(id))
          .filter((n) => Number.isFinite(n))
      )
    );
    if (codplexNums.length === 0) continue;

    const { fichas } = await getFichasMedicamento(codplexNums);
    for (const [codplex, f] of fichas) {
      out.set(codplex, f.idsubrubro);
      const num = Number(codplex);
      if (Number.isFinite(num)) out.set(String(num), f.idsubrubro);
    }
  }
  return out;
}

/** `IDPsicofarmaco` → nombre, desde onze_center. */
export async function cargarNombresPsicofarmacos(): Promise<Map<string, string>> {
  return getNombresPsicofarmacosOnze();
}

/**
 * Carga el set de productos trazables (tabla `trazables.idproducto`).
 * Si la tabla no existe o falla, devuelve set vacío.
 */
export async function cargarIdsTrazables(): Promise<Set<number>> {
  const out = new Set<number>();
  try {
    const rows = await query<{ idproducto: number }>('select idproducto from trazables');
    for (const row of rows) {
      const id = Number(row.idproducto);
      if (Number.isFinite(id) && id > 0) out.add(id);
    }
  } catch (e) {
    console.warn('cargarIdsTrazables:', e instanceof Error ? e.message : e);
  }
  return out;
}

export async function cargarMapaDrogueriaPorCodlab() {
  const rows = await query<DrogueriaLaboratorioRow>(
    'select drogueria, laboratorio, codlab from vencimientos_drogueria_laboratorio order by drogueria, laboratorio'
  );
  const porCodlab = new Map<number, DrogueriaLaboratorioRow>();
  const droguerias = new Set<string>();

  for (const r of rows) {
    const codlab = Number(r.codlab);
    if (!Number.isFinite(codlab)) continue;
    porCodlab.set(codlab, {
      drogueria: String(r.drogueria ?? '').trim(),
      laboratorio: String(r.laboratorio ?? '').trim(),
      codlab,
    });
    if (r.drogueria) droguerias.add(String(r.drogueria).trim());
  }

  return {
    porCodlab,
    droguerias: Array.from(droguerias).sort((a, b) => a.localeCompare(b, 'es')),
  };
}
