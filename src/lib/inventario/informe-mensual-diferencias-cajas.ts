import { query } from '@/lib/db/app-db';
import {
  costosMedicamentosPorCodplex,
  rangoMesCalendarioYm,
} from '@/lib/inventario/informe-mensual-metricas';
import {
  normalizarDiferenciasValorAgregado,
  type DiferenciasValorAgregado,
} from '@/lib/inventario/informe-mensual-diferencias-valor';
import { cajasEquivalentes, valorDiferencia } from '@/lib/inventario/diferencia-valorizada';
import {
  cargarControlesCerradosDelMes,
  recorrerDetallesConDiferencia,
} from '@/lib/inventario/detalle-diferencias-mes';
import { getUnidadesPorCajaOnze } from '@/lib/legacy-db/onze-medicamentos';
import {
  excluidoDeMetricasDiferencias,
  productosExcluidosDeMetricasDiferencias,
} from '@/lib/inventario/exclusion-metricas-diferencias';
import { esSucursalVisibleEnLogin } from '@/lib/sucursales/login-sucursales';
import { rangoFechasArgentinaIso } from '@/lib/utils';

const CHUNK = 1000;

export type SignoDiferenciaCajas = 'todas' | 'positiva' | 'negativa';

export type DiferenciaCajasValorFila = {
  detalle_id: string;
  control_id: string;
  sucursal_id: number;
  sucursal_nombre: string;
  producto_id_sistema: string;
  codigo_barras: string | null;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  diff_cajas: number;
  costo_caja: number;
  valor_diferencia: number;
  fecha_fin_control: string | null;
  tipo_control: string | null;
};

export type DiferenciaCajasValorTotales = {
  lineas: number;
  diff_cajas: number;
  valor_positivo: number;
  valor_negativo: number;
  valor_neto: number;
};

function vacioTotales(): DiferenciaCajasValorTotales {
  return { lineas: 0, diff_cajas: 0, valor_positivo: 0, valor_negativo: 0, valor_neto: 0 };
}

function vacioAgregado(): DiferenciasValorAgregado {
  return { lineas_con_diferencia: 0, valor_positivo: 0, valor_negativo: 0, valor_neto: 0 };
}

function acumularAgregado(bucket: DiferenciasValorAgregado, valor: number) {
  if (!Number.isFinite(valor) || valor === 0) return;
  bucket.lineas_con_diferencia += 1;
  if (valor > 0) bucket.valor_positivo += valor;
  else bucket.valor_negativo += Math.abs(valor);
}

function cerrarAgregado(bucket: DiferenciasValorAgregado): DiferenciasValorAgregado {
  return normalizarDiferenciasValorAgregado(bucket);
}

function acumularTotales(t: DiferenciaCajasValorTotales, diffCajas: number, valor: number) {
  if (!Number.isFinite(valor) || valor === 0) return;
  t.lineas += 1;
  t.diff_cajas += diffCajas;
  if (valor > 0) t.valor_positivo += valor;
  else t.valor_negativo += Math.abs(valor);
}

function cerrarTotales(t: DiferenciaCajasValorTotales): DiferenciaCajasValorTotales {
  return { ...t, valor_neto: t.valor_positivo - t.valor_negativo };
}

function pasaFiltroSigno(diffTotal: number, signo: SignoDiferenciaCajas): boolean {
  if (signo === 'positiva') return diffTotal > 0;
  if (signo === 'negativa') return diffTotal < 0;
  return true;
}

/**
 * Líneas de `controles_inventario_detalle` con diferencia de stock.
 *
 * `diff_cajas` son las cajas enteras; el **valor** además suma las unidades sueltas como
 * fracción de caja (`medicamentos.Unidades`), para que los fraccionados no queden sin valorizar.
 */
