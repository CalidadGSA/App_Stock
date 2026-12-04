require('dotenv').config();

const mysql = require('mysql2/promise');
const { query, queryOne, execute, insertRows, upsertRows } = require('../../lib/db/app-db-cjs.cjs');

const QUANTIO_OPERADOR_ID_OFFSET = 10_000_000;
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE_USUARIOS_QUANTIO || '500', 10);

let pool = null;

function getQuantioPool() {
  if (pool) return pool;

  const host = process.env.QUANTIO_DB_HOST;
  const port = parseInt(process.env.QUANTIO_DB_PORT || '3306', 10);
  const user = process.env.QUANTIO_DB_USER;
  const password = process.env.QUANTIO_DB_PASSWORD;
  const database = process.env.QUANTIO_DB_NAME;

  if (!host || !user || !password || !database) {
    return null;
  }

  pool = mysql.createPool({
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
  });

  return pool;
}

let syncUsuariosQuantioState = {
  entity: 'usuarios_quantio',
  inProgress: false,
  completed: false,
  total: 0,
  processed: 0,
  startedAt: null,
  batchNumber: 0,
};

function normalizarActivo(valor) {
  const v = String(valor ?? '').trim().toUpperCase();
  if (v === 'S' || v === '1' || v === 'T' || v === 'Y') return 'S';
  return 'N';
}

function esSiQuantio(valor) {
  const v = String(valor ?? '').trim().toUpperCase();
  return v === 'S' || v === '1' || v === 'T' || v === 'Y';
}

function rolDesdeAdministradorQuantio(administrador) {
  return esSiQuantio(administrador) ? 'admin' : 'operador_sucursal';
}

function mapUsuarioRow(r) {
  const idUsuario = Number(r.IDUsuario ?? r.idusuario);
  const nombre = String(r.Nombre ?? r.nombre ?? '').trim().toUpperCase();
  const nombreCompleto = String(r.NombreCompleto ?? r.nombrecompleto ?? nombre).trim() || nombre;
  const codigo = Number(r.Codigo ?? r.codigo);
  const rol = rolDesdeAdministradorQuantio(r.Administrador ?? r.administrador);

  return {
    idoperador: QUANTIO_OPERADOR_ID_OFFSET + idUsuario,
    operador: nombre,
    nombrecompleto: nombreCompleto,
    codigo,
    activo: normalizarActivo(r.Activo ?? r.activo),
    fuente: 'quantio',
    rol,
    administrador: r.Administrador ?? r.administrador,
  };
}

async function resolverAppRoleIdPorRol(rol) {
  const data = await queryOne('select id from app_roles where codigo = $1 limit 1', [rol]).catch(
    () => null
  );
  return data?.id ?? null;
}

/** Un mismo sync consulta pocos roles distintos: se resuelve cada uno una sola vez. */
function crearResolverAppRoleId() {
  const cache = new Map();
  return (rol) => {
    if (!cache.has(rol)) cache.set(rol, resolverAppRoleIdPorRol(rol));
    return cache.get(rol);
  };
}

