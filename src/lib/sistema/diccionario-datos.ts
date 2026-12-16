/**
 * Diccionario de datos: de dónde sale cada indicador de los informes y KPIs, con su definición
 * y la consulta. Se muestra en «Sistema → Diccionario de datos».
 *
 * Mantenerlo al día cuando cambie una regla: cada entrada dice en qué archivo está el cálculo.
 * Las consultas están simplificadas para leerlas (sin paginado ni lotes), pero con los mismos
 * filtros que usa la app.
 */

export type BaseDatos = 'gestionstock' | 'onze_center' | 'plexdr' | 'Abastecimiento';

export const DESCRIPCION_BASE: Record<BaseDatos, string> = {
  gestionstock:
    'PostgreSQL de esta app en DigitalOcean (base gestionstock, mismo servidor que Abastecimiento; hasta diciembre de 2026 estaba en Supabase): controles de inventario y vencimientos, bases, permisos.',
  onze_center: 'MySQL del ERP de las sucursales (Onze): stock, ventas, compras, bajas, vales, envíos.',
  plexdr: 'MySQL del ERP de Droguería Marrone (Quantio): compras y stock de la droguería.',
  Abastecimiento:
    'PostgreSQL de la app de Abastecimiento: padrón de productos, pedidos diarios y facturas de droguería.',
};

export type EntradaDiccionario = {
  id: string;
  /** Pantalla donde se ve. */
  pantalla: string;
  ruta: string;
  indicador: string;
  definicion: string;
  bases: BaseDatos[];
  tablas: string[];
  /** Reglas que no se ven en la consulta (exclusiones, fechas, valorización). */
  criterios?: string[];
  query: string;
  /** Archivo donde está el cálculo. */
  codigo: string;
};

/** Reglas que comparten varios indicadores; las entradas las referencian por nombre. */
export const CRITERIOS_COMUNES: Array<{ titulo: string; detalle: string }> = [
  {
    titulo: 'Valorización de una diferencia',
    detalle:
      '(diferencia en cajas + unidades sueltas ÷ unidades por caja) × costo. Costo = medicamentos.Costo de onze_center; si viene en 0 o vacío, Precio × 0,65.',
  },
  {
    titulo: 'Mes de una diferencia de inventario',
    detalle:
      'El de la fecha de cierre del control (controles_inventario.fecha_fin), en hora Argentina. Solo controles cerrados.',
  },
  {
    titulo: 'Productos baratos',
    detalle:
      'Los productos con precio actual menor a $100 en padron_final no cuentan en métricas de diferencias (KPIs, tablero, informes, dashboard). Las pantallas operativas los siguen mostrando.',
  },
  {
    titulo: 'Diferencias excluidas a mano',
    detalle:
      'Las líneas con controles_inventario_detalle.excluida_metricas = true (no son responsabilidad de la sucursal) no cuentan en métricas, pero sí como stock controlado.',
  },
  {
    titulo: 'Valorización guardada por control',
    detalle:
      'Al cerrar un control se guardan lineas_controladas, stock_controlado_costo, dif_negativa_costo y dif_positiva_costo, con el costo de ese momento. Se recalcula si se edita una línea del control cerrado, y se ajusta si se excluye una diferencia.',
  },
  {
    titulo: 'Fechas en los ERP',
    detalle:
      'onze_center y plexdr guardan fecha y hora local de Argentina: los meses se comparan con YYYY-MM-DD, sin pasar por UTC.',
  },
];

