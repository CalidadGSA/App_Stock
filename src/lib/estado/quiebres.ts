/**
 * Quiebres de stock por sucursal, con la misma regla que la app de Abastecimiento
 * («Gestión de stock» y «Evolución mensual»). Los datos se leen ya calculados del pedido diario
 * de cada sucursal (`pedidos` / `pedidos_detalle`, base de Abastecimiento — la misma del padrón):
 * el mínimo y el objetivo NO se recalculan acá.
 *
 * - Quiebre: stock = 0, sin unidades en tránsito, mínimo > 0 y no es de baja rotación. Cuenta.
 * - Baja rotación: stock = 0, sin tránsito, mínimo > 0, mínimo ≤ 1 y objetivo ≤ 2. Aparte, no cuenta.
 * - En 0 pero en tránsito: ya está pedido; no se lista ni cuenta (sí suma al denominador de la tasa).
 * - Stock negativo: stock < 0. Es otra alerta (error de inventario), no es quiebre.
 * - Excluido por Compras (`excluido_pedido` con la alerta de exclusión, no HOSPI): sus quiebres se
 *   listan al final con badge y no cuentan en el indicador ni en la tasa.
 * - No centralizado (`padron_final.centralizado = 'N'`: no se compra por la app de Abastecimiento):
 *   igual que los excluidos por Compras, con su propio badge. Se toma de la marca del pedido
 *   (`excluido_pedido` + alerta «No centralizado…»), no del padrón: el histórico no cambia si el
 *   producto vuelve a S y coincide con Abastecimiento el día del cambio.
 * - HOSPI (`excluido_pedido` con alerta «Hospitalario…»): ni se lista ni cuenta.
 * - Acción comercial: badge informativo; no cambia qué es quiebre ni el conteo.
 */

import { getPadronPool, getPadronPorProductos } from '@/lib/padron-final-db';
import { macroDesdeCategoriaStock, type CategoriaMacro } from '@/lib/inventario/categoria-stock';
import { getQuantioPool } from '@/lib/legacy-db/quantio-mysql';
import { getOnzePool } from '@/lib/legacy-db/mysql-stock';

export const QUIEBRE_BAJA_ROTACION_MINIMO_MAX = 1;
export const QUIEBRE_BAJA_ROTACION_OBJETIVO_MAX = 2;

export function esMinimoBajaRotacion(minimo: number, objetivo: number): boolean {
  return minimo <= QUIEBRE_BAJA_ROTACION_MINIMO_MAX && objetivo <= QUIEBRE_BAJA_ROTACION_OBJETIVO_MAX;
}

/** Línea que puede quebrar y contar. También es el denominador de la tasa. */
export function tieneMinimoRelevante(minimo: number, objetivo: number): boolean {
  return minimo > 0 && !esMinimoBajaRotacion(minimo, objetivo);
}

export function esQuiebre(stock: number, minimo: number, objetivo: number, transito: number): boolean {
  return stock === 0 && transito <= 0 && tieneMinimoRelevante(minimo, objetivo);
}

export function esQuiebreBajaRotacion(stock: number, minimo: number, objetivo: number, transito: number): boolean {
  return stock === 0 && transito <= 0 && minimo > 0 && esMinimoBajaRotacion(minimo, objetivo);
}

// "tr.nsito" para no depender de cómo venga codificada la "á".
const REGEX_TRANSITO = /tr.nsito \((\d+) u\.\)/i;

/**
 * Unidades en tránsito (pedidas a una droguería y todavía no ingresadas). `pedidos_detalle` no
 * tiene columna: el cálculo nocturno deja `En tránsito (N u.)` en `alertas`, entre otros textos
 * separados por ` | `.
 */
export function enTransitoDeAlertas(alertas: string | null | undefined): number {
  const m = REGEX_TRANSITO.exec(String(alertas ?? ''));
  return m ? Math.max(0, Math.trunc(Number(m[1]))) : 0;
}

export type TipoAlertaStock = 'quiebre' | 'baja_rotacion' | 'stock_negativo';

