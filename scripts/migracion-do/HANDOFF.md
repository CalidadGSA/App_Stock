# Migración Supabase → Postgres en DigitalOcean (handoff)

Instrucciones para seguir la migración. Leer entero antes de tocar código.

## Objetivo

Reemplazar **todo** el acceso a datos que hoy pasa por Supabase (`supabase-js` / PostgREST:
`createAdminClient()`, `admin.from(...)`, `admin.rpc(...)`, `src/lib/supabaseAdmin.js`) por SQL directo con
`pg` contra la base `gestionstock` en DigitalOcean. Al terminar se desinstala `@supabase/supabase-js` y
`@supabase/ssr`.

- Rama: `migracion-pg`. **No hacer commits** (el dueño los hace cuando lo pide).
- La base de abastecimiento/padrón (`PADRON_DB_*`, `src/lib/padron-final-db.ts`) es **otra base** y no se toca.
- MySQL Onze / legacy (`src/lib/legacy-db/*` con mysql) tampoco se toca, salvo las partes que leen/escriben Supabase.
- La copia de datos en DO es de prueba: en el corte se vuelve a copiar todo (ver "Corte" al final).

## Reglas obligatorias

1. **Nunca escribir en Supabase de producción.** `.env.local` tiene `SUPABASE_SOLO_LECTURA=1`, que bloquea
   escrituras del cliente Supabase en local. No sacarlo.
2. No imprimir secretos (`.env.local`, contraseñas, service role key) en logs ni en archivos.
3. Después de cada archivo o grupo chico: `tsc` sin errores. Después de cada área: comparar por HTTP (ver abajo).
4. Mantener el comportamiento exacto (mismas claves JSON, mismos tipos, mismo orden cuando importa).
   Lo único que puede cambiar son bugs del tope de 1000 filas de Supabase (ver "Diferencias aceptables").
5. Módulos importados por componentes cliente (`'use client'`) **no pueden importar `pg`** ni `app-db`.
   Si un archivo compartido necesita consultas, moverlas a un `*-server.ts`
   (ejemplo ya hecho: `src/lib/vencimientos-drogueria-lab-server.ts`).
6. Muchos archivos son CRLF. Si editás con scripts, normalizar `\r\n`. Ojo: en `String.replace` con
   string de reemplazo, `$$` se vuelve `$` y `$'`/`` $` `` insertan texto: usar una función `() => texto`.
   Esto ya rompió placeholders `$1` una vez.

## Entorno (Windows)

- Node: `"/c/Program Files/nodejs/node.exe"` (Git Bash). Scripts TS: `node --import tsx archivo.ts`.
- Type-check: `node node_modules/typescript/bin/tsc --noEmit -p .`
- Lint: `node node_modules/eslint/bin/eslint.js <archivos>`
- En Git Bash, para pasar rutas tipo `/api/...` como argumento: `export MSYS_NO_PATHCONV=1`.
- Herramientas PG: `C:\Program Files\PostgreSQL\18\bin` (psql, pg_dump, pg_restore).

## Capa de datos nueva: `src/lib/db/app-db.ts`

Pool `pg` (máx. 15), zona `America/Argentina/Buenos_Aires`. Los parsers de tipos imitan el formato de
PostgREST para que el JSON de las APIs no cambie: timestamptz → `"2026-05-13T09:16:42.227797-03:00"`,
date → `"2026-05-13"`, numeric/int8 → `number`, json/jsonb ya parseado.

```ts
import { query, queryOne, execute, withTransaction, insertRows, upsertRows, embed, ident } from '@/lib/db/app-db';