export const DICCIONARIO_DATOS: EntradaDiccionario[] = [
  // ── KPIs mensuales ─────────────────────────────────────────────────────────
  {
    id: 'kpi-diferencias',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Diferencias de inventario (sobrante, faltante, neto)',
    definicion:
      'Suma de lo guardado al cerrar cada control del mes: faltantes (dif_negativa_costo) y sobrantes (dif_positiva_costo). Neto = sobrante − faltante. Las líneas y controles con diferencia se cuentan del detalle. Los controles sin valorizar se calculan en el momento con el costo actual.',
    bases: ['gestionstock', 'onze_center'],
    tablas: ['controles_inventario', 'controles_inventario_detalle', 'onze_center.medicamentos (costo)'],
    criterios: [
      'Mes de una diferencia de inventario',
      'Valorización guardada por control',
      'Productos baratos',
      'Diferencias excluidas a mano',
    ],
    query: `SELECT SUM(dif_positiva_costo) AS sobrante,
       SUM(dif_negativa_costo) AS faltante,
       SUM(dif_positiva_costo) - SUM(dif_negativa_costo) AS neto
  FROM controles_inventario
 WHERE sucursal_id = :sucursal
   AND estado = 'cerrado'
   AND fecha_fin BETWEEN :inicio_mes AND :fin_mes   -- hora Argentina
   AND valorizado_at IS NOT NULL;`,
    codigo: 'src/lib/kpis/kpis-mensuales.ts (cargarDiferencias)',
  },
  {
    id: 'kpi-inventariado',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Valorizado de lo inventariado',
    definicion:
      'Stock teórico a costo de todas las líneas contadas en los controles cerrados del mes (con o sin diferencia). Es el denominador de «Faltante / inventariado».',
    bases: ['gestionstock'],
    tablas: ['controles_inventario'],
    criterios: ['Mes de una diferencia de inventario', 'Valorización guardada por control'],
    query: `SELECT COUNT(*) AS controles,
       SUM(lineas_controladas) AS lineas,
       SUM(stock_controlado_costo) AS valorizado
  FROM controles_inventario
 WHERE sucursal_id = :sucursal
   AND estado = 'cerrado'
   AND fecha_fin BETWEEN :inicio_mes AND :fin_mes;`,
    codigo: 'src/lib/inventario/valorizar-control.ts (sumarValorizacionPorSucursal)',
  },
  {
    id: 'kpi-ratios-diferencias',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Faltante / inventariado y Neto / inventariado',
    definicion:
      'Faltante / inventariado = faltante ÷ valorizado de lo inventariado. Neto / inventariado = |neto| ÷ valorizado de lo inventariado. Los dos en %.',
    bases: ['gestionstock'],
    tablas: ['controles_inventario'],
    query: `faltante_sobre_inventariado = SUM(dif_negativa_costo) / SUM(stock_controlado_costo) * 100
neto_sobre_inventariado     = ABS(SUM(dif_positiva_costo) - SUM(dif_negativa_costo))
                              / SUM(stock_controlado_costo) * 100`,
    codigo: 'src/lib/kpis/kpis-mensuales.ts (ratios)',
  },
  {
    id: 'kpi-stock-valorizado',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Stock valorizado (cierre del mes)',
    definicion:
      'Existencias positivas de la sucursal × costo de lista (y a costo PPP). Onze solo tiene el stock actual: para un mes pasado se usa la foto guardada al cerrarlo (kpi_stock_valorizado_mensual, cron diario a las 00:00). Si no hay foto, se muestra el stock actual como aproximado.',
    bases: ['onze_center', 'gestionstock'],
    tablas: ['onze_center.stock', 'onze_center.medicamentos', 'kpi_stock_valorizado_mensual'],
    query: `SELECT s.Sucursal,
       COUNT(*) AS productos,
       SUM(s.Cantidad) AS cajas,
       SUM((s.Cantidad + CASE WHEN s.UnidadesProd > 0 AND s.Unidades > 0
                              THEN s.Unidades / s.UnidadesProd ELSE 0 END)
           * COALESCE(NULLIF(m.Costo, 0), NULLIF(m.Precio, 0) * 0.65, 0)) AS valor_costo,
       SUM((...mismas cajas...)
           * COALESCE(NULLIF(s.costoPPP, 0), NULLIF(s.UltimoCosto, 0),
                      NULLIF(m.Costo, 0), NULLIF(m.Precio, 0) * 0.65, 0)) AS valor_ppp
  FROM stock s
  LEFT JOIN medicamentos m ON m.CodPlex = s.IDProducto
 WHERE s.Sucursal IN (:sucursales) AND s.Cantidad > 0
 GROUP BY s.Sucursal;`,
    codigo: 'src/lib/legacy-db/mysql-kpis-mensuales.ts (queryStockValorizado)',
  },
  {
    id: 'kpi-bajas',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Bajas y altas de stock por motivo',
    definicion:
      'Operaciones de stock cargadas en el mes, por motivo. alta_baja = A suma stock, B lo resta. Se valorizan a costo de la línea (o Precio × 0,65) y a PVP. Cada motivo se clasifica en pérdida (vencido, roto, uso interno, ajuste por egreso de mercadería), recuperable (devoluciones, próximo a vencer) o ajuste (faltantes, regalos y donaciones, otros ajustes).',
    bases: ['onze_center'],
    tablas: ['stock_operaciones', 'stock_operaciones_detalle', 'stock_operaciones_motivos'],
    criterios: ['Fechas en los ERP'],
    query: `SELECT m.idMotivoOpStock, m.descripcion, m.alta_baja,
       COUNT(DISTINCT o.IDOperacion) AS operaciones,
       COUNT(*) AS lineas,
       SUM((d.Cantidad + CASE WHEN d.UnidadesProducto > 0 AND d.Unidades > 0
                              THEN d.Unidades / d.UnidadesProducto ELSE 0 END)
           * COALESCE(NULLIF(d.Costo, 0), NULLIF(d.Precio, 0) * 0.65, 0)) AS valor_costo,
       SUM((...mismas cajas...) * COALESCE(d.Precio, 0)) AS valor_pvp
  FROM stock_operaciones o
  JOIN stock_operaciones_detalle d ON d.IDOperacion = o.IDOperacion
  JOIN stock_operaciones_motivos m ON m.idMotivoOpStock = o.idMotivoOpStock
 WHERE o.Sucursal = :sucursal
   AND o.FechaHora >= :inicio_mes AND o.FechaHora < :inicio_mes_siguiente
 GROUP BY m.idMotivoOpStock, m.descripcion, m.alta_baja;`,
    codigo: 'src/lib/legacy-db/mysql-kpis-mensuales.ts (queryBajasPorMotivo) · src/lib/legacy-db/motivos-baja.ts',
  },
  {
    id: 'kpi-facturacion',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Facturación neta del mes',
    definicion:
      'Total de los comprobantes de venta FV, TF y TK del mes, menos las notas de crédito del mes que referencian una de esas ventas (aunque la venta sea de otro mes). Las NC sin referencia (ajustes con obras sociales) no se descuentan. Importes con IVA, incluida la cobertura de obra social.',
    bases: ['onze_center'],
    tablas: ['factcabecera', 'factlineas'],
    criterios: ['Fechas en los ERP'],
    query: `-- Ventas
SELECT COUNT(*) AS comprobantes, SUM(fc.TotalComprobante) AS total
  FROM factcabecera fc
 WHERE fc.Sucursal = :sucursal AND fc.Tipo IN ('FV','TF','TK')
   AND fc.Emision >= :inicio_mes AND fc.Emision < :inicio_mes_siguiente;

-- NC vinculadas a una venta
SELECT COUNT(DISTINCT fc.IDComprobante) AS comprobantes, SUM(fl.Total) AS total
  FROM factlineas fl
  JOIN factcabecera fc ON fc.IDComprobante = fl.IDComprobante
  JOIN factcabecera r  ON r.IDGlobal = fl.RefIDGlobal AND r.Tipo IN ('FV','TF','TK')
 WHERE fc.Tipo = 'NC' AND fc.Sucursal = :sucursal
   AND fc.Emision >= :inicio_mes AND fc.Emision < :inicio_mes_siguiente;

-- neta = ventas - NC vinculadas`,
    codigo: 'src/lib/legacy-db/mysql-kpis-mensuales.ts (queryFacturacionMes)',
  },
  {
    id: 'kpi-bajas-facturacion',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Bajas sobre facturación',
    definicion:
      'Bajas a PVP ÷ facturación neta del mes. Se muestra el total de bajas y, aparte, solo las pérdidas efectivas (sin devoluciones recuperables ni ajustes).',
    bases: ['onze_center'],
    tablas: ['stock_operaciones', 'factcabecera'],
    query: `bajas_sobre_facturacion   = SUM(valor_pvp de bajas B) / facturacion_neta * 100
perdidas_sobre_facturacion = SUM(valor_pvp de bajas B clase 'perdida') / facturacion_neta * 100`,
    codigo: 'src/lib/kpis/kpis-mensuales.ts (ratios)',
  },
  {
    id: 'kpi-avance',
    pantalla: 'KPIs mensuales',
    ruta: '/kpis',
    indicador: 'Avance de inventario del trimestre',
    definicion:
      'Productos de la base del trimestre ya inventariados ÷ total de la base, por categoría macro. Psicotrópicos: se cuentan vueltas (total = productos × vueltas configuradas; inventariados = suma de vecesinventariado). Esperado = días hábiles transcurridos ÷ días hábiles del trimestre. En meses pasados se usa la foto guardada.',
    bases: ['gestionstock'],
    tablas: ['base_productos', 'base_productos_drogueria (sucursal 13)', 'vueltas de psicotrópicos por sucursal'],
    query: `-- admin_progreso_base_productos(:trimestre)   (migración 030)
SELECT bp.idsucursal,
       UPPER(BTRIM(bp.categoriamacro)) AS categoriamacro,
       COUNT(*) AS total,
       COUNT(*) FILTER (WHERE COALESCE(bp.vecesinventariado, 0) > 0) AS inventariados,
       SUM(GREATEST(COALESCE(bp.vecesinventariado, 0), 0)) AS suma_veces
  FROM base_productos bp
 WHERE bp.trimestre = :trimestre        -- p. ej. 'Q42026'
 GROUP BY 1, 2;`,
    codigo: 'src/lib/kpis/avance-inventario.ts · src/lib/inventario/agregados-informes.ts',
  },

  // ── Tablero sucursales ─────────────────────────────────────────────────────
  {
    id: 'tablero-avance',
    pantalla: 'Tablero sucursales',
    ruta: '/admin/tablero',
    indicador: 'Avance, Esperado y Desvío',
    definicion:
      'Avance = inventariados ÷ total de la base del trimestre (todas las macros). Esperado = días hábiles transcurridos del trimestre hasta el fin del mes elegido (o hoy) ÷ días hábiles del trimestre. Desvío = avance − esperado, en puntos. Mes en curso: base_productos de hoy. Mes pasado: foto en kpi_avance_inventario_mensual (si falta, avance actual marcado como aproximado).',
    bases: ['gestionstock'],
    tablas: ['base_productos', 'kpi_avance_inventario_mensual'],
    query: `Mes actual: admin_progreso_base_productos (igual que KPIs).
Mes pasado: SELECT por_macro FROM kpi_avance_inventario_mensual WHERE ym = :ym.
desvio = avance_pct - esperado_pct`,
    codigo: 'src/lib/kpis/tablero-sucursales.ts · src/lib/kpis/avance-inventario.ts',
  },
  {
    id: 'tablero-faltantes',
    pantalla: 'Tablero sucursales',
    ruta: '/admin/tablero',
    indicador: 'Faltantes $, Falt. % y s/ stock total',
    definicion:
      'Faltantes $ = suma de dif_negativa_costo de los controles cerrados del mes. Falt. % = faltantes ÷ valorizado de lo inventariado (mismo número que KPIs mensuales). s/ stock total = faltantes ÷ stock valorizado del mes: foto en kpi_stock_valorizado_mensual si el mes ya pasó; stock actual si está en curso o no hay foto (aproximado).',
    bases: ['gestionstock', 'onze_center'],
    tablas: ['controles_inventario', 'kpi_stock_valorizado_mensual', 'onze_center.stock'],
    criterios: ['Valorización guardada por control', 'Mes de una diferencia de inventario'],
    query: `SELECT sucursal_id,
       SUM(dif_negativa_costo) AS faltantes,
       SUM(dif_negativa_costo) / NULLIF(SUM(stock_controlado_costo), 0) * 100 AS falt_pct
  FROM controles_inventario
 WHERE estado = 'cerrado' AND fecha_fin BETWEEN :inicio_mes AND :fin_mes
 GROUP BY sucursal_id;
-- s/ stock total: faltantes / valor_costo del snapshot del mes (o stock actual)`,
    codigo: 'src/lib/kpis/tablero-sucursales.ts · src/lib/inventario/valorizar-control.ts · src/lib/kpis/kpis-mensuales.ts',
  },
  {
    id: 'tablero-bajas',
    pantalla: 'Tablero sucursales',
    ruta: '/admin/tablero',
    indicador: 'Bajas $ y Bajas %',
    definicion:
      'Bajas $ = bajas del mes clasificadas como pérdida efectiva (vencidos, roturas, uso interno, egreso de mercadería), a PVP. Las devoluciones recuperables van aparte. Bajas % = bajas $ ÷ facturación neta del mes.',
    bases: ['onze_center'],
    tablas: ['stock_operaciones', 'stock_operaciones_detalle', 'stock_operaciones_motivos', 'factcabecera'],
    query: `Misma consulta que «Bajas y altas de stock por motivo», agrupada por sucursal.
bajas_pct = SUM(valor_pvp, clase 'perdida') / facturacion_neta * 100`,
    codigo: 'src/lib/kpis/tablero-sucursales.ts · src/lib/legacy-db/motivos-baja.ts',
  },
  {
    id: 'tablero-vales',
    pantalla: 'Tablero sucursales',
    ruta: '/admin/tablero',
    indicador: 'Vales',
    definicion:
      'Cantidad de vales (comprobantes con al menos un producto que la sucursal quedó debiendo) generados en el mes, sin importar si ya se entregaron.',
    bases: ['onze_center'],
    tablas: ['factlineasptesentrega'],
    query: `SELECT SucOrigen AS sucursal_id, COUNT(DISTINCT IDComprobante) AS vales
  FROM factlineasptesentrega
 WHERE SucOrigen IN (:sucursales)
   AND FechaHoraFactura >= :inicio_mes AND FechaHoraFactura < :inicio_mes_siguiente
 GROUP BY SucOrigen;
-- Estado de cada línea: E entregado, P pendiente, C cancelado`,
    codigo: 'src/lib/legacy-db/mysql-kpis-mensuales.ts (queryValesPorSucursal)',
  },

  // ── Estado ─────────────────────────────────────────────────────────────────
  {
    id: 'estado-envios',
    pantalla: 'Estado',
    ruta: '/estado',
    indicador: 'Envíos sin recibir',
    definicion:
      'Envíos interfarmacia que le mandaron a la sucursal y todavía no confirmó como recibidos (estado 9 «ENVIADO A SUCURSAL»), desde el 01/06/2026.',
    bases: ['onze_center'],
    tablas: ['envios', 'envioslineas'],
    query: `SELECT IDEnvio, NumeroInterno, FechaEnvio, HoraEnvio, Descripcion, SucOrigen
  FROM envios
 WHERE SucDestino = :sucursal AND IDEstado = 9 AND FechaEnvio >= '2026-06-01';

SELECT IDEnvio, IDProducto, Cantidad, Unidades, UltimoCosto
  FROM envioslineas WHERE IDEnvio IN (:envios);`,
    codigo: 'src/lib/estado/pendientes-onze.ts',
  },
  {
    id: 'estado-vales',
    pantalla: 'Estado',
    ruta: '/estado',
    indicador: 'Pendientes de entrega (vales)',
    definicion:
      'Vales generados por la sucursal que siguen con productos sin entregar (Estado = P), desde el 01/06/2026.',
    bases: ['onze_center'],
    tablas: ['factlineasptesentrega'],
    query: `SELECT IDComprobante, Comprobante, FechaHoraFactura, IDProducto, Cantidad
  FROM factlineasptesentrega
 WHERE SucOrigen = :sucursal AND Estado = 'P' AND FechaHoraFactura >= '2026-06-01';`,
    codigo: 'src/lib/estado/pendientes-onze.ts',
  },
  {
    id: 'estado-facturas-sin-cargar',
    pantalla: 'Estado',
    ruta: '/estado',
    indicador: 'Facturas sin cargar en el ERP',
    definicion:
      'Facturas de droguería (Marrone, Del Sud, Americana, Cofarmen) emitidas hace 2 días o más que todavía no se cargaron en el ERP. Misma regla que «Facturas sin cargar en ERP» de Abastecimiento. Sin NC/ND, sin remitos de droguerías externas, sin COFA GLUCEMIA y sin anuladas o descartadas. La sucursal 13 (Droguería Marrone) es la 901 en Abastecimiento.',
    bases: ['Abastecimiento'],
    tablas: ['facturas_drogueria (sync de las 3:00)', 'sucursales'],
    query: `SELECT f.*
  FROM facturas_drogueria f
 WHERE f.sucursal_id = :sucursal            -- 901 para la droguería
   AND f.en_erp = FALSE
   AND f.anulada_at IS NULL AND f.descartada_at IS NULL
   AND f.drogueria IN ('marrone','delsud','monroe','cooperativa')
   AND f.tipo NOT IN ('NC','ND')
   AND COALESCE(f.motivo_canal,'') !~* '^(NC|N/C)\\M'
   AND NOT (f.drogueria <> 'marrone' AND f.tipo = 'RM')
   AND COALESCE(f.motivo_canal,'') !~* 'cofa\\s*glucemia'
   AND COALESCE(f.fecha_emision, f.primera_deteccion::date)
       <= (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - 2;`,
    codigo: 'src/lib/estado/facturas-sin-erp.ts',
  },
  {
    id: 'estado-cargadas-con-diferencia',
    pantalla: 'Estado',
    ruta: '/estado',
    indicador: 'Facturas cargadas con diferencia',
    definicion:
      'Comprobantes de compra emitidos en los últimos 21 días con al menos un producto cuyo recibido (CantidadRecibida) es distinto de lo facturado (Cantidad). No cuentan los packs recibidos por unidad: el pack se deduce del historial de 365 días (múltiplo exacto ×6 o más que se repite al menos 2 veces). Tampoco cuentan las facturas descartadas a mano. «Cargó» = usuario del ERP que cargó la compra.',
    bases: ['onze_center', 'plexdr', 'gestionstock', 'Abastecimiento'],
    tablas: [
      'onze_center.stocklotes + comprascabecera + proveedores + operadores',
      'plexdr.compraslineas + comprascabecera + proveedores + usuarios',
      'facturas_carga_descartadas (gestionstock)',
      'padron_final.proveedormarrone (Abastecimiento)',
    ],
    criterios: ['Fechas en los ERP'],
    query: `-- Sucursales (onze_center); se une por IDComprobante + Sucursal
SELECT sl.Sucursal, sl.IDComprobante, cc.IDProveedor, sl.IDProducto,
       sl.Cantidad AS facturado, sl.CantidadRecibida AS recibido, cc.IDUsuario
  FROM stocklotes sl
  JOIN comprascabecera cc ON cc.IDComprobante = sl.IDComprobante AND cc.Sucursal = sl.Sucursal
 WHERE cc.FechaEmision >= CURDATE() - INTERVAL 21 DAY
   AND sl.Cantidad <> sl.CantidadRecibida;

-- Droguería Marrone (plexdr); solo compras cerradas
SELECT cl.IDComprobante, cc.IDProveedor, cl.IDProducto,
       cl.Cantidad AS facturado, cl.CantidadRecibida AS recibido, cc.IDUsuario
  FROM compraslineas cl
  JOIN comprascabecera cc ON cc.IDComprobante = cl.IDComprobante
 WHERE cc.FechaEmision >= CURDATE() - INTERVAL 21 DAY
   AND cl.Cantidad <> cl.CantidadRecibida
   AND COALESCE(cc.Estado, 'C') = 'C';

-- Pack por proveedor y producto (365 días): el múltiplo con más "veces", si veces >= 2
SELECT cc.IDProveedor, sl.IDProducto, sl.CantidadRecibida DIV sl.Cantidad AS pack, COUNT(*) AS veces
  FROM comprascabecera cc
  JOIN stocklotes sl ON sl.IDComprobante = cc.IDComprobante AND sl.Sucursal = cc.Sucursal
 WHERE cc.FechaEmision >= CURDATE() - INTERVAL 365 DAY
   AND sl.Cantidad > 0 AND sl.CantidadRecibida >= sl.Cantidad * 6
   AND MOD(sl.CantidadRecibida, sl.Cantidad) = 0
 GROUP BY 1, 2, 3;
-- Una línea no cuenta si recibido = facturado × pack.`,
    codigo: 'src/lib/estado/facturas-con-diferencia.ts',
  },
  {
    id: 'estado-quiebres',
    pantalla: 'Estado',
    ruta: '/estado',
    indicador: 'Quiebres de stock y tasa',
    definicion:
      'Del último pedido diario de la sucursal (Abastecimiento). Quiebre = stock 0, sin unidades en tránsito, mínimo > 0 y que no sea de baja rotación (mínimo ≤ 1 y objetivo ≤ 2). Tasa = quiebres ÷ líneas con mínimo relevante. Los excluidos por Compras se listan aparte y no cuentan. El stock se actualiza en vivo desde el ERP.',
    bases: ['Abastecimiento', 'onze_center', 'plexdr'],
    tablas: [
      'pedidos, pedidos_detalle',
      'productos_excluidos_pedido(_sucursal)',
      'acciones_comerciales',
      'stock_anomalias_snapshot_sucursal (histórico)',
      'onze_center.stock / plexdr.stock (stock en vivo)',
    ],
    query: `-- Línea de pedidos_detalle del último pedido de la sucursal
quiebre        = stock = 0 AND en_transito <= 0 AND minimo > 0
                 AND NOT (minimo <= 1 AND objetivo <= 2)
baja_rotacion  = stock = 0 AND en_transito <= 0 AND minimo > 0
                 AND minimo <= 1 AND objetivo <= 2
stock_negativo = stock < 0
-- en_transito sale del texto "En tránsito (N u.)" de pedidos_detalle.alertas
tasa = quiebres / COUNT(líneas con minimo > 0 y no baja rotación)`,
    codigo: 'src/lib/estado/quiebres.ts',
  },

  // ── Informes ───────────────────────────────────────────────────────────────
  {
    id: 'informe-mensual-estadisticas',
    pantalla: 'Informe mensual',
    ruta: '/admin/informe-mensual',
    indicador: 'Productos inventariados, líneas con diferencia y vencimientos',
    definicion:
      'Por sucursal y mes: productos distintos contados en controles cerrados, líneas con diferencia (sin productos excluidos ni líneas excluidas a mano), vencimientos cargados y unidades vendidas de productos por vencer.',
    bases: ['gestionstock'],
    tablas: [
      'controles_inventario, controles_inventario_detalle',
      'controles_vencimientos, controles_vencimientos_detalle',
      'vencimientos_detalle_ventas',
    ],
    criterios: ['Mes de una diferencia de inventario', 'Diferencias excluidas a mano'],
    query: `-- admin_estadisticas_mensual_sucursal(:desde, :hasta, :excluir_productos)  (migración 044)
inv:  COUNT(*) de controles_inventario_detalle con con_diferencias = 1
      AND NOT excluida_metricas, de controles cerrados con fecha_fin en el mes
inv_prod: COUNT(DISTINCT producto_id_sistema) de controles cerrados en el mes
vc:   COUNT(*) de controles_vencimientos_detalle no eliminados con fecha_registro en el mes
vv:   SUM(cantidad_vendida) de vencimientos_detalle_ventas con created_at en el mes`,
    codigo: 'src/app/api/admin/informe-mensual/route.ts · supabase/migrations/044_excluir_diferencias_de_metricas.sql',
  },
  {
    id: 'informe-mensual-diferencias-valor',
    pantalla: 'Informe mensual',
    ruta: '/admin/informe-mensual',
    indicador: 'Diferencias valorizadas (positivas, negativas, neto)',
    definicion:
      'Por sucursal: suma de lo guardado al cerrar cada control del mes (dif_positiva_costo y dif_negativa_costo), igual que KPIs mensuales y el tablero, así los tres dan lo mismo. Las líneas con diferencia se cuentan del detalle; los controles sin valorizar se calculan en el momento con el costo actual. El listado línea por línea («Diferencias en cajas») sí valoriza cada línea con el costo actual, porque el monto guardado es por control.',
    bases: ['gestionstock', 'onze_center'],
    tablas: ['controles_inventario', 'controles_inventario_detalle', 'onze_center.medicamentos'],
    criterios: [
      'Mes de una diferencia de inventario',
      'Valorización guardada por control',
      'Productos baratos',
      'Diferencias excluidas a mano',
    ],
    query: `SELECT sucursal_id,
       SUM(dif_positiva_costo) AS valor_positivo,
       SUM(dif_negativa_costo) AS valor_negativo,
       SUM(dif_positiva_costo) - SUM(dif_negativa_costo) AS valor_neto
  FROM controles_inventario
 WHERE estado = 'cerrado'
   AND fecha_fin BETWEEN :inicio_mes AND :fin_mes   -- hora Argentina
   AND valorizado_at IS NOT NULL
 GROUP BY sucursal_id;`,
    codigo: 'src/lib/inventario/informe-mensual-diferencias-cajas.ts (cargarDiferenciasCajasValorPorSucursal)',
  },
  {
    id: 'informe-mensual-bajas',
    pantalla: 'Informe mensual',
    ruta: '/admin/informe-mensual',
    indicador: 'Bajas de stock',
    definicion:
      'Bajas (motivos con alta_baja = B) por sucursal y mes según la fecha de carga de la operación, valorizadas al costo de la línea (o Precio × 0,65). Misma fuente que KPIs mensuales.',
    bases: ['onze_center'],
    tablas: ['stock_operaciones', 'stock_operaciones_detalle', 'stock_operaciones_motivos'],
    criterios: ['Fechas en los ERP'],
    query: `SELECT o.Sucursal, DATE_FORMAT(o.FechaHora, '%Y-%m') AS ym,
       COUNT(*) AS movimientos, SUM(d.Cantidad) AS cajas, SUM(d.Unidades) AS unidades,
       SUM(cajas_equivalentes * COALESCE(NULLIF(d.Costo,0), NULLIF(d.Precio,0) * 0.65, 0)) AS valor
  FROM stock_operaciones o
  JOIN stock_operaciones_detalle d ON d.IDOperacion = o.IDOperacion
  JOIN stock_operaciones_motivos m ON m.idMotivoOpStock = o.idMotivoOpStock
 WHERE m.alta_baja = 'B' AND o.FechaHora >= :desde AND o.FechaHora < :hasta
 GROUP BY 1, 2;`,
    codigo: 'src/lib/legacy-db/mysql-bajas-stock.ts',
  },
  {
    id: 'informe-mensual-vales',
    pantalla: 'Informe mensual',
    ruta: '/admin/informe-mensual',
    indicador: 'Vales por mes (tendencia)',
    definicion:
      'Vales generados por mes sumando las sucursales, con su estado: pendiente (le queda algún producto sin entregar), entregado o cancelado.',
    bases: ['onze_center'],
    tablas: ['factlineasptesentrega'],
    query: `SELECT DATE_FORMAT(FechaHoraFactura, '%Y-%m') AS ym,
       COUNT(*) AS vales,
       SUM(p > 0) AS pendientes, SUM(p = 0 AND e > 0) AS entregados, SUM(p = 0 AND e = 0) AS cancelados
  FROM (SELECT FechaHoraFactura, IDComprobante,
               SUM(Estado = 'E') AS e, SUM(Estado = 'P') AS p
          FROM factlineasptesentrega
         WHERE SucOrigen IN (:sucursales) AND FechaHoraFactura >= :desde AND FechaHoraFactura < :hasta
         GROUP BY DATE_FORMAT(FechaHoraFactura, '%Y-%m'), IDComprobante) v
 GROUP BY ym;`,
    codigo: 'src/lib/legacy-db/mysql-kpis-mensuales.ts (queryValesPorMes)',
  },
  {
    id: 'resumen-trimestral',
    pantalla: 'Resumen trimestral',
    ruta: '/admin/resumen-trimestral',
    indicador: 'Avance por trimestre, productos con diferencia y vencimientos',
    definicion:
      'Por sucursal y trimestre: avance de la base (igual que KPIs), productos distintos con diferencia en controles de sucursal y de auditoría (por separado), productos cargados en vencimientos y métricas de vencidos.',
    bases: ['gestionstock'],
    tablas: ['base_productos', 'controles_inventario(_detalle)', 'controles_vencimientos(_detalle)'],
    criterios: ['Productos baratos', 'Diferencias excluidas a mano'],
    query: `-- admin_progreso_base_productos(:trimestre)                         (avance)
-- admin_productos_con_diferencia_por_sucursal(:desde, :hasta, :auditoria, :excluir)
SELECT ci.sucursal_id, COUNT(DISTINCT d.producto_id_sistema)
  FROM controles_inventario_detalle d
  JOIN controles_inventario ci ON ci.id = d.control_id
 WHERE ci.estado = 'cerrado' AND d.con_diferencias = 1 AND NOT d.excluida_metricas
   AND ci.fecha_fin BETWEEN :desde AND :hasta
   AND (ci.origen = 'Auditoria' OR ci.tipo IN ('auditoria','ocasional_auditoria',
        'auditoria_integral','auditoria_sorpresa')) = :auditoria
 GROUP BY ci.sucursal_id;`,
    codigo: 'src/app/api/admin/resumen-trimestral/route.ts · src/lib/inventario/trimestre-base.ts',
  },
  {
    id: 'incidencias',
    pantalla: 'Incidencias',
    ruta: '/admin/incidencias',
    indicador: 'Productos con más diferencias',
    definicion:
      'Ranking de productos que más veces aparecieron con diferencia en controles cerrados del período: veces, controles, faltantes, sobrantes y diferencia acumulada. Se valoriza con el costo actual de onze_center.',
    bases: ['gestionstock', 'onze_center'],
    tablas: ['controles_inventario', 'controles_inventario_detalle', 'onze_center.medicamentos'],
    criterios: ['Diferencias excluidas a mano', 'Valorización de una diferencia'],
    query: `-- admin_incidencias_productos(:desde, :hasta, :sucursal, :limite)   (migración 044)
SELECT ci.sucursal_id, d.producto_id_sistema,
       COUNT(*) AS veces, COUNT(DISTINCT d.control_id) AS controles,
       COUNT(*) FILTER (WHERE dif_cajas < 0 OR (dif_cajas = 0 AND dif_unid < 0)) AS faltantes,
       COUNT(*) FILTER (WHERE dif_cajas > 0 OR (dif_cajas = 0 AND dif_unid > 0)) AS sobrantes,
       SUM(dif_cajas), SUM(dif_unid)
  FROM controles_inventario_detalle d
  JOIN controles_inventario ci ON ci.id = d.control_id
 WHERE ci.estado = 'cerrado' AND d.con_diferencias = 1 AND NOT d.excluida_metricas
   AND ci.fecha_fin BETWEEN :desde AND :hasta
 GROUP BY 1, 2
 ORDER BY veces DESC, controles DESC
 LIMIT :limite;`,
    codigo: 'src/lib/inventario/incidencias.ts',
  },
  {
    id: 'resumen-diferencias',
    pantalla: 'Resumen de diferencias',
    ruta: '/inventario/diferencias-resumen',
    indicador: 'Líneas con diferencia, monto y estado del ajuste',
    definicion:
      'Pantalla operativa: lista las líneas con diferencia de controles cerrados de la sucursal en el período (por defecto 60 días), con su monto a PVP del día del control (no el de hoy) y si están ajustadas o pendientes. Si el producto no tiene precio en Plex el monto queda vacío. Muestra todos los productos, incluidas las diferencias excluidas de KPIs (marcadas), pero estas no suman al monto total.',
    bases: ['gestionstock', 'plexdr'],
    tablas: [
      'controles_inventario',
      'controles_inventario_detalle',
      'plexdr.productoscostos (PVP: PrecioAlfabeta de la última lista con fecha <= día del control)',
    ],
    query: `SELECT d.*, ci.tipo, ci.origen, ci.fecha_fin
  FROM controles_inventario_detalle d
  JOIN controles_inventario ci ON ci.id = d.control_id
 WHERE ci.estado = 'cerrado' AND ci.sucursal_id = :sucursal
   AND ci.fecha_fin BETWEEN :desde AND :hasta
   AND d.con_diferencias = 1;
-- PVP del día del control (productoscostos guarda una lista por producto y fecha):
SELECT pc.PrecioAlfabeta
  FROM productoscostos pc
 WHERE pc.IDProducto = :producto
   AND pc.Fecha = (SELECT MAX(Fecha) FROM productoscostos
                    WHERE IDProducto = :producto AND Fecha <= :fecha_control);
-- monto = PVP × (dif cajas + dif unidades / unidades por caja)
-- Ajuste: 'ajustado' si ajustado = 1; 'pendiente' si tiene diferencia y no está ajustado`,
    codigo: 'src/lib/inventario/diferencias-resumen-carga.ts',
  },
  {
    id: 'por-vencer-monto',
    pantalla: 'Por vencer',
    ruta: '/vencimientos/por-vencer',
    indicador: 'Monto total por vencer',
    definicion:
      'Cajas que quedan de los productos cargados en vencimientos × PVP de hoy (última lista de Plex). Usa el precio actual porque es mercadería que todavía está a la venta. Los productos sin precio en Plex no suman.',
    bases: ['gestionstock', 'plexdr'],
    tablas: ['controles_vencimientos', 'controles_vencimientos_detalle', 'plexdr.productoscostos'],
    query: `-- PVP vigente (lista más reciente de cada producto)
SELECT pc.IDProducto, MAX(pc.PrecioAlfabeta) AS precio
  FROM productoscostos pc
  JOIN (SELECT IDProducto, MAX(Fecha) AS ultima
          FROM productoscostos WHERE IDProducto IN (:productos) GROUP BY IDProducto) u
    ON u.IDProducto = pc.IDProducto AND u.ultima = pc.Fecha
 GROUP BY pc.IDProducto;
-- monto_total = SUM(precio × cantidad restante)`,
    codigo: 'src/lib/vencimientos-por-vencer-list.ts · src/lib/legacy-db/plexdr-precios.ts',
  },
  {
    id: 'padron-compra-centralizado-exclusiva',
    pantalla: 'Padrón productos',
    ruta: '/admin/padron-productos',
    indicador: 'Compra: centralizado y compra exclusiva',
    definicion:
      'Columnas de padron_final que define la app de Abastecimiento (desde el 09/12/2026) y que acá se editan en el editor, la edición masiva y la importación de Excel. centralizado: S = se compra por la app de Abastecimiento (por defecto); N = no entra al pedido calculado ni se puede sugerir o agregar a mano (sí se mueve en distribuciones). compra_exclusiva: TODAS (por defecto) o uno o más códigos de droguería separados por coma; si ninguna de esas tiene stock, no se pide en otra. El orden de los códigos no importa.',
    bases: ['Abastecimiento'],
    tablas: ['padron_final', 'droguerias_codigo_compra'],
    criterios: [
      'La base valida y normaliza con el trigger trg_padron_final_validar_compra: mayúsculas y solo A-Z / 0-9 (se descartan espacios y signos; una letra acentuada también se descarta, así que «Cofarmén» es inválido), alias → código principal, sin repetidos; vacío → S / TODAS. Un valor inválido rechaza el INSERT/UPDATE (SQLSTATE 23514).',
      'La app repite esa validación antes de guardar para avisar con claridad; en la importación, un código inválido queda como error de la vista previa y no frena el resto.',
      'Códigos válidos (y alias): los de droguerias_codigo_compra, que se administran en Abastecimiento → Parámetros droguerías. La app los relee cada minuto.',
      'Un producto que pasa a centralizado = N deja de calcularse en el pedido desde la corrida diaria de las 3:00.',
    ],
    query: `-- Códigos de droguería válidos
SELECT nombre, codigo, alias FROM droguerias_codigo_compra ORDER BY nombre;

-- Productos que no se compran por la app o con compra exclusiva
SELECT idproducto, producto, presentacion, centralizado, compra_exclusiva
  FROM padron_final
 WHERE centralizado = 'N' OR compra_exclusiva <> 'TODAS';`,
    codigo: 'src/lib/padron/compra-droguerias.ts · src/lib/padron/droguerias-compra-db.ts',
  },
];
