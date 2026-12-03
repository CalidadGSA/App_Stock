# GestiónStock Farmacia

App web PWA para control de inventario y vencimientos en farmacias.

## Stack

- **Frontend/Backend**: Next.js 16 (App Router) + TypeScript + Tailwind CSS v4
- **Base de datos propia**: Supabase (Postgres)
- **Autenticación**: Supabase Auth
- **Escáner**: Input USB/PDA + cámara opcional (@zxing/browser)

## Setup

### 1. Variables de entorno

```bash
cp .env.local.example .env.local
# Completar con tus claves de Supabase
```

### 2. Base de datos Supabase

Ejecutar en el SQL Editor de tu proyecto Supabase:

```sql
-- 1. Crear schema
\i supabase/schema.sql

-- 2. Datos de prueba (opcional)
\i supabase/seed.sql
```

### 3. Instalar y correr

```bash
npm install
npm run dev
```

Abrir [http://localhost:3000](http://localhost:3000)

## Estructura principal

```
src/
  app/
    (auth)/login/       ← Pantalla de login
    (app)/
      sucursal/         ← Selección de sucursal
      dashboard/        ← Dashboard con KPIs
      inventario/[id]/  ← Control de inventario (escaneo + detalles)
      vencimientos/[id]/← Control de vencimientos (escaneo + fechas)
    api/                ← API routes (auth, sucursales, productos, inventario, vencimientos, dashboard)
  lib/
    supabase/           ← Clientes browser/server
    legacy-db/          ← Integración con base del sistema actual (mock/mssql/postgres)
  components/
    BarcodeScanner.tsx  ← Escáner (input USB + cámara)
    Navbar.tsx
    ui/                 ← Componentes UI base
  types/                ← Tipos TypeScript
supabase/
  schema.sql            ← Esquema completo de la base
  seed.sql              ← Datos de prueba
```

## Conexión a base legacy

Configurar en `.env.local`:

```
LEGACY_DB_TYPE=mock       # 'mock' para pruebas, 'mssql' para SQL Server, 'postgres' para Postgres
LEGACY_DB_HOST=...
LEGACY_DB_PORT=1433
LEGACY_DB_NAME=...
LEGACY_DB_USER=...
LEGACY_DB_PASSWORD=...
```

Adaptar las queries SQL en `src/lib/legacy-db/productos.ts` según el esquema de tu sistema.

### Padron externo para descuentos

Para la configuración de descuentos (rubro Perfumería), la app consulta un Postgres externo (`padron_final`).
Configurar en `.env.local`:

```
# Opción recomendada
PADRON_DB_URL=postgresql://usuario:password@host:puerto/base

# O por campos
PADRON_DB_HOST=...
PADRON_DB_PORT=25060
PADRON_DB_NAME=abastecimiento
PADRON_DB_USER=...
PADRON_DB_PASSWORD=...
PADRON_DB_SSL=require
# Recomendado: verificar el certificado del servidor (PEM inline o ruta al .crt de la CA)
PADRON_DB_SSL_CA=
```

### Sync de `padron_final` (botón en Padrón productos)

El botón **Sincronizar padrón** corre el sync en esta app, con la misma lógica que Abastecimiento GSA
(`src/lib/padron-sync/padron-sync.ts`):

1. **plexdr** (`productos`, `productoscodebars`, `laboratorios`, con la conexión `QUANTIO_DB_*`): actualiza los
   datos del producto e inserta los nuevos, en una transacción. Mantiene el `nombrelab` completo cuando plexdr lo
   trae cortado a 15 caracteres, y al final actualiza `padron_barcodes`.
2. **proveedores** (`onze_center.medicamentos` + `proveedores`, conexión `ONZE_DB_*`): solo `proveedormarrone`.

No toca las columnas que se cargan a mano (categoría, `categoriastock`, `cat_macro`, `exhibido`, etc.). Las corridas
quedan en `cron_refresh_runs` con el mismo `job_name` que Abastecimiento, así nunca corren dos syncs a la vez entre
las dos apps (el segundo recibe 409 y puede forzar). El cron diario de la 1:00 sigue corriendo en Abastecimiento.

Tamaños de página/lote opcionales: `PADRON_SYNC_MYSQL_BATCH_SIZE` (1000), `PADRON_SYNC_PG_BATCH_SIZE` (150),
`PADRON_PROVEEDOR_SYNC_MYSQL_BATCH_SIZE` (5000), `PADRON_PROVEEDOR_SYNC_PG_BATCH_SIZE` (500).

## KPIs mensuales

`General → KPIs mensuales` (todos los usuarios): diferencias de inventario valorizadas vs stock valorizado, y
bajas/altas de stock por motivo vs facturación neta, leídas de onze_center (`stock_operaciones*`, `factcabecera`,
`factlineas`, `stock`). Requiere la migración `supabase/migrations/028_kpi_stock_valorizado_mensual.sql`
(snapshot mensual del stock valorizado + índices). El snapshot se actualiza al abrir la vista en el mes en curso y
en el cron diario de cierre de inventarios (a las 00:00 del día 1 fija el valor del mes anterior).

## Cron de cierre / snapshot KPIs

El cierre automático de inventarios abiertos (> `INVENTARIO_CIERRE_HORAS`, default 72 h) y el snapshot mensual
del stock valorizado corren juntos, todos los días a las 00:00 Argentina (`INVENTARIO_CIERRE_CRON`, default `0 0 * * *`).
**No es una tarea del sistema operativo**: es `node-cron` dentro del proceso de la app.

- **PM2 (VPS, recomendado)**: `pm2 start ecosystem.config.cjs` → `scripts/pm2-start-web.cjs` registra el cron al arrancar.
  Verificar con `pm2 logs gestionstock --lines 200 | grep -i "cron cierre"` (tiene que aparecer "Próximo cierre automático").
- **Sin PM2** (`npm run start` / `npm run dev`): lo registra `instrumentation.ts` al levantar Next; solo corre mientras la app esté abierta.
- **Si la app no queda 24/7**: programarlo en el SO llamando a `npm run inventario:cierre` (corre una vez y termina).
  - Windows: `powershell -ExecutionPolicy Bypass -File scripts\registrar-tarea-cierre-windows.ps1` (como administrador; log en `logs\cierre-inventarios.log`).
  - Linux: `crontab -e` → `0 0 * * * cd /ruta/gestionstock && npm run inventario:cierre >> logs/cierre.log 2>&1`.
- Diagnóstico: `npm run inventario:cierre:diagnose`. Corrida manual inmediata: `npm run inventario:cierre`.

## Informe de auditoría → SharePoint y correo

Al generar el informe (`Generar informe`), además de descargarse se sube a SharePoint
(`<carpeta de auditorías>/<año>/<mes>`, creando las carpetas que falten y reemplazando el archivo si se
regenera el mismo día) y se envía por correo a la sucursal de la sesión: al correo cargado en
`Administración → Correos de sucursales` (`sucursales.email_informes`, migración 048) o, si está vacío, al
`email` del ERP (que pisa la sincronización). Se hace con Microsoft Graph (`src/lib/microsoft/`); cada
publicación queda en `informes_publicados` (migración 047).

El mes es el **auditado**, no el de la fecha: en el informe se elige entre el mes de la fecha y el anterior.
Hasta el día 10 se sugiere el anterior si la sucursal todavía no tiene informe de ese mes.

La publicación recibe el archivo ya generado, así que cambiar el formato del informe (PDF, Excel, Word)
no la afecta. Sin estas variables el PDF solo se descarga.

| Variable | Ejemplo | Para qué |
|---|---|---|
| `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` | | Registro de aplicación en Entra ID con permisos de **aplicación** `Sites.Selected` (escritura en el sitio) o `Sites.ReadWrite.All`, y `Mail.Send`, con consentimiento del administrador |
| `INFORMES_SP_AUDITORIAS_URL` | `https://x.sharepoint.com/sites/Calidad/Shared%20Documents/Forms/AllItems.aspx?id=...` | Enlace de la carpeta que tiene las carpetas de cada año, copiado de la barra del navegador. También acepta «Copiar vínculo» (`/:f:/s/...`), pero eso necesita `Sites.ReadWrite.All` |
| `INFORMES_SP_FORMATO_ANIO` | `{yyyy}` → `2026` | Nombre de la carpeta del año |
| `INFORMES_SP_FORMATO_MES` | `{Mes}` → `Noviembre` | Nombre de la carpeta del mes. Marcadores: `{yyyy}` `{yy}` `{mm}` `{m}` `{Mes}` `{mes}` `{MES}` |
| `INFORMES_CORREO_REMITENTE` | `calidad@empresa.com.ar` | Buzón que envía (siempre el mismo; los enviados quedan en su carpeta de Enviados) (conviene limitar `Mail.Send` a este buzón con una Application Access Policy) |
| `INFORMES_CORREO_CC` | `calidad@empresa.com.ar` | Copia (opcional, separadas por coma) |

## Sesión y seguridad

- La sesión del operador (`operador_session`) y la sucursal activa (`sucursal_session`) son cookies
  firmadas con HMAC (`AUTH_SECRET` o, si falta, `SUPABASE_SERVICE_ROLE_KEY`). La sucursal queda atada
  al operador que la eligió: no se puede cambiar de sucursal editando cookies.
  Al desplegar esta versión las sesiones anteriores piden volver a elegir sucursal (una sola vez).
- Login con límite de intentos fallidos por IP y por operador (`LOGIN_RATE_LIMIT_*`, ver `.env.local.example`).
  El contador vive en memoria del proceso (PM2 con una instancia).

## Deploy

Configurado para Vercel. Agregar las variables de entorno en el panel de Vercel.

## Documentacion

- Documentacion tecnica: `docs/DOCUMENTACION_PROYECTO.md`
- Manual de usuario: `docs/MANUAL_USUARIO.md`
