import type { SupabaseClient } from '@supabase/supabase-js';
import { getPadronPorProductos } from '@/lib/padron-final-db';
import { getPreciosAlfabetaPlexdrPorFecha } from '@/lib/legacy-db/plexdr-precios';
import { valorDiferencia } from '@/lib/inventario/diferencia-valorizada';
import { getUnidadesPorCajaOnze } from '@/lib/legacy-db/onze-medicamentos';
import { rangoFechasArgentinaIso, ymdDesdeIsoArgentina } from '@/lib/utils';
import { normalizarTextoBusqueda } from '@/lib/text-normalize';
import {
  compararFilasDiferenciasResumen,
  type OrdenColumnaDiferenciasResumen,
  type OrdenDirDiferenciasResumen,
} from '@/lib/inventario/diferencias-resumen-orden';
import { estadoAjusteDiferencia } from '@/lib/inventario/estado-ajuste-diferencia';
import { cargarPeriodosAjustados, periodoYaAjustado } from '@/lib/inventario/periodos-ajustados';
import { esTipoInventarioEditableCerrado, inferirTipoControlInventario } from '@/lib/inventario/tipo-control';

export type {
  OrdenColumnaDiferenciasResumen,
  OrdenDirDiferenciasResumen,
} from '@/lib/inventario/diferencias-resumen-orden';
export {
  parseOrdenColumnaDiferenciasResumen,
  parseOrdenDirDiferenciasResumen,
} from '@/lib/inventario/diferencias-resumen-orden';

export interface DiferenciaResumenFila {
  detalle_id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  stockSistCajas: number;
  stockSistUnidades: number;
  stockRealCajas: number;
  stockRealUnidades: number;
  diffCajas: number;
  diffUnidades: number;
  /**
   * PVP del producto el día del control: última lista de `plexdr.productoscostos.PrecioAlfabeta`
   * con fecha igual o anterior. Así el monto de una diferencia no cambia con cada aumento.
   */
  precio: number | null;
  /** Monto = precio por caja × (diffCajas + diffUnidades / unidades por caja). */
  monto: number | null;
  /** Flag `controles_inventario_detalle.ajustado` (1 = ya ajustado en Plex/sistema). */
  ajustado: boolean;
  operador: string;
  fecha_control: string;
  control_tipo: string | null;
  control_descripcion: string | null;
  control_origen: string | null;
  cat_macro: string | null;
  sucursal_id?: number;
  sucursal_nombre?: string | null;
  /** No cuenta en KPIs ni métricas (marcada a mano: no es responsabilidad de la sucursal). */
  excluida_metricas: boolean;
  excluida_motivo: string | null;
  /** Quien contó: el operador del control. `operador` muestra a quien editó la línea, si la editaron. */
  operador_original: string;
  /** Última corrección de la línea (Revisar diferencias / Resumen). La fecha de conteo no cambia. */
  editado_at: string | null;
  /** Ya se exportó un ajuste que cubre la fecha de cierre de este control (misma sucursal y origen). */
  periodo_ajustado: boolean;
  /**
   * Se puede corregir el conteo: no ajustada y, si no tiene diferencia, que su período todavía no se
   * haya ajustado (después quedaría fuera del ajuste ya cargado).
   */
  editable: boolean;
}

export type FiltroOrigenDiferenciasResumen = 'sucursal' | 'auditoria';
export type FiltroOrigenDiferencias = 'sucursal' | 'auditoria' | 'todos';
export type FiltroEstadoAjusteDiferencias = 'ajustado' | 'pendiente';

export function parseFiltroEstadoAjuste(v: string | null): FiltroEstadoAjusteDiferencias | undefined {
  const o = String(v ?? '').trim().toLowerCase();
  return o === 'ajustado' || o === 'pendiente' ? o : undefined;
}

const TIPOS_CONTROL_AUDITORIA = new Set([
  'auditoria',
  'ocasional_auditoria',
  'auditoria_integral',
  'auditoria_sorpresa',
]);

type ControlMinimo = { origen?: string | null; tipo?: string | null };