export type LineaQuiebre = {
  producto_id: string;
  nombre_producto: string;
  codebar: string | null;
  proveedor_nombre: string | null;
  categoria_macro: string | null;
  /**
   * Macro según `padron_final.categoriastock` (la misma regla que inventarios); es la que usa el
   * filtro de la pantalla. `categoria_macro` es la del pedido de Abastecimiento.
   */
  macro: CategoriaMacro;
  clase_abc: string | null;
  recurrencia: string | null;
  /** Stock de la sucursal en el cálculo nocturno: define si es quiebre (igual que Abastecimiento). */
  stock: number;
  /** Stock actual de la sucursal en el ERP (cajas y unidades sueltas); ver `stock_sucursal_fuente`. */
  stock_actual: number | null;
  stock_actual_unidades: number | null;
  minimo: number;
  objetivo: number;
  cantidad_sugerida: number;
  costo_unitario: number;
  costo_estimado: number;
  /** Stock de la droguería (Marrone) en cajas; ver `stock_marrone_fuente`. */
  stock_marrone: number | null;
  tipo: TipoAlertaStock;
  /**
   * Se lista al final y no cuenta en el indicador: excluido del pedido por Compras o producto no
   * centralizado (ver `no_centralizado`). Los HOSPI no llegan a la lista.
   */
  excluido: boolean;
  /** No se compra por la app de Abastecimiento (`centralizado = N` al calcular el pedido). */
  no_centralizado: boolean;
  /** Regla de exclusión vigente hoy para la sucursal (puede existir aunque `excluido` sea false). */
  exclusion: ExclusionPedido | null;
  /** Acción comercial vigente o aplicada en el cálculo; solo informativa. */
  accion: AccionComercial | null;
};

export type ExclusionPedido = {
  motivo: string | null;
  /** YYYY-MM-DD */
  hasta: string | null;
  cargada_por: string | null;
  /** La regla se cargó después del cálculo: la línea cuenta como quiebre hasta el próximo cálculo. */
  posterior_al_calculo: boolean;
};

export type AccionComercial = {
  nombre: string | null;
  descuento: string | null;
  /** YYYY-MM-DD */
  hasta: string | null;
  multiplicador: string | null;
  /** Marrone no tenía stock al calcular: sugerido 0 y no se pidió a otra droguería. */
  sin_stock_marrone: boolean;
};

export type PedidoDelDia = {
  pedido_id: number | string;
  /** Día del pedido en hora Argentina (YYYY-MM-DD). */
  fecha: string;
  lineas_comprables: number;
  /** Tiene menos del 50 % de las líneas comprables del más completo de la semana. */
  truncado: boolean;
};

export type QuiebresSucursal = {
  /** Pedido de hoy (hora Argentina); `null` si todavía no se calculó. */
  pedido: PedidoDelDia | null;
  /** Fecha del último pedido disponible, para el aviso cuando no hay de hoy. */
  ultimo_disponible: string | null;
  lineas: LineaQuiebre[];
  quiebres: number;
  baja_rotacion: number;
  /** Quiebres excluidos por Compras o no centralizados: se listan, no cuentan («116 + 25 excl.»). */
  quiebres_excluidos: number;
  baja_rotacion_excluidos: number;
  stock_negativo: number;
  /** En 0 con mínimo pero ya en tránsito: no se listan ni cuentan como quiebre. */
  en_transito: number;
  lineas_con_minimo: number;
  /** quiebres / líneas con mínimo relevante (0–1). */
  tasa: number | null;
  /**
   * De dónde sale `stock_marrone`: en vivo de Quantio o, si no respondió, el que tenía la
   * droguería cuando se calculó el pedido a la noche.
   */
  stock_marrone_fuente: 'en_vivo' | 'pedido';
  /** Si `stock_actual` es en vivo (Onze) o, sin Onze, el del cálculo nocturno. */
  stock_sucursal_fuente: 'en_vivo' | 'pedido';
  /** Quiebres de la lista que ya tienen stock en la sucursal desde la noche. */
  repuestos: number;
  /** Historia mensual (foto de cierre de Abastecimiento). */
  historico: Array<{ mes: string; quiebres: number; lineas_con_minimo: number; tasa: number | null }>;
};

