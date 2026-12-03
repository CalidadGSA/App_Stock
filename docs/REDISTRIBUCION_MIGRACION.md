# Redistribución entre sucursales — especificación para migrar

Vista **Redistribución** de gestionstock (`/redistribucion`), sacada de esta app el 26/10/2026
para implementarla en otra. Este documento alcanza para rehacerla: reglas, fuentes de datos,
consultas, algoritmo de reparto, API y pantalla. Al final está el código de referencia de la
lógica (TypeScript, Node).

La vista tiene dos partes:

1. **Consultar un producto**: se busca por nombre, troquel o código de barras y se ve, en todas
   las sucursales, el stock, mínimo, objetivo, sugerido, lo que viene en camino y cuánto le
   falta o le sobra a cada una.
2. **Redistribución**: los productos que la sucursal tiene en sobrestock y que otra sucursal
   necesita, con cuánto mandarle a cada una.

---

## 1. Reglas

### 1.1 Sobrestock (quién puede mandar)

Una sucursal tiene **sobrestock** de un producto cuando:

```
stock > objetivo × 2          (REDISTRIBUCION_FACTOR_SOBRESTOCK = 2)
y stock > 0
```

Puede mandar **lo que pasa del objetivo**: se queda con su objetivo cubierto.

```
excedente = min(stock_noche − objetivo, stock_actual − objetivo)    (piso 0, entero)
```

- `stock_noche` es el del cálculo nocturno (`pedidos_detalle.stock_sucursal`).
- `stock_actual` es el de este momento en el ERP (Onze). Si bajó desde la noche (se vendió), el
  excedente baja. Si subió, **no** sube: el cálculo es conservador, en el peor caso propone
  mandar de menos.
- Un producto con objetivo 0 y stock > 0 es sobrestock en su totalidad (no se espera venderlo).

> Ojo: el pedido original fue "(stock × 2) > objetivo". Se interpretó como `stock > 2 × objetivo`,
> porque la fórmula literal marcaba como sobrestock a productos por debajo del objetivo (stock 3,
> objetivo 5 → 6 > 5). El factor es una constante; si se quiere otra regla se cambia ahí.

### 1.2 Necesidad (quién recibe)

Una sucursal **necesita** un producto cuando su pedido del día tiene una **línea comprable** con
sugerido > 0:

```
sugerido = GREATEST(0, COALESCE(cantidad_final, cantidad_sugerida, 0)) > 0
AND COALESCE(estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
AND COALESCE(excluido_pedido, FALSE) = FALSE
AND COALESCE(ultimo_precio, 0) > 1          -- precio ≤ 1 = servicios, bonos, etc.
```

Se le manda **como mucho**:

```
necesita = max(0, sugerido − en_camino − entro_desde_la_noche)
```

| Término | Qué es | De dónde sale |
|---|---|---|
| `sugerido` | Lo que el pedido de hoy propone comprar | `pedidos_detalle` (Abastecimiento) |
| `en_camino` | Envíos de **otras sucursales** ya despachados y sin recibir | Onze: `envios` con `IDEstado = 9` (ENVIADO A SUCURSAL), `SucDestino` = la sucursal, desde 2026-06-01 |
| `entro_desde_la_noche` | `max(0, stock_actual − stock_noche)` | Onze `stock` vs. `pedidos_detalle.stock_sucursal` |

**Tránsito de droguería:** el sugerido de Abastecimiento **ya lo descuenta** (verificado el
26/10/2026: de 1.491 líneas con tránsito en Central, ninguna sugiere comprar algo que el tránsito
ya cubre). No hay que restarlo de nuevo.

**Envíos entre sucursales:** Abastecimiento **no** los cuenta como tránsito. Sin restarlos, la
redistribución vuelve a proponer lo que otra sucursal ya mandó (había 6 casos el 26/10).
Restarlos también resuelve los envíos hechos desde esta misma pantalla: al despachar, el destino
deja de necesitarlo y al origen le baja el stock.

### 1.3 Reparto

El reparto es **uno solo para toda la cadena**, no por sucursal; si no, dos sucursales con
sobrestock le mandan lo mismo a una tercera. Producto por producto:

1. **Destinos** ordenados: primero los que están en 0 o en negativo (`stock_noche ≤ 0`), después
   el que más necesita (`necesita` descendente).