/** Diferencias generadas en controles de auditoría (no cuentan en resumen de sucursal). */
export function esDiferenciaDeControlAuditoria(control: ControlMinimo | null | undefined): boolean {
  if (!control) return false;
  const origen = String(control.origen ?? '').trim();
  if (origen === 'Auditoria') return true;
  const tipo = String(control.tipo ?? '').trim().toLowerCase();
  return TIPOS_CONTROL_AUDITORIA.has(tipo);
}

function pasaFiltroOrigen(
  control: ControlMinimo | null | undefined,
  filtro: FiltroOrigenDiferencias
): boolean {
  if (filtro === 'todos') return true;
  const esAud = esDiferenciaDeControlAuditoria(control);
  return filtro === 'auditoria' ? esAud : !esAud;
}

function pasaFiltroMesAnioControl(ymdControl: string, mes?: number, anio?: number): boolean {
  if (!mes && !anio) return true;
  if (!ymdControl || ymdControl.length < 7) return false;
  const [y, m] = ymdControl.split('-').map((n) => parseInt(n, 10));
  if (anio != null && Number.isFinite(anio) && y !== anio) return false;
  if (mes != null && Number.isFinite(mes) && m !== mes) return false;
  return true;
}

export type CargarDiferenciasResumenOpts = {
  consolidado?: boolean;
  sucursalId?: number;
  sucursalFiltro?: number;
  desde: string;
  hasta: string;
  filtroOrigen: FiltroOrigenDiferencias;
  tipoControl?: string;
  busqueda?: string;
  categoriaMacro?: string;
  mesControl?: number;
  anioControl?: number;
  operador?: string;
  /**
   * true (default): solo líneas con diferencia (comportamiento histórico).
   * false: todas las líneas contadas del período (con y sin diferencia).
   */
  soloDiferencias?: boolean;
  /** Solo líneas ya ajustadas o solo pendientes de ajuste (las sin diferencia no entran en ninguno). */
  estadoAjuste?: FiltroEstadoAjusteDiferencias;
  /** @deprecated Preferir ordenColumna/ordenDir. */
  ordenFecha?: 'asc' | 'desc';
  ordenColumna?: OrdenColumnaDiferenciasResumen;
  ordenDir?: OrdenDirDiferenciasResumen;
  page?: number;
  pageSize?: number;
  unpaginated?: boolean;
};

export type CargarDiferenciasResumenResult = {
  data: DiferenciaResumenFila[];
  total: number;
  page: number;
  pageSize: number;
  cat_macros: string[];
  operadores: string[];
  /** Suma de `monto` (precio * diffCajas) de todas las filas filtradas (no solo la página actual). */
  montoTotal: number;
  /** Solo los sobrantes (monto > 0). */
  montoPositivo: number;
  /** Solo los faltantes, en valor absoluto (monto < 0). */
  montoNegativo: number;
};