/** Líneas que se leen siempre, antes de la regla del quiebre (sección 2.3). */
const SQL_LINEA_LEIDA = `
  COALESCE(d.estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
  AND COALESCE(d.excluido_pedido, FALSE) = FALSE
  AND COALESCE(d.ultimo_precio, 0) > 1`;

export const SQL_LINEA_COMPRABLE = `
  COALESCE(d.cantidad_final, d.cantidad_sugerida, 0) > 0
  AND COALESCE(d.estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
  AND COALESCE(d.excluido_pedido, FALSE) = FALSE`;

const SQL_MINIMO_RELEVANTE = `
  COALESCE(d.stock_minimo_arr, 0) > 0
  AND NOT (COALESCE(d.stock_minimo_arr, 0) <= ${QUIEBRE_BAJA_ROTACION_MINIMO_MAX}
           AND COALESCE(d.stock_objetivo_arr, 0) <= ${QUIEBRE_BAJA_ROTACION_OBJETIVO_MAX})`;

/**
 * Línea excluida del pedido por una regla de Compras. Los HOSPI también vienen con
 * `excluido_pedido = TRUE` (con otra alerta) y esos no se listan: por eso se mira la alerta.
 */
const SQL_EXCLUIDO_COMPRAS = `(COALESCE(d.excluido_pedido, FALSE) = TRUE
  AND COALESCE(d.alertas, '') LIKE '%Excluido de pedido (config admin)%')`;

/** Producto no centralizado (`padron_final.centralizado = 'N'` al calcular el pedido). */
const SQL_NO_CENTRALIZADO = `(COALESCE(d.excluido_pedido, FALSE) = TRUE
  AND COALESCE(d.alertas, '') LIKE '%No centralizado: no se pide desde la grilla%')`;

/** Excluidas que igual se listan (al final, sin contar): Compras y no centralizados. */
const SQL_LISTADO_APARTE = `(${SQL_EXCLUIDO_COMPRAS} OR ${SQL_NO_CENTRALIZADO})`;

/** Mismo patrón que `enTransitoDeAlertas`, en PostgreSQL. */
const SQL_TRANSITO = `COALESCE(NULLIF(substring(COALESCE(d.alertas, '') from 'tr.nsito \\(([0-9]+) u\\.\\)'), '')::int, 0)`;

export const HOY_AR = `(NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`;
export const DIA_PEDIDO_AR = `(p.fecha_generacion AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`;

function n(v: unknown): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
}

function ymd(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? '').slice(0, 10);
}

/**
 * Vista del día (2.2): el pedido de hoy (hora Argentina) en borrador o en revisión; si hay más
 * de uno, el de más líneas comprables. Marca si quedó truncado frente al más completo de la semana.
 */