2. **Orígenes** ordenados: el que más excedente tiene primero.
3. Cada origen, en orden, reparte su excedente entre los destinos en orden:
   `cantidad = min(lo que le queda al origen, lo que le falta al destino)`. Lo asignado se descuenta
   del destino, así el siguiente origen no lo repite.
4. Un origen nunca se manda a sí mismo.

Resultado por sucursal de origen: lista de productos con `a_enviar` (≤ excedente) y los destinos
con su cantidad. Orden de la lista: valor a enviar (`a_enviar × costo_unitario`) descendente.

Invariantes (sirven para testear):

- Ningún destino recibe más que su `necesita`, sumando todos los orígenes.
- Ningún origen manda más que su `excedente`.
- La suma de `a_enviar` de un producto ≤ suma de `necesita` de ese producto.

### 1.4 Si el ERP (Onze) no responde

- Sin stock actual de los orígenes: se usa el excedente de la noche y se avisa ("Stock *").
- Sin envíos en camino de los destinos: **no se reparte nada** y se muestra el error. No se
  pueden proponer envíos que quizás ya se hicieron.

### 1.5 Consulta de un producto: "le falta / sobra"

Para cada sucursal, con el pedido de hoy:

```
stock    = stock_actual (Onze) si hay, si no stock_noche
sobrante = max(0, stock − objetivo)
falta    = max(0, objetivo − max(0, stock) − transito_drogueria − en_camino)
```

`transito_drogueria` sale del texto `En tránsito (N u.)` de `pedidos_detalle.alertas` (ver 2.3).
El stock negativo cuenta como 0 para `falta`, para no inflarla.

Orden de la tabla:

1. Las sucursales con `sobrante > 0`, de mayor a menor sobrante (son las que pueden mandar).
2. El resto, de mayor a menor `falta`.
3. Al final, las que no tienen el producto en el pedido de hoy ("No figura en su pedido de hoy").

Colores del stock: verde si `stock > objetivo × 2` (sobrestock, mismo criterio que el reparto);
rojo si `stock ≤ 0`. Una sucursal puede decir "sobran" sin ser sobrestock (stock entre objetivo
y 2 × objetivo): está bien así, y la leyenda de la tabla lo aclara.

---

## 2. Fuentes de datos

### 2.1 PostgreSQL de Abastecimiento

`pedidos` y `pedidos_detalle`: las mismas tablas que usa la especificación de quiebres.
Columnas usadas de `pedidos_detalle`: `pedido_id`, `producto_id`, `nombre_producto`, `codebar`,
`proveedor_nombre`, `categoria_macro`, `stock_sucursal`, `stock_minimo_arr`, `stock_objetivo_arr`,
`cantidad_final`, `cantidad_sugerida`, `ultimo_precio`, `estado_linea`, `excluido_pedido`,
`alertas`.

`padron_final`: para buscar el producto por nombre, troquel o código de barras (sección 4.1).

### 2.2 Pedido de hoy de cada sucursal

El pedido del **día en curso en hora Argentina**, en `borrador` o `en_revision`. Si una sucursal
tiene más de uno, el de más líneas comprables. Una sucursal sin pedido de hoy no manda ni recibe
(se muestra "Todavía no se calculó el pedido de hoy").

```sql
WITH candidatos AS (
  SELECT p.pedido_id, p.sucursal_id, p.sucursal_nombre, p.fecha_generacion,
         (p.fecha_generacion AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AS dia,
         COUNT(d.pedido_id)::int AS lineas_comprables
    FROM pedidos p
    LEFT JOIN pedidos_detalle d
      ON d.pedido_id = p.pedido_id
     AND COALESCE(d.cantidad_final, d.cantidad_sugerida, 0) > 0
     AND COALESCE(d.estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
     AND COALESCE(d.excluido_pedido, FALSE) = FALSE
   WHERE p.estado IN ('borrador', 'en_revision')
     AND (p.fecha_generacion AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
         = (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
   GROUP BY p.pedido_id, p.sucursal_id, p.sucursal_nombre, p.fecha_generacion
)
SELECT DISTINCT ON (sucursal_id) pedido_id, sucursal_id, sucursal_nombre, dia
  FROM candidatos
 ORDER BY sucursal_id, lineas_comprables DESC, fecha_generacion DESC;
```

A partir de acá, `<PEDIDOS_HOY>` es esta consulta.

### 2.3 Unidades en tránsito (droguería)

