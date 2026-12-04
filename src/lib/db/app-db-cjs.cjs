/**
 * Versión CommonJS de `src/lib/db/app-db.ts` para el código que corre con `node` plano, fuera de Next
 * (cron legacy `src/jobs/obrasSocialesSync.runner.js`, API Express `src/main.js` y sus controllers).
 *
 * Conexión, zona horaria, TLS y formato de los valores tienen que ser los mismos que en `app-db.ts`:
 * si se cambia uno, cambiar el otro.
 *
 * Variables: APP_DB_URL, o APP_DB_HOST / APP_DB_PORT / APP_DB_NAME / APP_DB_USER / APP_DB_PASSWORD.
 * TLS: APP_DB_SSL (require | disable) y APP_DB_SSL_CA (si falta, usa PADRON_DB_SSL_CA).
 */
const { readFileSync } = require('fs');
const dotenv = require('dotenv');
const { Pool, types: pgTypes } = require('pg');

// Mismo criterio que tenía src/lib/supabaseAdmin.js: .env.local primero, .env sin pisar.
dotenv.config({ path: '.env.local' });
dotenv.config();

const OID = {
  int8: 20,
  numeric: 1700,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  int8Array: 1016,
  numericArray: 1231,
  dateArray: 1182,
  timestampArray: 1115,
  timestamptzArray: 1185,
};

function formatoTimestamptz(texto) {
  return texto.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
}

function formatoTimestamp(texto) {
  return texto.replace(' ', 'T');
}

function aNumero(texto) {
  return Number(texto);
}

function parserArray(oidArray, item) {
  const base = pgTypes.getTypeParser(oidArray, 'text');
  return (v) => base(v).map((x) => (x === null ? null : item(x)));
}

const PARSERS = {
  [OID.int8]: aNumero,
  [OID.numeric]: aNumero,
  [OID.date]: (v) => v,
  [OID.timestamp]: formatoTimestamp,
  [OID.timestamptz]: formatoTimestamptz,
  [OID.int8Array]: parserArray(OID.int8Array, aNumero),
  [OID.numericArray]: parserArray(OID.numericArray, aNumero),
  [OID.dateArray]: parserArray(OID.dateArray, (v) => v),
  [OID.timestampArray]: parserArray(OID.timestampArray, formatoTimestamp),
  [OID.timestamptzArray]: parserArray(OID.timestamptzArray, formatoTimestamptz),
};

const appTypes = {
  getTypeParser(oid, format) {
    const propio = format !== 'binary' ? PARSERS[oid] : undefined;
    return propio || pgTypes.getTypeParser(oid, format);
  },
};

function cleanHost(raw) {
  return raw == null ? undefined : raw.trim().replace(/^host\s*[:=]\s*/i, '');
}

let sslAvisado = false;

function getSslConfig() {
  const modo = String(process.env.APP_DB_SSL || 'require').toLowerCase();
  if (modo === 'disable' || modo === 'false' || modo === 'off') return undefined;

  const caRaw = String(process.env.APP_DB_SSL_CA || process.env.PADRON_DB_SSL_CA || '').trim();
  if (caRaw) {
    try {
      const ca = caRaw.includes('-----BEGIN') ? caRaw.replace(/\\n/g, '\n') : readFileSync(caRaw, 'utf8');
      return { rejectUnauthorized: true, ca };
    } catch {
      // En desarrollo la ruta del CA del servidor no existe: se cifra igual, sin verificar.
    }
  }
  if (!sslAvisado) {
    sslAvisado = true;
    console.warn('[app-db] TLS sin verificar certificado. Configurá APP_DB_SSL_CA para verificarlo.');
  }
  return { rejectUnauthorized: false };
}

const OPCIONES_SESION =
  '-c timezone=America/Argentina/Buenos_Aires -c statement_timeout=120000 -c idle_in_transaction_session_timeout=60000';

function getAppPool() {
  if (globalThis.__appDbPoolCjs) return globalThis.__appDbPoolCjs;

  const comunes = {
    ssl: getSslConfig(),
    max: Number(process.env.APP_DB_POOL_MAX || 15),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
    options: OPCIONES_SESION,
    types: appTypes,
    application_name: 'gestionstock-sync',
  };

  const url = String(process.env.APP_DB_URL || '').trim();
  let pool;
  if (url) {
    pool = new Pool({ connectionString: url, ...comunes });
  } else {
    const host = cleanHost(process.env.APP_DB_HOST);
    const database = process.env.APP_DB_NAME;
    const user = process.env.APP_DB_USER;
    const password = process.env.APP_DB_PASSWORD;
    if (!host || !database || !user || !password) {
      throw new Error('Faltan APP_DB_HOST, APP_DB_NAME, APP_DB_USER o APP_DB_PASSWORD (base de la app)');
    }
    pool = new Pool({
      host,
      database,
      user,
      password,
      port: process.env.APP_DB_PORT ? Number(process.env.APP_DB_PORT) : 25060,
      ...comunes,
    });
  }
  pool.on('error', (e) => console.error('[app-db] error en conexión ociosa:', e.message));
  globalThis.__appDbPoolCjs = pool;
  return pool;
}

async function query(text, params = [], db = getAppPool()) {
  const res = await db.query(text, params);
  return res.rows;
}

async function queryOne(text, params = [], db = getAppPool()) {
  const res = await db.query(text, params);
  return res.rows[0] ?? null;
}

async function execute(text, params = [], db = getAppPool()) {
  const res = await db.query(text, params);
  return res.rowCount ?? 0;
}

async function withTransaction(fn) {
  const client = await getAppPool().connect();
  try {
    await client.query('begin');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

function ident(nombre) {
  return `"${nombre.replace(/"/g, '""')}"`;
}

/** Igual que `insertRows` de app-db.ts: columnas = unión de claves; las que falten van en null. */
async function insertRows(tabla, filas, opts = {}) {
  if (filas.length === 0) return [];
  const columnas = Array.from(new Set(filas.flatMap((f) => Object.keys(f))));
  const cols = columnas.map(ident).join(', ');
  const t = ident(tabla);
  const sql =
    `insert into ${t} (${cols}) select ${cols} from json_populate_recordset(null::${t}, $1::json)` +
    (opts.onConflict ? ` ${opts.onConflict}` : '') +
    (opts.returning ? ` returning ${opts.returning}` : '');
  return query(sql, [JSON.stringify(filas)], opts.db || getAppPool());
}

/** Igual que `upsertRows` de app-db.ts: actualiza las columnas enviadas salvo las de conflicto. */
async function upsertRows(tabla, filas, conflicto, opts = {}) {
  if (filas.length === 0) return [];
  const columnas = Array.from(new Set(filas.flatMap((f) => Object.keys(f))));
  const actualizar = columnas.filter((c) => !conflicto.includes(c));
  const onConflict =
    opts.ignorarDuplicados || actualizar.length === 0
      ? `on conflict (${conflicto.map(ident).join(', ')}) do nothing`
      : `on conflict (${conflicto.map(ident).join(', ')}) do update set ` +
        actualizar.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(', ');
  return insertRows(tabla, filas, { returning: opts.returning, db: opts.db, onConflict });
}

module.exports = {
  getAppPool,
  query,
  queryOne,
  execute,
  withTransaction,
  ident,
  insertRows,
  upsertRows,
};