async function pedidoDelDia(sucursalId: number): Promise<{
  pedido: PedidoDelDia | null;
  ultimo_disponible: string | null;
}> {
  const { rows } = await getPadronPool().query(
    `WITH candidatos AS (
       SELECT p.pedido_id, ${DIA_PEDIDO_AR} AS dia, p.fecha_generacion,
              COUNT(d.pedido_id)::int AS lineas_comprables
         FROM pedidos p
         LEFT JOIN pedidos_detalle d ON d.pedido_id = p.pedido_id AND ${SQL_LINEA_COMPRABLE}
        WHERE p.sucursal_id = $1
          AND p.estado IN ('borrador', 'en_revision')
          AND ${DIA_PEDIDO_AR} >= ${HOY_AR} - 7
        GROUP BY p.pedido_id, p.fecha_generacion
     )
     SELECT pedido_id, dia, lineas_comprables,
            (dia = ${HOY_AR}) AS es_hoy,
            MAX(lineas_comprables) OVER () AS lineas_max
       FROM candidatos
      ORDER BY (dia = ${HOY_AR}) DESC, lineas_comprables DESC, fecha_generacion DESC`,
    [sucursalId]
  );
  const hoy = rows.find((r) => r.es_hoy) ?? null;
  if (!hoy) {
    let ultimoDisponible: string | null =
      rows.map((r) => ymd(r.dia)).sort().at(-1) ?? null;
    if (!ultimoDisponible) {
      const { rows: r2 } = await getPadronPool().query(
        `SELECT MAX(${DIA_PEDIDO_AR}) AS dia FROM pedidos p WHERE p.sucursal_id = $1`,
        [sucursalId]
      );
      ultimoDisponible = r2[0]?.dia ? ymd(r2[0].dia) : null;
    }
    return { pedido: null, ultimo_disponible: ultimoDisponible };
  }
  return {
    pedido: {
      pedido_id: hoy.pedido_id,
      fecha: ymd(hoy.dia),
      lineas_comprables: n(hoy.lineas_comprables),
      truncado: n(hoy.lineas_comprables) < n(hoy.lineas_max) * 0.5,
    },
    ultimo_disponible: ymd(hoy.dia),
  };
}

/**
 * Excluido por Compras porque el producto se discontinuó: ya no se va a reponer, así que no se
 * muestra como quiebre (ni siquiera en la lista de excluidos). Ya no contaba en el indicador.
 */
const MOTIVO_DISCONTINUADO = /discontinuad/i;

function esExcluidoDiscontinuado(l: LineaQuiebre): boolean {
  return l.excluido && !l.no_centralizado && MOTIVO_DISCONTINUADO.test(l.exclusion?.motivo ?? '');
}

/**
 * Quiebres, baja rotación y stock negativo de un pedido, con la tasa. Los quiebres de productos
 * excluidos por Compras o no centralizados se listan al final (no cuentan). Cada línea trae la exclusión y la
 * acción comercial vigentes, para los badges.
 */
