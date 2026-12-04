import { getLegacyDbConfig } from './client';
import { queryOne, upsertRows } from '@/lib/db/app-db';

const DEFAULT_SUCURSAL_PASSWORD_HASH =
  '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lh02'; // "sucursal123"

type FilaSucursalLegacy = {
  Sucursal: unknown;
  NombreFantasia: unknown;
  Domicilio: unknown;
  Telefono?: unknown;
  Email?: unknown;
  _CodPostal?: unknown;
};

/** Upsert por `codigo_interno` conservando el `password_hash` existente. Loguea y sigue ante error. */
async function upsertSucursalesLegacy(rows: FilaSucursalLegacy[]): Promise<number> {
  let processed = 0;
  for (const r of rows) {
    const codigoInterno = String(r.Sucursal);
    const ubicacion =
      r._CodPostal != null && r._CodPostal !== ''
        ? `${r.Domicilio} (CP ${r._CodPostal})`
        : r.Domicilio;

    try {
      const existente = await queryOne<{ id: unknown; password_hash: string | null }>(
        'select id, password_hash from sucursales where codigo_interno = $1 limit 1',
        [codigoInterno]
      ).catch(() => null);

      const passwordHash = existente?.password_hash ?? DEFAULT_SUCURSAL_PASSWORD_HASH;

      await upsertRows(
        'sucursales',
        [
          {
            codigo_interno: codigoInterno,
            nombre: r.NombreFantasia,
            ubicacion,
            telefono: r.Telefono ?? null,
            email: r.Email ?? null,
            cod_postal: r._CodPostal ?? null,
            password_hash: passwordHash,
            activa: true,
          },
        ],
        ['codigo_interno']
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[syncSucursalesFromLegacy] Error upsert sucursal', codigoInterno, message);
      continue;
    }

    processed += 1;
  }
  return processed;
}

export async function syncSucursalesFromLegacy() {
  const config = getLegacyDbConfig();

  if (config.type === 'mock') {
    return { total: 0, processed: 0, mode: 'mock' as const };
  }

  if (config.type === 'mssql') {
    return mssqlSyncSucursales(config);
  }

  if (config.type === 'postgres') {
    return postgresSyncSucursales(config);
  }

  return { total: 0, processed: 0, mode: config.type };
}


async function mssqlSyncSucursales(config: ReturnType<typeof getLegacyDbConfig>) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sql = require('mssql');
  const pool = await sql.connect({
    server: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    options: { encrypt: false, trustServerCertificate: true },
  });

  const result = await pool.request().query(`
    SELECT
      Sucursal,
      NombreFantasia,
      Domicilio,
      Telefono,
      Email,
      _CodPostal
    FROM sucursales
  `);

  const rows: FilaSucursalLegacy[] = result.recordset ?? [];
  const processed = await upsertSucursalesLegacy(rows);

  return { total: rows.length, processed, mode: 'mssql' as const };
}

async function postgresSyncSucursales(config: ReturnType<typeof getLegacyDbConfig>) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: config.connectionString });

  const { rows } = await pool.query(`
    SELECT
      "Sucursal",
      "NombreFantasia",
      "Domicilio",
      "Telefono",
      "Email",
      "_CodPostal"
    FROM sucursales
  `);

  const processed = await upsertSucursalesLegacy(rows);

  return { total: rows.length, processed, mode: 'postgres' as const };
}