export async function cargarDiferenciasResumenPeriodo(
  admin: SupabaseClient,
  opts: CargarDiferenciasResumenOpts
): Promise<CargarDiferenciasResumenResult> {
  const {
    consolidado = false,
    sucursalId,
    sucursalFiltro,
    desde,
    hasta,
    filtroOrigen,
    tipoControl = '',
    busqueda,
    categoriaMacro,
    mesControl,
    anioControl,
    operador = '',
    soloDiferencias = true,
    estadoAjuste,
    ordenFecha = 'desc',
    ordenColumna,
    ordenDir,
    page = 1,
    pageSize = 20,
    unpaginated = false,
  } = opts;

  const colOrden: OrdenColumnaDiferenciasResumen =
    ordenColumna ?? 'fecha_control';
  const dirOrden: OrdenDirDiferenciasResumen =
    ordenDir ?? (ordenFecha === 'asc' ? 'asc' : 'desc');

  if (!consolidado && (sucursalId == null || Number.isNaN(sucursalId))) {
    throw new Error('Sucursal requerida');
  }

  const { desdeIso, hastaIso } = rangoFechasArgentinaIso(desde, hasta);

  const selectSucursal = consolidado
    ? 'id, control_id, producto_id_sistema, codigo_barras, descripcion, presentacion, laboratorio, fecha_registro, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades, con_diferencias, ajustado, excluida_metricas, excluida_motivo, __EDITADO__controles_inventario!inner(id, fecha_inicio, fecha_fin, sucursal_id, estado, origen, tipo, descripcion, usuario_id, operadores(nombrecompleto), sucursales(nombrefantasia))'
    : 'id, control_id, producto_id_sistema, codigo_barras, descripcion, presentacion, laboratorio, fecha_registro, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades, con_diferencias, ajustado, excluida_metricas, excluida_motivo, __EDITADO__controles_inventario!inner(id, fecha_inicio, fecha_fin, sucursal_id, estado, origen, tipo, descripcion, usuario_id, operadores(nombrecompleto))';

  const tipoDb = String(tipoControl ?? '').trim();
  const termBusqueda = normalizarTextoBusqueda(busqueda).trim();

  // Sin la migración 049 no existen las columnas de edición: se reintenta sin ellas.
  let columnasEdicion = true;
  const buildQuery = () => {
    let q = admin
      .from('controles_inventario_detalle')
      .select(selectSucursal.replace('__EDITADO__', columnasEdicion ? 'editado_por, editado_at, ' : ''))
      .eq('controles_inventario.estado', 'cerrado')
      .gte('controles_inventario.fecha_fin', desdeIso)
      .lte('controles_inventario.fecha_fin', hastaIso);

    if (soloDiferencias) {
      q = q.eq('con_diferencias', 1);
    } else if (!termBusqueda) {
      // Solo líneas contadas. Si hay búsqueda textual, el `.or` de búsqueda
      // no puede coexistir con otro `.or` en PostgREST; se filtra en memoria.
      q = q.or('stock_real_cajas.not.is.null,stock_real_unidades.not.is.null');
    }

    if (consolidado) {
      if (sucursalFiltro != null && sucursalFiltro > 0) {
        q = q.eq('controles_inventario.sucursal_id', sucursalFiltro);
      }
    } else {
      q = q.eq('controles_inventario.sucursal_id', sucursalId!);
    }
    if (tipoDb) q = q.eq('controles_inventario.tipo', tipoDb);
    if (termBusqueda) {
      const term = termBusqueda.replace(/[%_\\]/g, (c) => `\\${c}`);
      const like = `%${term}%`;
      q = q.or(
        `codigo_barras.ilike.${like},descripcion.ilike.${like},presentacion.ilike.${like},laboratorio.ilike.${like},producto_id_sistema.ilike.${like}`
      );
    }
    return q;
  };

  const acumulado: unknown[] = [];
  const chunkSize = 1000;
  let chunkOffset = 0;
  while (true) {
    const { data, error } = await buildQuery()
      .order('fecha_registro', { ascending: false })
      .range(chunkOffset, chunkOffset + chunkSize - 1);
    if (error && columnasEdicion && error.message.includes('editado_')) {
      columnasEdicion = false;
      continue;
    }
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    acumulado.push(...batch);
    if (batch.length < chunkSize) break;
    chunkOffset += chunkSize;
  }
  const rawRows = acumulado;

  const idsEditores = Array.from(
    new Set(
      (rawRows as { editado_por?: number | null }[])
        .map((r) => r.editado_por)
        .filter((v): v is number => v != null)
    )
  );
  const nombresEditores = new Map<number, string>();
  if (idsEditores.length > 0) {
    const { data: ops } = await admin
      .from('operadores')
      .select('idoperador, nombrecompleto')
      .in('idoperador', idsEditores);
    for (const o of ops ?? []) {
      nombresEditores.set(Number(o.idoperador), String(o.nombrecompleto ?? '').trim());
    }
  }

  const periodosAjustados = await cargarPeriodosAjustados(admin, {
    sucursalId: consolidado ? (sucursalFiltro != null && sucursalFiltro > 0 ? sucursalFiltro : undefined) : sucursalId,
    desde,
    hasta,
  });

  type Row = {
    id: string;
    control_id?: string | null;
    producto_id_sistema: string;
    codigo_barras: string;
    descripcion: string;
    presentacion: string | null;
    laboratorio: string | null;
    stock_sist_cajas?: number | null;
    stock_sist_unidades?: number | null;
    stock_real_cajas?: number | null;
    stock_real_unidades?: number | null;
    fecha_registro?: string | null;
    ajustado?: number | boolean | null;
    con_diferencias?: number | boolean | null;
    excluida_metricas?: boolean | null;
    excluida_motivo?: string | null;
    editado_por?: number | null;
    editado_at?: string | null;
  };

  const filas: DiferenciaResumenFila[] = [];

  for (const d of ((rawRows as Row[]) ?? [])) {
    // Sin stock real no está contada (defensa extra al filtro SQL).
    if (d.stock_real_cajas == null && d.stock_real_unidades == null) continue;

    const sistC = d.stock_sist_cajas ?? 0;
    const sistU = d.stock_sist_unidades ?? 0;
    const realC = d.stock_real_cajas ?? 0;
    const realU = d.stock_real_unidades ?? 0;
    const deltaC = realC - sistC;
    const deltaU = realU - sistU;
    if (soloDiferencias && deltaC === 0 && deltaU === 0) continue;

    const controlRaw = (d as { controles_inventario?: unknown }).controles_inventario;
    const control = (Array.isArray(controlRaw) ? controlRaw[0] : controlRaw) as
      | {
          id?: string | null;
          fecha_inicio?: string | null;
          fecha_fin?: string | null;
          sucursal_id?: number | null;
          origen?: string | null;
          tipo?: string | null;
          descripcion?: string | null;
          operadores?: { nombrecompleto?: string | null } | null;
          usuario_id?: number | null;
          sucursales?: { nombrefantasia?: string | null } | null;
        }
      | null
      | undefined;

    if (!pasaFiltroOrigen(control, filtroOrigen)) continue;

    const fechaControl = String(
      d.fecha_registro ?? control?.fecha_fin ?? control?.fecha_inicio ?? ''
    ).trim();
    const ymdControl = ymdDesdeIsoArgentina(fechaControl);
    if (!ymdControl || ymdControl < desde || ymdControl > hasta) continue;
    if (!pasaFiltroMesAnioControl(ymdControl, mesControl, anioControl)) continue;

    const controlId = String(d.control_id ?? control?.id ?? '').trim();
    if (!controlId) continue;

    const opNombre = String(control?.operadores?.nombrecompleto ?? '').trim();
    const operadorOriginal =
      opNombre || (control?.usuario_id != null ? `Operador ${control.usuario_id}` : '—');
    const operador =
      d.editado_por != null
        ? nombresEditores.get(Number(d.editado_por)) || `Operador ${d.editado_por}`
        : operadorOriginal;

    const sid = Number(control?.sucursal_id ?? 0);
    const sn = consolidado
      ? String(control?.sucursales?.nombrefantasia ?? '').trim() || (sid ? `Sucursal ${sid}` : '')
      : undefined;

    const ajustado = Number(d.ajustado ?? 0) === 1 || d.ajustado === true;
    const periodoAjustado = periodoYaAjustado(periodosAjustados, {
      sucursalId: sid,
      fechaFinControl: control?.fecha_fin,
      origenControl: control?.origen,
    });
    const tipoEditable = esTipoInventarioEditableCerrado(inferirTipoControlInventario(control ?? {}));
    const sinDiferencia = deltaC === 0 && deltaU === 0;

    filas.push({
      detalle_id: String(d.id),
      control_id: controlId,
      producto_id_sistema: d.producto_id_sistema,
      codigo_barras: d.codigo_barras,
      descripcion: d.descripcion,
      presentacion: d.presentacion ?? null,
      laboratorio: d.laboratorio ?? null,
      stockSistCajas: sistC,
      stockSistUnidades: sistU,
      stockRealCajas: realC,
      stockRealUnidades: realU,
      diffCajas: deltaC,
      diffUnidades: deltaU,
      precio: null,
      monto: null,
      ajustado,
      operador,
      operador_original: operadorOriginal,
      editado_at: d.editado_at ?? null,
      fecha_control: fechaControl,
      control_tipo: control?.tipo != null ? String(control.tipo) : null,
      control_descripcion: control?.descripcion != null ? String(control.descripcion) : null,
      control_origen: control?.origen != null ? String(control.origen) : null,
      cat_macro: null,
      sucursal_id: sid || undefined,
      sucursal_nombre: sn,
      excluida_metricas: Boolean(d.excluida_metricas),
      excluida_motivo: d.excluida_motivo ?? null,
      periodo_ajustado: periodoAjustado,
      editable: tipoEditable && !ajustado && !(sinDiferencia && periodoAjustado),
    });
  }

  const idsUnicos = Array.from(new Set(filas.map((x) => x.producto_id_sistema)));
  const [padron, precios, unidadesPorCaja] = await Promise.all([
    getPadronPorProductos(idsUnicos),
    getPreciosAlfabetaPlexdrPorFecha(
      filas.map((f) => ({ id: f.producto_id_sistema, fecha: ymdDesdeIsoArgentina(f.fecha_control) ?? '' }))
    ),
    getUnidadesPorCajaOnze(idsUnicos),
  ]);

  const conMacro = filas.map((f) => {
    const pid = String(f.producto_id_sistema);
    const precio = precios.precioEn(pid, ymdDesdeIsoArgentina(f.fecha_control) ?? '');
    return {
      ...f,
      cat_macro: padron.get(pid)?.cat_macro ?? null,
      precio,
      // Incluye las unidades sueltas como fracción de caja (fraccionados).
      monto:
        precio != null
          ? valorDiferencia(f.diffCajas, f.diffUnidades, unidadesPorCaja.get(pid), precio)
          : null,
    };
  });

  conMacro.sort((a, b) => compararFilasDiferenciasResumen(a, b, colOrden, dirOrden));

  const filtradasMacro = categoriaMacro
    ? conMacro.filter(
        (r) => String(r.cat_macro ?? '').toUpperCase() === String(categoriaMacro).toUpperCase()
      )
    : conMacro;

  const cat_macros = Array.from(
    new Set(
      conMacro
        .map((r) => String(r.cat_macro ?? '').trim())
        .filter((v) => v.length > 0)
    )
  ).sort((a, b) => a.localeCompare(b, 'es'));

  const operadores = Array.from(
    new Set(
      filtradasMacro
        .map((r) => String(r.operador ?? '').trim())
        .filter((op) => op && op !== '—')
    )
  ).sort((a, b) => a.localeCompare(b, 'es'));

  const operadorFiltro = operador.trim();
  const filtradasOperador = (
    operadorFiltro
      ? filtradasMacro.filter((r) => String(r.operador ?? '').trim() === operadorFiltro)
      : filtradasMacro
  ).filter((r) => !estadoAjuste || estadoAjusteDiferencia(r) === estadoAjuste);

  const total = filtradasOperador.length;
  let montoPositivo = 0;
  let montoNegativo = 0;
  for (const r of filtradasOperador) {
    // Las excluidas se listan (marcadas) pero no suman al total, igual que en los KPIs.
    if (r.excluida_metricas) continue;
    const monto = r.monto ?? 0;
    if (monto > 0) montoPositivo += monto;
    else if (monto < 0) montoNegativo += -monto;
  }
  const montoTotal = montoPositivo - montoNegativo;
  const pageSafe = Math.max(1, page);
  const sizeSafe = unpaginated
    ? Math.min(10_000, Math.max(5, pageSize))
    : Math.min(500, Math.max(5, pageSize));
  const pageOffset = unpaginated ? 0 : (pageSafe - 1) * sizeSafe;
  const pageData = filtradasOperador.slice(pageOffset, pageOffset + sizeSafe);

  return {
    data: pageData,
    total,
    page: unpaginated ? 1 : pageSafe,
    pageSize: sizeSafe,
    cat_macros,
    operadores,
    montoTotal,
    montoPositivo,
    montoNegativo,
  };
}