async function lineasDelPedido(
  pedidoId: number | string,
  sucursalId: number
): Promise<{
  lineas: LineaQuiebre[];
  lineas_con_minimo: number;
  en_transito: number;
}> {
  const { rows } = await getPadronPool().query(
    `SELECT d.producto_id::text AS producto_id,
            d.nombre_producto, d.codebar, d.proveedor_nombre, d.categoria_macro,
            d.clase_abc, d.recurrencia,
            COALESCE(d.stock_sucursal, 0)     AS stock,
            COALESCE(d.stock_minimo_arr, 0)   AS minimo,
            COALESCE(d.stock_objetivo_arr, 0) AS objetivo,
            GREATEST(0, COALESCE(d.cantidad_final, d.cantidad_sugerida, 0)) AS cantidad_sugerida,
            GREATEST(0, COALESCE(d.ultimo_precio, 0)) AS costo_unitario,
            d.cantidad_drogueria,
            ${SQL_EXCLUIDO_COMPRAS} AS excluido_compras,
            (NOT ${SQL_EXCLUIDO_COMPRAS} AND ${SQL_NO_CENTRALIZADO}) AS no_centralizado,
            ex.motivo AS exclusion_motivo, ex.fecha_hasta AS exclusion_hasta,
            ex.created_by AS exclusion_cargada_por, (ex.fecha_hasta IS NOT NULL) AS exclusion_vigente,
            (acc.fecha_fin IS NOT NULL) AS accion_vigente,
            acc.nombre_accion AS accion_nombre, acc.descuento AS accion_descuento, acc.fecha_fin AS accion_hasta,
            strpos(COALESCE(d.alertas, ''), 'Acción comercial: solo Marrone') > 0 AS accion_aplicada_en_calculo,
            strpos(COALESCE(d.alertas, ''), 'Acción comercial Marrone: sin stock DR, excluido del pedido') > 0
              AS accion_sin_stock_marrone,
            substring(COALESCE(d.alertas, '') from 'multiplicador[[:space:]]*×[[:space:]]*([0-9]+([.][0-9]+)?)')
              AS accion_multiplicador
       FROM pedidos_detalle d
       LEFT JOIN LATERAL (
            SELECT e.motivo, e.fecha_hasta, e.created_by
              FROM productos_excluidos_pedido e
             WHERE e.producto_id::text = d.producto_id::text
               AND e.activo = TRUE
               AND e.fecha_desde <= ${HOY_AR} AND e.fecha_hasta >= ${HOY_AR}
               AND (e.aplica_todas_sucursales = TRUE
                    OR EXISTS (SELECT 1 FROM productos_excluidos_pedido_sucursal es
                                WHERE es.exclusion_id = e.exclusion_id AND es.sucursal_id = $2))
             ORDER BY e.fecha_hasta DESC, e.exclusion_id DESC
             LIMIT 1
          ) ex ON TRUE
       LEFT JOIN LATERAL (
            SELECT NULLIF(TRIM(ac.nombre_accion), '') AS nombre_accion,
                   COALESCE(
                     NULLIF(TRIM(ac.tipo_descuento::text), ''),
                     CASE WHEN ac.descuento_linea > 0 THEN ac.descuento_linea::text END,
                     NULLIF(TRIM(ac.modalidad::text), '')
                   ) AS descuento,
                   ac.fecha_fin
              FROM acciones_comerciales ac
             WHERE ac.producto_id = d.producto_id::text
               AND ac.fecha_inicio IS NOT NULL AND ac.fecha_fin IS NOT NULL
               AND ${HOY_AR} BETWEEN ac.fecha_inicio AND ac.fecha_fin
             ORDER BY ac.imported_at DESC
             LIMIT 1
          ) acc ON TRUE
      WHERE d.pedido_id = $1
        AND COALESCE(d.estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
        AND COALESCE(d.ultimo_precio, 0) > 1
        AND (
          (COALESCE(d.excluido_pedido, FALSE) = FALSE AND COALESCE(d.stock_sucursal, 0) < 0)
          OR ((COALESCE(d.excluido_pedido, FALSE) = FALSE OR ${SQL_LISTADO_APARTE})
              AND COALESCE(d.stock_sucursal, 0) = 0 AND ${SQL_TRANSITO} = 0
              AND COALESCE(d.stock_minimo_arr, 0) > 0)
        )
      ORDER BY ${SQL_LISTADO_APARTE} ASC, COALESCE(d.stock_minimo_arr, 0) DESC, LOWER(d.nombre_producto)`,
    [pedidoId, sucursalId]
  );
  const { rows: tasa } = await getPadronPool().query(
    `SELECT COUNT(*) FILTER (WHERE ${SQL_MINIMO_RELEVANTE})::int AS lineas_con_minimo,
            COUNT(*) FILTER (
              WHERE COALESCE(d.stock_sucursal, 0) = 0 AND ${SQL_TRANSITO} > 0
                AND COALESCE(d.stock_minimo_arr, 0) > 0
            )::int AS en_transito
       FROM pedidos_detalle d
      WHERE d.pedido_id = $1 AND ${SQL_LINEA_LEIDA}`,
    [pedidoId]
  );

  const lineas: LineaQuiebre[] = rows.map((r) => {
    const stock = n(r.stock);
    const minimo = n(r.minimo);
    const objetivo = n(r.objetivo);
    const cantidad = n(r.cantidad_sugerida);
    const costo = n(r.costo_unitario);
    const tipo: TipoAlertaStock =
      stock < 0 ? 'stock_negativo' : esQuiebre(stock, minimo, objetivo, 0) ? 'quiebre' : 'baja_rotacion';
    return {
      producto_id: String(r.producto_id),
      nombre_producto: String(r.nombre_producto ?? ''),
      codebar: r.codebar ? String(r.codebar) : null,
      proveedor_nombre: r.proveedor_nombre ? String(r.proveedor_nombre) : null,
      categoria_macro: r.categoria_macro ? String(r.categoria_macro) : null,
      macro: 'Sin padron',
      clase_abc: r.clase_abc ? String(r.clase_abc) : null,
      recurrencia: r.recurrencia ? String(r.recurrencia) : null,
      stock,
      stock_actual: stock,
      stock_actual_unidades: null,
      minimo,
      objetivo,
      cantidad_sugerida: cantidad,
      costo_unitario: costo,
      costo_estimado: Math.round(cantidad * costo * 100) / 100,
      stock_marrone: r.cantidad_drogueria == null ? null : n(r.cantidad_drogueria),
      tipo,
      excluido: Boolean(r.excluido_compras) || Boolean(r.no_centralizado),
      no_centralizado: Boolean(r.no_centralizado),
      exclusion:
        r.excluido_compras || r.exclusion_vigente
          ? {
              motivo: r.exclusion_motivo ? String(r.exclusion_motivo) : null,
              hasta: r.exclusion_hasta ? ymd(r.exclusion_hasta) : null,
              cargada_por: r.exclusion_cargada_por ? String(r.exclusion_cargada_por) : null,
              // Regla cargada después del cálculo: cuenta hasta el próximo (salvo que ya no cuente
              // por no centralizado).
              posterior_al_calculo:
                !r.excluido_compras && !r.no_centralizado && Boolean(r.exclusion_vigente),
            }
          : null,
      accion:
        r.accion_vigente || r.accion_aplicada_en_calculo
          ? {
              nombre: r.accion_nombre ? String(r.accion_nombre) : null,
              descuento: r.accion_descuento ? String(r.accion_descuento) : null,
              hasta: r.accion_hasta ? ymd(r.accion_hasta) : null,
              multiplicador: r.accion_multiplicador ? String(r.accion_multiplicador) : null,
              sin_stock_marrone: Boolean(r.accion_sin_stock_marrone),
            }
          : null,
    };
  });
  return {
    lineas: lineas.filter((l) => !esExcluidoDiscontinuado(l)),
    lineas_con_minimo: n(tasa[0]?.lineas_con_minimo),
    en_transito: n(tasa[0]?.en_transito),
  };
}