export async function cargarDetalleDiferenciasCajasValor(
  year: number,
  month1_12: number,
  opts?: { sucursalId?: number | null; signo?: SignoDiferenciaCajas }
): Promise<{ filas: DiferenciaCajasValorFila[]; totales: DiferenciaCajasValorTotales }> {
  const signo = opts?.signo ?? 'todas';
  const sucursalId =
    opts?.sucursalId != null && Number.isFinite(opts.sucursalId) ? opts.sucursalId : null;

  const { fecha_inicio, fecha_fin } = rangoMesCalendarioYm(year, month1_12);
  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(fecha_inicio, fecha_fin);

  const filas: DiferenciaCajasValorFila[] = [];
  const totales = vacioTotales();
  const excluidos = await productosExcluidosDeMetricasDiferencias();

  const params: unknown[] = [desdeIso, hastaIso];
  let filtroSucursal = '';
  if (sucursalId != null) {
    params.push(sucursalId);
    filtroSucursal = `and c.sucursal_id = $${params.length}`;
  }

  let todas: Record<string, unknown>[] = [];
  try {
    todas = await query(
      `select d.id, d.producto_id_sistema, d.codigo_barras, d.descripcion, d.presentacion,
              d.laboratorio, d.stock_sist_cajas, d.stock_sist_unidades, d.stock_real_cajas,
              d.stock_real_unidades,
              json_build_object(
                'id', c.id,
                'sucursal_id', c.sucursal_id,
                'tipo', c.tipo,
                'estado', c.estado,
                'fecha_fin', c.fecha_fin,
                'sucursales', (select json_build_object('nombrefantasia', s.nombrefantasia)
                                 from sucursales s where s.sucursal = c.sucursal_id)
              ) as controles_inventario
         from controles_inventario_detalle d
         join controles_inventario c on c.id = d.control_id
        where c.estado = 'cerrado'
          and d.con_diferencias = 1
          -- Diferencias marcadas como no imputables a la sucursal (ver migración 044).
          and d.excluida_metricas = false
          and c.fecha_fin >= $1
          and c.fecha_fin <= $2
          ${filtroSucursal}
        order by d.id`,
      params
    );
  } catch (e) {
    console.error('cargarDetalleDiferenciasCajasValor:', e instanceof Error ? e.message : String(e));
  }

  for (let offset = 0; offset < todas.length; offset += CHUNK) {
    const batch = todas.slice(offset, offset + CHUNK);

    const productoIds = batch
      .map((r) => String((r as { producto_id_sistema?: string }).producto_id_sistema ?? '').trim())
      .filter(Boolean);
    const [costos, unidadesPorCaja] = await Promise.all([
      costosMedicamentosPorCodplex(productoIds),
      getUnidadesPorCajaOnze(productoIds),
    ]);

    for (const row of batch) {
      const r = row as {
        id?: string;
        producto_id_sistema?: string;
        codigo_barras?: string | null;
        descripcion?: string | null;
        presentacion?: string | null;
        laboratorio?: string | null;
        stock_sist_cajas?: number | string | null;
        stock_sist_unidades?: number | string | null;
        stock_real_cajas?: number | string | null;
        stock_real_unidades?: number | string | null;
        controles_inventario?: {
          id?: string;
          sucursal_id?: number;
          tipo?: string | null;
          fecha_fin?: string | null;
          sucursales?: { nombrefantasia?: string | null } | null;
        } | null;
      };

      const sid = Number(r.controles_inventario?.sucursal_id);
      if (!Number.isFinite(sid) || !esSucursalVisibleEnLogin(sid)) continue;

      const diffCajas = Number(r.stock_real_cajas ?? 0) - Number(r.stock_sist_cajas ?? 0);
      const diffUnidades =
        Number(r.stock_real_unidades ?? 0) - Number(r.stock_sist_unidades ?? 0);
      if (!Number.isFinite(diffCajas) || !Number.isFinite(diffUnidades)) continue;
      if (diffCajas === 0 && diffUnidades === 0) continue;

      const pid = String(r.producto_id_sistema ?? '').trim();
      if (excluidoDeMetricasDiferencias(excluidos, pid)) continue;
      const upc = unidadesPorCaja.get(pid);
      if (!pasaFiltroSigno(cajasEquivalentes(diffCajas, diffUnidades, upc), signo)) continue;

      const costo = costos.get(pid) ?? 0;
      const valor = valorDiferencia(diffCajas, diffUnidades, upc, costo);

      acumularTotales(totales, diffCajas, valor);

      filas.push({
        detalle_id: String(r.id ?? ''),
        control_id: String(r.controles_inventario?.id ?? ''),
        sucursal_id: sid,
        sucursal_nombre:
          String(r.controles_inventario?.sucursales?.nombrefantasia ?? '').trim() ||
          `Sucursal ${sid}`,
        producto_id_sistema: pid,
        codigo_barras: r.codigo_barras ?? null,
        descripcion: String(r.descripcion ?? '').trim() || pid,
        presentacion: r.presentacion ?? null,
        laboratorio: r.laboratorio ?? null,
        diff_cajas: diffCajas,
        costo_caja: costo,
        valor_diferencia: valor,
        fecha_fin_control: r.controles_inventario?.fecha_fin ?? null,
        tipo_control: r.controles_inventario?.tipo ?? null,
      });
    }
  }

  filas.sort(
    (a, b) =>
      Math.abs(b.valor_diferencia) - Math.abs(a.valor_diferencia) ||
      a.sucursal_nombre.localeCompare(b.sucursal_nombre, 'es', { sensitivity: 'base' }) ||
      a.descripcion.localeCompare(b.descripcion, 'es', { sensitivity: 'base' })
  );

  return { filas, totales: cerrarTotales(totales) };
}