`pedidos_detalle` no tiene columna de tránsito: el cálculo nocturno deja `En tránsito (N u.)` en
`alertas`, entre otros textos separados por ` | `. Se busca el patrón ("tr.nsito" para no
depender de cómo venga codificada la "á"):

```ts
const REGEX_TRANSITO = /tr.nsito \((\d+) u\.\)/i;
export function enTransitoDeAlertas(alertas: string | null | undefined): number {
  const m = REGEX_TRANSITO.exec(String(alertas ?? ''));
  return m ? Math.max(0, Math.trunc(Number(m[1]))) : 0;
}
```

### 2.4 Onze (MySQL, ERP de sucursales)

| Tabla | Columnas | Uso |
|---|---|---|
| `stock` | `Sucursal`, `IDProducto`, `Cantidad` (cajas) | Stock actual. Sin fila = 0. |
| `envios` | `IDEnvio`, `SucDestino`, `IDEstado`, `FechaEnvio` | `IDEstado = 9` = ENVIADO A SUCURSAL (despachado, sin recibir) |
| `envioslineas` | `IDEnvio`, `IDProducto`, `Cantidad` | Productos del envío |

Envíos en camino hacia una sucursal:

```sql
SELECT l.IDProducto, SUM(l.Cantidad) AS cajas
  FROM envios e JOIN envioslineas l ON l.IDEnvio = e.IDEnvio
 WHERE e.SucDestino = ? AND e.IDEstado = 9 AND e.FechaEnvio >= '2026-06-01'
   AND l.IDProducto IN (?)
 GROUP BY l.IDProducto;
```

El corte `2026-06-01` evita envíos viejos que nunca se cerraron.

Las cantidades son **cajas**: las unidades sueltas (`stock.Unidades`) no se tienen en cuenta.

---

## 3. Consulta del reparto

Una sola consulta trae orígenes (`D`) y destinos (`R`) de todos los pedidos de hoy, limitada a los
productos que tienen las dos puntas en sucursales distintas (~3.300 productos, ~14.000 filas de
origen el 26/10/2026):

```sql
WITH ped AS (<PEDIDOS_HOY>),
nec AS (
  SELECT e.sucursal_id, e.sucursal_nombre, d.producto_id::text AS producto_id,
         COALESCE(d.stock_sucursal, 0) AS stock,
         GREATEST(0, COALESCE(d.cantidad_final, d.cantidad_sugerida, 0)) AS sugerido
    FROM ped e
    JOIN pedidos_detalle d
      ON d.pedido_id = e.pedido_id
     AND COALESCE(d.cantidad_final, d.cantidad_sugerida, 0) > 0
     AND COALESCE(d.estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
     AND COALESCE(d.excluido_pedido, FALSE) = FALSE
   WHERE COALESCE(d.ultimo_precio, 0) > 1
),
dona AS (
  SELECT e.sucursal_id, d.producto_id::text AS producto_id,
         d.nombre_producto, d.codebar, d.proveedor_nombre, d.categoria_macro,
         COALESCE(d.stock_sucursal, 0) AS stock,
         COALESCE(d.stock_objetivo_arr, 0) AS objetivo,
         GREATEST(0, COALESCE(d.ultimo_precio, 0)) AS costo_unitario
    FROM ped e
    JOIN pedidos_detalle d ON d.pedido_id = e.pedido_id
   WHERE COALESCE(d.ultimo_precio, 0) > 1
     AND COALESCE(d.stock_sucursal, 0) > 0
     AND COALESCE(d.stock_sucursal, 0) > COALESCE(d.stock_objetivo_arr, 0) * 2
     AND EXISTS (SELECT 1 FROM nec
                  WHERE nec.producto_id = d.producto_id::text AND nec.sucursal_id <> e.sucursal_id)
)
SELECT 'D' AS lado, sucursal_id, NULL AS sucursal_nombre, producto_id, nombre_producto, codebar,
       proveedor_nombre, categoria_macro, stock, objetivo, costo_unitario, NULL::numeric AS sugerido
  FROM dona
UNION ALL
SELECT 'R', n.sucursal_id, n.sucursal_nombre, n.producto_id, NULL, NULL, NULL, NULL,
       n.stock, NULL, NULL, n.sugerido
  FROM nec n
 WHERE EXISTS (SELECT 1 FROM dona
                WHERE dona.producto_id = n.producto_id AND dona.sucursal_id <> n.sucursal_id);
```

Notas:

- Del lado de origen **no** se filtra por `estado_linea` ni `excluido_pedido`: una línea eliminada
  del pedido sigue teniendo stock en la sucursal.
- Después se ajusta con Onze (stock actual de orígenes y destinos, envíos en camino de los
  destinos), consultando por sucursal en bloques de 1.000 productos.

**Rendimiento y caché:** el cálculo completo tarda ~8 s. Se guarda en memoria **10 minutos**,
compartido por todas las sucursales (el reparto es global), con una sola ejecución a la vez si
llegan varias solicitudes juntas. Se invalida si cambió el día. Un envío hecho desde la pantalla
puede tardar hasta 10 minutos en reflejarse.

---

## 4. Consulta de un producto

### 4.1 Búsqueda

Sobre `padron_final`, solo productos activos (`Activo = S`), mínimo 2 caracteres, hasta 30
resultados:

1. **Coincidencia exacta** por id de producto, troquel, código de barras o códigos de barras
   alternativos. El troquel se compara **sin ceros a la izquierda** de los dos lados (el usuario
   suele tipear "0123456" y en el padrón está "123456", o al revés).
2. Si faltan resultados, **ILIKE** `%texto%` sobre nombre/descripción, troquel y códigos, ordenado
   por nombre. Si el troquel tipeado empieza con 0, también se busca sin el 0.

Cada resultado muestra nombre + presentación, código de barras, troquel y laboratorio. En la
pantalla, la búsqueda se dispara 300 ms después de dejar de tipear, y una respuesta vieja no pisa
a una nueva.

### 4.2 Datos del producto en todas las sucursales

```sql
WITH ped AS (<PEDIDOS_HOY>)
SELECT e.sucursal_id, e.sucursal_nombre, e.dia,
       d.producto_id IS NOT NULL AS en_pedido,
       d.nombre_producto,
       COALESCE(d.stock_sucursal, 0)     AS stock,
       COALESCE(d.stock_minimo_arr, 0)   AS minimo,
       COALESCE(d.stock_objetivo_arr, 0) AS objetivo,
       CASE WHEN COALESCE(d.cantidad_final, d.cantidad_sugerida, 0) > 0
             AND COALESCE(d.estado_linea, 'pendiente') NOT IN ('eliminado', 'aprobado')
             AND COALESCE(d.excluido_pedido, FALSE) = FALSE
            THEN GREATEST(0, COALESCE(d.cantidad_final, d.cantidad_sugerida, 0)) ELSE 0 END AS sugerido,
       d.alertas
  FROM ped e
  LEFT JOIN pedidos_detalle d ON d.pedido_id = e.pedido_id AND d.producto_id::text = $1
 ORDER BY e.sucursal_id;
```

Más, en Onze, para ese producto en todas las sucursales:

```sql
SELECT Sucursal, Cantidad FROM stock WHERE IDProducto = ?;

SELECT e.SucDestino, SUM(l.Cantidad) AS cajas
  FROM envios e JOIN envioslineas l ON l.IDEnvio = e.IDEnvio
 WHERE l.IDProducto = ? AND e.IDEstado = 9 AND e.FechaEnvio >= '2026-06-01'
 GROUP BY e.SucDestino;
```

Tarda ~3 s. Si Onze no responde, se muestra el stock de la noche con un aviso.

---

## 5. API (como estaba en gestionstock)

Las dos rutas usan el mismo permiso que la vista Estado.

| Ruta | Devuelve |
|---|---|
| `GET /api/redistribucion[?sucursal_id=N]` | `{ data: { sucursal_id, sucursal_nombre, puede_elegir_sucursal, sucursal_sesion, redistribucion } }` |
| `GET /api/redistribucion/producto?q=texto` | `{ data: [{ producto_id, nombre, codigo_barras, troquel, laboratorio }] }` |
| `GET /api/redistribucion/producto?producto_id=N` | `{ data: ConsultaProducto }` (tipo en el anexo) |

`redistribucion` es una sección con estado:

```ts
type Seccion<T> = { estado: 'ok'; data: T } | { estado: 'unavailable' | 'no_aplica'; error: string };
```

- `no_aplica`: la droguería (no tiene pedido de Abastecimiento).
- `unavailable`: falló la base o Onze; `error` dice por qué.

### 5.1 Permisos y sucursal

- Permiso `estado.sucursal`: superadmin, admin, responsable de sucursal y los roles con KPIs
  mensuales.