async function historicoMensual(sucursalId: number): Promise<QuiebresSucursal['historico']> {
  const { rows } = await getPadronPool().query(
    `SELECT DISTINCT ON (snapshot_month) snapshot_month, quiebre_productos, lineas_con_minimo
       FROM stock_anomalias_snapshot_sucursal
      WHERE sucursal_id = $1
      ORDER BY snapshot_month DESC, created_at DESC
      LIMIT 6`,
    [sucursalId]
  );
  return rows
    .map((r) => {
      const q = n(r.quiebre_productos);
      const l = n(r.lineas_con_minimo);
      return { mes: ymd(r.snapshot_month).slice(0, 7), quiebres: q, lineas_con_minimo: l, tasa: l > 0 ? q / l : null };
    })
    .sort((a, b) => a.mes.localeCompare(b.mes));
}

export async function cargarQuiebresSucursal(sucursalId: number): Promise<QuiebresSucursal> {
  const [{ pedido, ultimo_disponible }, historico] = await Promise.all([
    pedidoDelDia(sucursalId),
    historicoMensual(sucursalId).catch(() => []),
  ]);
  if (!pedido) {
    return {
      pedido: null,
      ultimo_disponible,
      lineas: [],
      quiebres: 0,
      baja_rotacion: 0,
      quiebres_excluidos: 0,
      baja_rotacion_excluidos: 0,
      stock_negativo: 0,
      en_transito: 0,
      lineas_con_minimo: 0,
      tasa: null,
      stock_marrone_fuente: 'pedido',
      stock_sucursal_fuente: 'pedido',
      repuestos: 0,
      historico,
    };
  }
  const { lineas, lineas_con_minimo, en_transito } = await lineasDelPedido(pedido.pedido_id, sucursalId);
  const [fuenteMarrone, fuenteSucursal] = await Promise.all([
    completarStockMarroneEnVivo(lineas),
    completarStockSucursalEnVivo(lineas, sucursalId),
    completarMacroCategoriaStock(lineas),
  ]);
  const cuenta = (tipo: TipoAlertaStock, excluido: boolean) =>
    lineas.filter((l) => l.tipo === tipo && l.excluido === excluido).length;
  const quiebres = cuenta('quiebre', false);
  return {
    pedido,
    ultimo_disponible,
    lineas,
    quiebres,
    baja_rotacion: cuenta('baja_rotacion', false),
    quiebres_excluidos: cuenta('quiebre', true),
    baja_rotacion_excluidos: cuenta('baja_rotacion', true),
    stock_negativo: cuenta('stock_negativo', false),
    en_transito,
    lineas_con_minimo,
    tasa: lineas_con_minimo > 0 ? quiebres / lineas_con_minimo : null,
    stock_marrone_fuente: fuenteMarrone,
    stock_sucursal_fuente: fuenteSucursal,
    repuestos: lineas.filter((l) => l.tipo === 'quiebre' && !l.excluido && (l.stock_actual ?? 0) > 0).length,
    historico,
  };
}