async function syncUsuariosQuantioToSupabase() {
  const quantioPool = getQuantioPool();
  if (!quantioPool) {
    console.warn('⚠️ Variables QUANTIO_DB_* incompletas, se omite sync usuarios Quantio');
    return { processed: 0, total: 0, duration: 0 };
  }

  if (syncUsuariosQuantioState.inProgress) {
    return {
      processed: syncUsuariosQuantioState.processed,
      total: syncUsuariosQuantioState.total,
    };
  }

  const appRoleIdPorRol = crearResolverAppRoleId();
  syncUsuariosQuantioState.inProgress = true;
  syncUsuariosQuantioState.completed = false;
  syncUsuariosQuantioState.processed = 0;
  syncUsuariosQuantioState.batchNumber = 0;
  const startTime = Date.now();

  try {
    const [countRows] = await quantioPool.query('SELECT COUNT(*) AS total FROM usuarios');
    syncUsuariosQuantioState.total = Number(countRows[0]?.total) || 0;

    // Un fallo al marcar sync_status no corta el sync.
    await upsertRows('sync_status', [{ key: 'usuarios_quantio', completed: false }], ['key']).catch(
      (e) => console.error('⚠️ No se pudo marcar sync_status usuarios_quantio:', e.message || e)
    );

    let lastId = 0;
    let batchNumber = 0;

    while (true) {
      batchNumber++;
      syncUsuariosQuantioState.batchNumber = batchNumber;

      const [rows] = await quantioPool.query(
        `
          SELECT IDUsuario, Nombre, NombreCompleto, Codigo, Activo, Administrador
          FROM usuarios
          WHERE IDUsuario > ?
          ORDER BY IDUsuario
          LIMIT ?
        `,
        [lastId, BATCH_SIZE]
      );

      if (!rows.length) break;

      const batch = [];
      const seen = new Set();

      for (const r of rows) {
        const mapped = mapUsuarioRow(r);
        if (!mapped.operador || !Number.isFinite(mapped.codigo)) continue;
        const key = `${mapped.operador}:${mapped.codigo}`;
        if (seen.has(key)) continue;
        seen.add(key);
        batch.push(mapped);
        lastId = Number(r.IDUsuario);
      }

      if (!batch.length) {
        if (rows.length < BATCH_SIZE) break;
        continue;
      }

      const ids = batch.map((b) => b.idoperador);
      const existentes = await query(
        'select idoperador, rol from operadores where idoperador = any($1::int[])',
        [ids]
      );

      const existingById = new Map(
        existentes.map((e) => [Number(e.idoperador), e])
      );

      const nuevos = [];
      const actualizar = [];

      for (const row of batch) {
        const existente = existingById.get(Number(row.idoperador));
        if (existente) {
          actualizar.push({ row, existente });
        } else {
          nuevos.push(row);
        }
      }

      if (nuevos.length) {
        const filasNuevas = [];
        for (const row of nuevos) {
          const appRoleId = await appRoleIdPorRol(row.rol);
          const { administrador: _adm, ...insertRow } = row;
          filasNuevas.push({ ...insertRow, app_role_id: appRoleId });
        }
        await insertRows('operadores', filasNuevas);
      }

      for (const { row, existente } of actualizar) {
        const rolExistente = String(existente.rol ?? '').toLowerCase();
        const rolFinal =
          rolExistente === 'superadmin'
            ? 'superadmin'
            : rolDesdeAdministradorQuantio(row.administrador);
        const appRoleId = await appRoleIdPorRol(rolFinal);

        if (rolExistente !== 'superadmin') {
          await execute(
            `update operadores
                set operador = $1, nombrecompleto = $2, codigo = $3, activo = $4,
                    rol = $5::rol_usuario, app_role_id = $6
              where idoperador = $7 and fuente = 'quantio'`,
            [row.operador, row.nombrecompleto, row.codigo, row.activo, rolFinal, appRoleId, row.idoperador]
          );
        } else {
          await execute(
            `update operadores
                set operador = $1, nombrecompleto = $2, codigo = $3, activo = $4
              where idoperador = $5 and fuente = 'quantio'`,
            [row.operador, row.nombrecompleto, row.codigo, row.activo, row.idoperador]
          );
        }
      }

      syncUsuariosQuantioState.processed += batch.length;
      console.log(
        `✅ Lote usuarios Quantio #${batchNumber} — ${batch.length} (total ${syncUsuariosQuantioState.processed})`
      );

      if (rows.length < BATCH_SIZE) break;
    }

    await upsertRows('sync_status', [{ key: 'usuarios_quantio', completed: true }], ['key']).catch(
      (e) => console.error('⚠️ No se pudo marcar sync_status usuarios_quantio:', e.message || e)
    );

    syncUsuariosQuantioState.completed = true;
    const duration = ((Date.now() - startTime) / 1000).toFixed(1);

    return {
      processed: syncUsuariosQuantioState.processed,
      total: syncUsuariosQuantioState.total,
      duration,
    };
  } catch (e) {
    console.error('🔥 Error sync usuarios Quantio:', e);
    throw e;
  } finally {
    syncUsuariosQuantioState.inProgress = false;
  }
}

module.exports = { syncUsuariosQuantioToSupabase, syncUsuariosQuantioState, getQuantioPool };