- La sucursal sale **de la sesión**. Solo admin/superadmin pueden pasar `?sucursal_id=N` (con
  selector en la pantalla). Para el resto, un `sucursal_id` distinto del de la sesión es **403**.
- La consulta de producto muestra los números de **todas** las sucursales a cualquiera con el
  permiso. Así se pidió: es para saber a quién pedirle o a quién mandarle.

---

## 6. Pantalla

**Encabezado:** título "Redistribución", nombre de la sucursal y selector de sucursal (solo admin).

**Tarjeta "Consultar un producto"** (arriba):

- Buscador "Nombre, troquel o código de barras" con lista desplegable de resultados.
- Al elegir un producto: nombre, código, troquel, laboratorio y fecha del pedido. Debajo, una
  tabla por sucursal:

| Columna | Valor |
|---|---|
| Sucursal | nombre; la propia resaltada con "(tu sucursal)" |
| Stock | actual (tooltip con el de la noche si cambió); verde si > 2 × objetivo, rojo si ≤ 0 |
| Mínimo / Objetivo / Sugerido | del pedido de hoy; "No figura en su pedido de hoy" si no está |
| En camino | "N de droguería · M de otra sucursal" o "—" |
| Le falta / sobra | "sobran N" (verde) o "faltan N" (rojo) o "—" (sección 1.5) |

**Tarjeta "Redistribución"** (debajo):

- Texto que explica la regla (sobrestock = más del doble del objetivo; se manda lo que pasa del
  objetivo; tope = sugerido menos lo que va en camino; primero las que están en 0; reparto único).
- Totales: productos, unidades, valor a costo.
- Filtros: búsqueda (id, nombre, código, proveedor) y **destino**. Con un destino elegido, cada
  producto muestra solo lo que va a esa sucursal: sirve para armar el envío.
- Tabla: Producto (nombre, código, proveedor) | Stock | Objetivo | **Enviar** | **A dónde** |
  Valor. En "A dónde", una línea por destino: "2 → SANTA ANA III (tiene 0, pide 2, ya van 1 de otra
  sucursal)", en rojo si el destino está en 0.

---

## 7. Casos borde

| Caso | Qué hacer |
|---|---|
| Sucursal sin pedido de hoy | No manda ni recibe; aviso "Todavía no se calculó el pedido de hoy" |
| Droguería | No aplica |
| Origen con objetivo 0 y stock > 0 | Puede mandar todo |
| Origen que vendió desde la noche | El excedente se recorta con el stock actual |
| Destino con stock negativo | Va primero, como los que están en 0 |
| Destino al que ya le mandaron (envío sin recibir) | Se descuenta de lo que necesita |
| Destino al que le entró mercadería desde la noche | Se descuenta lo que subió el stock |
| Producto que viene de droguería al destino | Ya descontado en el sugerido |
| Producto que viene de droguería al **origen** | No se suma al excedente (conservador) |
| Onze caído | Sin reparto (error); la consulta muestra el stock de la noche con aviso |
| Línea con precio ≤ 1 | No se lee |

---

## 8. Números de referencia (26/10/2026)

Para comparar la primera versión migrada, **el mismo día y a la misma hora** (los números se
mueven con las ventas y los envíos):

- Sobrestock con alguien que lo necesita: ~3.300 productos, ~14.400 filas de origen.
- Unidades a redistribuir en la cadena: **11.636**.
- Central: 487 productos, 1.652 unidades.
- MEGA: 345 productos, 949 unidades.
- Santa Ana II: 224 productos, 492 unidades.
- Consulta de DERMAGLOS DELICADA FRAGANCIA cr.x 200 g (id 1000900074): Central stock 24 /
  objetivo 6 (sobran 18), MEGA 15 / 3 (sobran 12), Santa Ana III 6 / 10 con sugerido 4 (faltan 4),
  Padre Vázquez −1 / 1 con sugerido 4.

---

## 9. Pendiente / ideas

- El sugerido del destino es el de su pedido a droguería. Si la sucursal recibe por
  redistribución y además compra, le llega dos veces. Habría que descontar lo redistribuido del
  pedido, o avisarle al que compra.
- No hay registro de qué se aceptó mandar: la pantalla propone y el envío se hace en Onze.
  Recién cuando el envío está en estado 9 se descuenta del destino.

---

## Anexo A — Código de referencia del reparto (TypeScript)