/** Macro de cada línea según `categoriastock` del padrón (sin padrón o sin clasificar: «Sin padron»). */
async function completarMacroCategoriaStock(lineas: LineaQuiebre[]): Promise<void> {
  try {
    const padron = await getPadronPorProductos(lineas.map((l) => l.producto_id));
    for (const l of lineas) l.macro = macroDesdeCategoriaStock(padron.get(l.producto_id)?.categoriastock);
  } catch (e) {
    console.warn('quiebres: no se pudo leer categoriastock del padrón:', e instanceof Error ? e.message : e);
  }
}

/**
 * Stock actual de la sucursal en Onze. La lista y los contadores siguen saliendo del cálculo
 * nocturno (para coincidir con Abastecimiento); esto muestra lo que hay ahora, así se ve qué
 * quiebre ya se repuso. Sin fila en Onze = 0. Si Onze no responde, queda el de la noche.
 */
async function completarStockSucursalEnVivo(
  lineas: LineaQuiebre[],
  sucursalId: number
): Promise<'en_vivo' | 'pedido'> {
  const ids = [...new Set(lineas.map((l) => Number(l.producto_id)).filter(Number.isFinite))];
  if (ids.length === 0) return 'en_vivo';
  try {
    const pool = await getOnzePool();
    if (!pool) throw new Error('Onze no configurado');
    const actual = new Map<string, { cajas: number; unidades: number }>();
    for (let i = 0; i < ids.length; i += 1000) {
      const [rows] = (await pool.query(
        `SELECT IDProducto, Cantidad, COALESCE(Unidades, 0) AS Unidades
           FROM stock WHERE Sucursal = ? AND IDProducto IN (?)`,
        [sucursalId, ids.slice(i, i + 1000)]
      )) as [Array<Record<string, unknown>>, unknown];
      for (const r of rows) {
        actual.set(String(Number(r.IDProducto)), { cajas: n(r.Cantidad), unidades: n(r.Unidades) });
      }
    }
    for (const l of lineas) {
      const a = actual.get(String(Number(l.producto_id)));
      l.stock_actual = a?.cajas ?? 0;
      l.stock_actual_unidades = a?.unidades ?? 0;
    }
    return 'en_vivo';
  } catch (e) {
    console.warn('quiebres: Onze no respondió, stock de la sucursal del pedido:', e instanceof Error ? e.message : e);
    return 'pedido';
  }
}

/**
 * Pisa el stock de Marrone del pedido (el de la noche) con el actual de Quantio: para decidir si
 * se puede reponer importa lo que hay ahora. Un producto sin fila en Quantio tiene 0. Si Quantio
 * no responde, queda el del pedido.
 */