/**
 * Diferencias del mes agregadas por sucursal (para gráficos y KPI del informe mensual).
 *
 * Los montos salen de la valorización guardada en cada control al cerrarlo, igual que KPIs
 * mensuales y el tablero (costo del momento del conteo), para que los tres coincidan. El detalle
 * se recorre igual para contar las líneas y para valorizar, con el costo actual, los controles
 * que no tienen la valorización guardada.
 */
export async function cargarDiferenciasCajasValorPorSucursal(
  year: number,
  month1_12: number
): Promise<Map<number, DiferenciasValorAgregado>> {
  const porSucursal = new Map<number, DiferenciasValorAgregado>();

  const [controles, excluidos] = await Promise.all([
    cargarControlesCerradosDelMes(year, month1_12),
    productosExcluidosDeMetricasDiferencias(),
  ]);
  if (controles.length === 0) return porSucursal;
  /** Por control: líneas con diferencia y montos con el costo actual. */
  const vivo = new Map<string, DiferenciasValorAgregado>();

  type Fila = {
    control_id: string;
    producto_id_sistema?: string;
    stock_sist_cajas?: number | string | null;
    stock_sist_unidades?: number | string | null;
    stock_real_cajas?: number | string | null;
    stock_real_unidades?: number | string | null;
  };

  await recorrerDetallesConDiferencia<Fila>(
    controles.map((c) => c.id),
    'control_id, producto_id_sistema, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades',
    async (batch) => {
      const productoIds = batch
        .map((r) => String(r.producto_id_sistema ?? '').trim())
        .filter(Boolean);
      const [costos, unidadesPorCaja] = await Promise.all([
        costosMedicamentosPorCodplex(productoIds),
        getUnidadesPorCajaOnze(productoIds),
      ]);

      for (const r of batch) {
        const diffCajas = Number(r.stock_real_cajas ?? 0) - Number(r.stock_sist_cajas ?? 0);
        const diffUnidades =
          Number(r.stock_real_unidades ?? 0) - Number(r.stock_sist_unidades ?? 0);
        if (diffCajas === 0 && diffUnidades === 0) continue;

        const pid = String(r.producto_id_sistema ?? '').trim();
        if (excluidoDeMetricasDiferencias(excluidos, pid)) continue;
        const valor = valorDiferencia(
          diffCajas,
          diffUnidades,
          unidadesPorCaja.get(pid),
          costos.get(pid) ?? 0
        );

        const prev = vivo.get(r.control_id) ?? vacioAgregado();
        acumularAgregado(prev, valor);
        vivo.set(r.control_id, prev);
      }
    },
    'cargarDiferenciasCajasValorPorSucursal'
  );

  for (const c of controles) {
    const v = vivo.get(c.id) ?? vacioAgregado();
    const guardado = Boolean(c.valorizado_at);
    const positivo = guardado ? c.dif_positiva_costo : v.valor_positivo;
    const negativo = guardado ? c.dif_negativa_costo : v.valor_negativo;
    if (v.lineas_con_diferencia === 0 && positivo === 0 && negativo === 0) continue;
    const prev = porSucursal.get(c.sucursal_id) ?? vacioAgregado();
    prev.lineas_con_diferencia += v.lineas_con_diferencia;
    prev.valor_positivo += positivo;
    prev.valor_negativo += negativo;
    porSucursal.set(c.sucursal_id, prev);
  }

  // Neto canónico = positivo − negativo.
  for (const [sid, agg] of porSucursal) {
    porSucursal.set(sid, cerrarAgregado(agg));
  }

  return porSucursal;
}