const filas = await query<T>('select ... where x = $1', [v]);          // T[]
const fila  = await queryOne<T>('select ... limit 1', [v]);             // T | null
const n     = await execute('update ... where id = $1', [id]);          // filas afectadas
await withTransaction(async (db) => { await execute('...', [..], db); await insertRows('t', filas, { db }); });
await insertRows('tabla', [{ col: v }], { returning: 'id' });           // json_populate_recordset
await upsertRows('tabla', filas, ['col_conflicto1', 'col_conflicto2']); // insert ... on conflict do update
embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')   // subselect json_build_object(...) as sucursales
```

Las funciones lanzan excepción ante error (no devuelven `{ error }`). Donde la ruta devolvía
`NextResponse.json({ error: error.message }, { status: 500 })`, envolver en `try/catch` y devolver lo mismo.

## Equivalencias PostgREST → SQL

| supabase-js | SQL |
|---|---|
| `.eq('c', v)` | `c = $n` |
| `.neq('c', v)` | `c <> $n` (excluye NULL, igual que PostgREST) |
| `.in('c', arr)` | `c = any($n::int[])` / `::text[]` / `::uuid[]` |
| `.not('c','in','(1,2)')` | `c <> all($n::int[])` (para sucursales excluidas usar `SUCURSALES_EXCLUIDAS_LOGIN` de `src/lib/sucursales/login-sucursales.ts`) |
| `.is('c', null)` | `c is null` |
| `.ilike('c', '%x%')` | `c ilike $n` |
| `.or('a.gt.0,b.gt.0')` | `(a > 0 or b > 0)` |
| `.gte/.lte/.lt` en fechas | `c >= $n::date` |
| `.order('c', {ascending:false})` | `order by c desc` (agregar desempate `, id` si hay empates y luego se pagina) |
| `.range()` en bucle de a 1000 | sacar el bucle: una sola consulta sin límite |
| `.maybeSingle()` | `queryOne(... limit 1)` |
| `.single()` | `queryOne` + 404/500 si es null |
| `.select('..., t!inner(col)')` | `join t on ...` y armar el objeto anidado con `json_build_object('col', t.col) as t` para no cambiar la forma del JSON |
| `.select('..., t(col)')` (sin inner) | `left join` o subselect con `embed(...)` |
| filtro sobre tabla embebida (`.eq('controles_vencimientos.sucursal_id', x)`) | `where c.sucursal_id = $n` sobre el join |
| `.insert(obj)` | `insertRows('t', [obj])` o `insert ... values (...)` |
| `.insert(...).select('id')` | `insertRows('t', filas, { returning: 'id' })` o `insert ... returning id` |
| `.upsert(obj, { onConflict: 'a,b' })` | `upsertRows('t', [obj], ['a','b'])` |
| `.update(obj).eq('id', x).select('id')` | `update ... where ... returning id` (bloqueo optimista: comparar `rows.length === 0`) |
| `.delete().eq('id', x)` | `delete from t where id = $1` |
| `.rpc('fn', { p_a: 1 })` | `select * from fn(p_a => $1::int)` (con cast de cada parámetro) |
| `count: 'exact', head: true` | `select count(*)::int as n ...` |

Columnas uuid: castear el parámetro (`$1::uuid`) cuando viene de la URL.

Cuando una función recibía `admin`/`supabase` como primer parámetro, quitarlo de la firma y de **todos** los
llamadores (buscar con grep el nombre de la función en `src` y `scripts`), y borrar
`const admin = await createAdminClient();` + el import si quedan sin uso.

## Ejemplos ya migrados (copiar el estilo)

- Lista con join y objeto anidado + filtros dinámicos: `src/lib/vencimientos-por-vencer-list.ts`
- CRUD con validaciones: `src/app/api/vencimientos/descuentos/route.ts`
- Bloqueo optimista con `update ... returning`: `src/app/api/vencimientos/por-vencer/route.ts` (DELETE)
- Transacción cabecera + detalle: `src/app/api/vencimientos/para-devolver/route.ts` (PATCH)
- Dashboard grande con `embed`: `src/app/api/dashboard/route.ts`
- RPC con argumentos nombrados: `src/lib/inventario/agregados-informes.ts`
- Upsert: `src/lib/kpis/kpis-mensuales.ts`, `src/app/api/presence/ping/route.ts`

## Cómo verificar (obligatorio por área)

Se comparan las respuestas GET de la app vieja (HEAD de `main`, lee Supabase) y la nueva (esta rama, lee DO).

1. **App vieja** (worktree de HEAD), si no existe:
   ```bash
   git worktree add ../gestionstock-old 37ec5ef
   cp .env.local ../gestionstock-old/
   # el candado de solo lectura tiene que estar también en la vieja:
   cp src/lib/supabase/server.ts ../gestionstock-old/src/lib/supabase/server.ts
   cp src/lib/supabaseAdmin.js  ../gestionstock-old/src/lib/supabaseAdmin.js
   cmd //c mklink /J "..\\gestionstock-old\\node_modules" "node_modules"
   cd ../gestionstock-old && SYNC_CRON_DISABLED=1 INVENTARIO_CIERRE_CRON_DISABLED=1 node node_modules/next/dist/bin/next dev --webpack -p 3101
   ```
   (Había uno en la carpeta temporal de Claude; si `git worktree list` lo muestra roto, `git worktree prune`.)
   Copiar esos dos archivos **antes** de migrar la última llamada a Supabase: después de la limpieza final ya no
   van a existir en esta rama. Si en ese momento la app vieja ya no hace falta, no importa.
2. **App nueva**: `SYNC_CRON_DISABLED=1 INVENTARIO_CIERRE_CRON_DISABLED=1 node node_modules/next/dist/bin/next dev --webpack -p 3102`
   (los crons apagados en ambas: si no, escriben).
3. Comparar:
   ```bash
   export MSYS_NO_PATHCONV=1 CMP_NUEVO=http://localhost:3102 CMP_ORDENAR=1
   node --import tsx scripts/migracion-do/tmp/cmp-http.ts <idoperador> <sucursal> "/api/ruta?x=1&pageSize=all" ...
   ```
   - Operadores de prueba: superadmin `196`; operador de sucursal `88` (sucursal `5`); droguería = sucursal `13`.
   - `CMP_ORDENAR=1` compara arrays como conjuntos. Usar `pageSize=all` en listados paginados: si no, los
     empates de orden cambian qué filas caen en la página 1 y aparecen diferencias falsas.
   - Para endpoints que escriben (POST/PATCH/DELETE) no hay comparación: probarlos en la app nueva
     (escribe en DO, que es una copia descartable) y revisar el resultado con `psql`/consulta.

### Diferencias aceptables

- Ruido de punto flotante (`50598752.98591667` vs `50598752.985916674`).
- Timestamps de "generado ahora" (`generado_at`).
- Casos donde la vieja truncaba en 1000 filas o daba timeout de Supabase: la nueva tiene **más** filas o
  totales mayores y son los correctos. Confirmarlo con un `count(*)` en DO antes de aceptarlo.
- Datos que cambiaron en producción después de la copia a DO (si difiere una fila reciente, verificar fechas).

Cualquier otra diferencia es un bug de la migración.

## Estado

**Hecho y verificado:** auth/sesión/rbac, dashboard, sucursales, estado, kpis, tablero, psicotrópicos,
presence, la mayoría de las libs de inventario/kpis, y del área vencimientos: para-devolver,
por-vencer (lista, consolidado, PATCH/DELETE), ventas-posteriores, ajustar-vendido, sincronizar-ventas,
descuentos. `tsc` limpio al 2026-12-04.

**Hecho y verificado (cmp-http OK 2026-12-04):** resto de vencimientos — `api/vencimientos/[id]`,
`[id]/detalles`, `devoluciones`, `devoluciones/[id]`, `por-vencer/reducir-carga`, `vencimientos`,
`duplicado-otro-control`, `[id]/cerrar`, `cierre-inventarios-vencidos.ts` (+ callers).

**Hecho y verificado (cmp-http OK 2026-12-04, fechas ≤02/12):** rutas inventario + libs asociadas
(`cerrar-control-inventario`, `diferencias-resumen-carga`, `consolidar-diferencias-detalle`,
`marcar-no-controlados-auditoria`, `inventario-stock-negativo`, `periodos-ajustados`,
`ajustes-producto-sucursal`, `padron-productos-lookup`, `controles-operadores-opciones`,
`excluir-diferencias`). DIF aceptable: ruido float en `diferencias-resumen`.

**Hecho y verificado (cmp-http OK 2026-12-04):** Admin APIs, `informe-auditoria`, `ajustes` + libs
`publicar-informe`, `incidencias`, `informe-mensual-diferencias-*`, `detalle-diferencias-mes`.
DIFs aceptables: timeout viejo en diferencias-cajas, datos post-copia, `since` de conectados,
página fuera de rango en ajustes (ahora `[]`).

**Revisión 2026-12-04 (Claude):** tsc/eslint limpios; recomparadas rutas de inventario, admin, vencimientos,
tablero, kpis, informes y dashboard contra la app vieja: solo ruido float, datos cargados en prod después de la
copia y casos donde la vieja daba timeout/tope de 1000 (la nueva es la correcta). Escrituras probadas en DO
(detalle de inventario POST/PATCH/DELETE, reglas de descuento). Corregido `/api/ajustes` con `pageSize` no
numérico.

**Paso 1 cerrado (2026-12-04):** esquema Supabase vs DO comparado (columnas, restricciones, índices, funciones,
triggers, vistas, enums): las únicas diferencias son las de `post-restore.sql` (PK de base_productos, RLS) y
cómo PG 18 muestra los NOT NULL. `next build` OK sin `@supabase` instalado; los módulos del sync cargan con
`node` plano. Borrados el worktree viejo, `scripts/migracion-do/tmp/` y los paquetes `@supabase` de
`node_modules` (`npm prune`). Queda solo el corte.

**Pendiente** (cantidad de llamadas `.from/.rpc` entre paréntesis). Ir en este orden:

1. ~~Vencimientos~~.
2. ~~Inventario rutas~~.
3. ~~Inventario libs restantes~~ (`generar-base/job.ts`, `reclasificar-base/*`; escrituras masivas
   no probadas a propósito para no ensuciar cmp-http).
4. ~~Admin APIs~~.
5. ~~Sync/legacy~~ (`syncLegacy.ts`, controllers obrasSociales → `app-db` / `app-db-cjs.cjs`;
   sync corrido contra DO OK).
6. ~~Scripts~~ (operativos ya en app-db; tmp/old y diag borrados).
7. ~~Final limpieza Supabase~~: borrados `src/lib/supabase/*`, `supabaseAdmin.js`;
   `npm uninstall @supabase/supabase-js @supabase/ssr`; `tsc` + `next build` OK.
   Separé `diferencia-sucursal-auditoria-server.ts` para no arrastrar `pg` al cliente.
   Al corte hay que definir un `AUTH_SECRET` nuevo (ver abajo).

Para encontrar lo pendiente:
```bash
grep -rlE "createAdminClient|supabaseAdmin|\.from\('|\.rpc\('" src scripts | grep -v migracion-do/tmp
```

## Corte a producción (lo hace el dueño, no ejecutar)

1. En el `.env.local` de prod, agregar un `AUTH_SECRET` nuevo y al azar (mínimo 32 caracteres), por ejemplo
   `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. Es obligatorio: sin él
   no se puede iniciar sesión. Decisión del dueño: no reutilizar la clave de Supabase, así que al desplegar
   todos tienen que volver a loguearse.
2. Parar la app en prod. Recopiar: `crear-base.sql` (en defaultdb) → `pg_dump "$SUPABASE_DB_URL" --schema=public --no-owner --no-privileges -Fc`
   → `pg_restore -d gestionstock --no-owner --no-privileges -j4` → `psql -v ON_ERROR_STOP=1 -f scripts/migracion-do/post-restore.sql`.
3. Todo cambio de esquema hecho durante el desarrollo tiene que estar en `post-restore.sql` (si no, se pierde al recopiar).
4. Configurar `APP_DB_*` y `APP_DB_SSL_CA` en prod; desplegar; quitar variables de Supabase.
5. Rotar la contraseña de la base de Supabase.