async function completarStockMarroneEnVivo(lineas: LineaQuiebre[]): Promise<'en_vivo' | 'pedido'> {
  const ids = [...new Set(lineas.map((l) => Number(l.producto_id)).filter(Number.isFinite))];
  if (ids.length === 0) return 'en_vivo';
  try {
    const actual = new Map<string, number>();
    for (let i = 0; i < ids.length; i += 1000) {
      const [rows] = (await getQuantioPool().query(
        `SELECT IDProducto, SUM(Cantidad) AS cajas FROM stock WHERE IDProducto IN (?) GROUP BY IDProducto`,
        [ids.slice(i, i + 1000)]
      )) as [Array<Record<string, unknown>>, unknown];
      for (const r of rows) actual.set(String(Number(r.IDProducto)), n(r.cajas));
    }
    for (const l of lineas) l.stock_marrone = actual.get(String(Number(l.producto_id))) ?? 0;
    return 'en_vivo';
  } catch (e) {
    console.warn('quiebres: Quantio no respondió, stock de Marrone del pedido:', e instanceof Error ? e.message : e);
    return 'pedido';
  }
}

export type ResumenQuiebresSucursal = {
  sucursal_id: number;
  sucursal_nombre: string;
  fecha: string;
  quiebres: number;
  lineas_con_minimo: number;
  tasa: number | null;
};

/**
 * Resumen de todas las sucursales para comparar (2.2 «para comparar»): el último pedido de los
 * últimos 7 días, prefiriendo el de hoy salvo que esté truncado (< 50 % del más completo).
 */
export async function resumenQuiebresSucursales(): Promise<ResumenQuiebresSucursal[]> {
  const { rows } = await getPadronPool().query(
    `WITH candidatos AS (
       SELECT p.pedido_id, p.sucursal_id, p.sucursal_nombre, p.fecha_generacion,
              ${DIA_PEDIDO_AR} AS dia,
              CASE WHEN ${DIA_PEDIDO_AR} = ${HOY_AR} THEN 0 ELSE 1 END AS prioridad_dia,
              COUNT(d.pedido_id)::int AS lineas_comprables
         FROM pedidos p
         LEFT JOIN pedidos_detalle d ON d.pedido_id = p.pedido_id AND ${SQL_LINEA_COMPRABLE}
        WHERE p.estado IN ('borrador', 'en_revision')
          AND ${DIA_PEDIDO_AR} >= ${HOY_AR} - 7
        GROUP BY p.pedido_id, p.sucursal_id, p.sucursal_nombre, p.fecha_generacion
     ),
     con_max AS (
       SELECT c.*, MAX(c.lineas_comprables) OVER (PARTITION BY c.sucursal_id) AS lineas_max
         FROM candidatos c
     ),
     elegidos AS (
       SELECT DISTINCT ON (sucursal_id) pedido_id, sucursal_id, sucursal_nombre, dia
         FROM con_max
        WHERE lineas_comprables >= lineas_max * 0.5
        ORDER BY sucursal_id, prioridad_dia ASC, lineas_comprables DESC, fecha_generacion DESC
     )
     SELECT e.sucursal_id, e.sucursal_nombre, e.dia,
            COUNT(*) FILTER (
              WHERE COALESCE(d.stock_sucursal, 0) = 0 AND ${SQL_TRANSITO} = 0 AND ${SQL_MINIMO_RELEVANTE}
            )::int AS quiebres,
            COUNT(*) FILTER (WHERE ${SQL_MINIMO_RELEVANTE})::int AS lineas_con_minimo
       FROM elegidos e
       JOIN pedidos_detalle d ON d.pedido_id = e.pedido_id AND ${SQL_LINEA_LEIDA}
      GROUP BY e.sucursal_id, e.sucursal_nombre, e.dia
      ORDER BY e.sucursal_id`
  );
  return rows.map((r) => {
    const q = n(r.quiebres);
    const l = n(r.lineas_con_minimo);
    return {
      sucursal_id: n(r.sucursal_id),
      sucursal_nombre: String(r.sucursal_nombre ?? ''),
      fecha: ymd(r.dia),
      quiebres: q,
      lineas_con_minimo: l,
      tasa: l > 0 ? q / l : null,
    };
  });
}