Dependencias que hay que reemplazar en la otra app: `getPadronPool()` (pool de `pg` a la base de
Abastecimiento) y `getOnzePool()` (pool de `mysql2/promise` a Onze, que expande `IN (?)` con
arrays). `PEDIDOS_HOY` es la consulta de 2.2.

```ts
export const REDISTRIBUCION_FACTOR_SOBRESTOCK = 2;
const CACHE_MS = 10 * 60 * 1000;
const ESTADO_ENVIO_ENVIADO = 9;
const DESDE_PENDIENTES = '2026-06-01';

type Donante = {
  sucursal_id: number; producto_id: string; nombre_producto: string; codebar: string | null;
  proveedor_nombre: string | null; categoria_macro: string | null;
  stock: number; stock_actual: number | null; objetivo: number; excedente: number; costo_unitario: number;
};
type Receptor = {
  sucursal_id: number; sucursal_nombre: string; producto_id: string;
  stock: number; sugerido: number; en_camino: number; necesita: number;
};
export type DestinoRedistribucion = {
  sucursal_id: number; sucursal_nombre: string; cantidad: number;
  stock: number; sugerido: number; en_camino: number; necesita: number;
};
export type ProductoRedistribucion = {
  producto_id: string; nombre_producto: string; codebar: string | null;
  proveedor_nombre: string | null; categoria_macro: string | null;
  stock: number; stock_actual: number | null; objetivo: number; excedente: number;
  costo_unitario: number; a_enviar: number; destinos: DestinoRedistribucion[];
};

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };

function agrupar<T>(xs: T[], clave: (x: T) => string | number): Map<string | number, T[]> {
  const m = new Map<string | number, T[]>();
  for (const x of xs) { const k = clave(x); const l = m.get(k) ?? []; l.push(x); m.set(k, l); }
  return m;
}

/** Recorta el excedente de los orígenes con el stock actual de Onze. */
async function ajustarConStockActual(donantes: Donante[]): Promise<'en_vivo' | 'pedido'> {
  try {
    const pool = await getOnzePool();
    const actual = new Map<string, number>();
    for (const [suc, lista] of agrupar(donantes, (d) => d.sucursal_id)) {
      const ids = [...new Set(lista.map((d) => Number(d.producto_id)))];
      for (let i = 0; i < ids.length; i += 1000) {
        const [rows] = await pool.query(
          'SELECT IDProducto, Cantidad FROM stock WHERE Sucursal = ? AND IDProducto IN (?)',
          [suc, ids.slice(i, i + 1000)]);
        for (const r of rows as any[]) actual.set(`${suc}:${Number(r.IDProducto)}`, n(r.Cantidad));
      }
    }
    for (const d of donantes) {
      d.stock_actual = actual.get(`${d.sucursal_id}:${Number(d.producto_id)}`) ?? 0;
      d.excedente = Math.max(0, Math.min(d.excedente, Math.floor(d.stock_actual - d.objetivo)));
    }
    return 'en_vivo';
  } catch { return 'pedido'; }
}

/** Descuenta de cada destino lo que va en camino desde otra sucursal y lo que le entró desde la noche. */
async function ajustarReceptores(receptores: Receptor[]): Promise<'en_vivo' | 'pedido'> {
  try {
    const pool = await getOnzePool();
    const enCamino = new Map<string, number>();
    const actual = new Map<string, number>();
    for (const [suc, lista] of agrupar(receptores, (r) => r.sucursal_id)) {
      const ids = [...new Set(lista.map((r) => Number(r.producto_id)))];
      for (let i = 0; i < ids.length; i += 1000) {
        const chunk = ids.slice(i, i + 1000);
        const [[envios], [stock]] = await Promise.all([
          pool.query(
            `SELECT l.IDProducto, SUM(l.Cantidad) AS cajas
               FROM envios e JOIN envioslineas l ON l.IDEnvio = e.IDEnvio
              WHERE e.SucDestino = ? AND e.IDEstado = ? AND e.FechaEnvio >= ? AND l.IDProducto IN (?)
              GROUP BY l.IDProducto`,
            [suc, ESTADO_ENVIO_ENVIADO, DESDE_PENDIENTES, chunk]),
          pool.query('SELECT IDProducto, Cantidad FROM stock WHERE Sucursal = ? AND IDProducto IN (?)', [suc, chunk]),
        ]) as any;
        for (const r of envios) enCamino.set(`${suc}:${Number(r.IDProducto)}`, n(r.cajas));
        for (const r of stock) actual.set(`${suc}:${Number(r.IDProducto)}`, n(r.Cantidad));
      }
    }
    for (const r of receptores) {
      const k = `${r.sucursal_id}:${Number(r.producto_id)}`;
      r.en_camino = Math.max(0, Math.floor(enCamino.get(k) ?? 0));
      const entro = Math.max(0, Math.floor((actual.get(k) ?? 0) - r.stock));
      r.necesita = Math.max(0, r.sugerido - r.en_camino - entro);
    }
    return 'en_vivo';
  } catch { return 'pedido'; }
}

/** Reparto global, producto por producto (sección 1.3). */
function repartir(donantes: Donante[], receptores: Receptor[]): Map<number, ProductoRedistribucion[]> {
  const recPorProducto = agrupar(receptores, (r) => r.producto_id);
  const donPorProducto = agrupar(donantes.filter((d) => d.excedente > 0), (d) => d.producto_id);
  const porSucursal = new Map<number, ProductoRedistribucion[]>();

  for (const [productoId, dons] of donPorProducto) {
    const recs = (recPorProducto.get(productoId) ?? [])
      .map((r) => ({ ...r, falta: r.necesita }))
      // primero los que están en 0 o negativo, después el que más necesita
      .sort((a, b) => Number(a.stock > 0) - Number(b.stock > 0) || b.necesita - a.necesita);
    dons.sort((a, b) => b.excedente - a.excedente);

    for (const d of dons) {
      let disponible = d.excedente;
      const destinos: DestinoRedistribucion[] = [];
      for (const r of recs) {
        if (disponible <= 0) break;
        if (r.falta <= 0 || r.sucursal_id === d.sucursal_id) continue;
        const cantidad = Math.min(disponible, r.falta);
        r.falta -= cantidad;
        disponible -= cantidad;
        destinos.push({
          sucursal_id: r.sucursal_id, sucursal_nombre: r.sucursal_nombre, cantidad,
          stock: r.stock, sugerido: r.sugerido, en_camino: r.en_camino, necesita: r.necesita,
        });
      }
      if (destinos.length === 0) continue;
      const lista = porSucursal.get(d.sucursal_id) ?? [];
      lista.push({
        producto_id: d.producto_id, nombre_producto: d.nombre_producto, codebar: d.codebar,
        proveedor_nombre: d.proveedor_nombre, categoria_macro: d.categoria_macro,
        stock: d.stock, stock_actual: d.stock_actual, objetivo: d.objetivo,
        excedente: d.excedente, costo_unitario: d.costo_unitario,
        a_enviar: d.excedente - disponible, destinos,
      });
      porSucursal.set(d.sucursal_id, lista);
    }
  }
  for (const lista of porSucursal.values()) {
    lista.sort((a, b) =>
      b.a_enviar * b.costo_unitario - a.a_enviar * a.costo_unitario ||
      a.nombre_producto.localeCompare(b.nombre_producto, 'es'));
  }
  return porSucursal;
}

/**
 * Flujo completo: leer donantes/receptores (sección 3) → ajustar con Onze → repartir.
 * Cachear el resultado 10 minutos (una sola ejecución concurrente; invalidar si cambia el día).
 * Si ajustarReceptores devuelve 'pedido' (Onze caído), no repartir: tirar error.
 *
 * Donante desde la fila 'D':  excedente = max(0, floor(stock − objetivo)), stock_actual = null.
 * Receptor desde la fila 'R': sugerido = floor(sugerido), necesita = sugerido, en_camino = 0.
 */
```

## Anexo B — Tipos de la consulta de producto

```ts
export type ProductoEnSucursal = {
  sucursal_id: number;
  sucursal_nombre: string;
  sin_datos: boolean;           // no figura en el pedido de hoy
  stock: number | null;         // cálculo nocturno
  stock_actual: number | null;  // Onze (null si no respondió)
  minimo: number | null;
  objetivo: number | null;
  sugerido: number | null;      // 0 si la línea está eliminada/aprobada/excluida
  transito: number;             // droguería, de alertas
  en_camino: number;            // envíos de otras sucursales sin recibir
};

export type ConsultaProducto = {
  producto_id: string;
  nombre_producto: string | null;
  fecha: string | null;         // día de los pedidos (hora Argentina)
  sucursales: ProductoEnSucursal[];
  onze: 'en_vivo' | 'no_disponible';
};
```
