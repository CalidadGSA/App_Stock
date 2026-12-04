import { execute, queryOne } from '@/lib/db/app-db';

export type AppMaintenanceStatus = {
  isActive: boolean;
  updatedAt: string | null;
};

export const MAINTENANCE_ROW_ID = 1;

/**
 * Caché in-memory corto: /api/app-status lo consulta cada cliente cada 15 s (más el sidebar
 * y el login), así que sin esto cada usuario conectado generaba ~4-6 lecturas/min a la base.
 * Los endpoints que cambian el modo llaman a `invalidarCacheMantenimiento()`; en otros nodos
 * el cambio se ve a lo sumo con este retraso.
 */
const STATUS_CACHE_TTL_MS = 5_000;
let statusCache: { value: AppMaintenanceStatus; expiresAt: number } | null = null;

export function invalidarCacheMantenimiento(): void {
  statusCache = null;
}

async function leerAppMaintenanceStatus(): Promise<AppMaintenanceStatus> {
  let data: { is_active: number | null; updated_at: string | null } | null;
  try {
    data = await queryOne('select is_active, updated_at from modo_mantenimiento where id = $1', [
      MAINTENANCE_ROW_ID,
    ]);
  } catch (e) {
    throw new Error(`No se pudo obtener modo_mantenimiento: ${e instanceof Error ? e.message : e}`);
  }

  return {
    isActive: Number(data?.is_active ?? 0) === 1,
    updatedAt: typeof data?.updated_at === 'string' ? data.updated_at : null,
  };
}

export async function getAppMaintenanceStatus(opts?: { fresh?: boolean }): Promise<AppMaintenanceStatus> {
  const now = Date.now();
  if (!opts?.fresh && statusCache && statusCache.expiresAt > now) {
    return statusCache.value;
  }
  const value = await leerAppMaintenanceStatus();
  statusCache = { value, expiresAt: now + STATUS_CACHE_TTL_MS };
  return value;
}

/** Guarda el flag y refresca la caché en este proceso. */
export async function setAppMaintenanceActive(isActive: 0 | 1): Promise<{ error: string | null }> {
  const now = new Date().toISOString();
  try {
    await execute(
      `insert into modo_mantenimiento (id, is_active, updated_at) values ($1, $2, $3)
       on conflict (id) do update set is_active = excluded.is_active, updated_at = excluded.updated_at`,
      [MAINTENANCE_ROW_ID, isActive, now]
    );
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  statusCache = { value: { isActive: isActive === 1, updatedAt: now }, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
  return { error: null };
}
