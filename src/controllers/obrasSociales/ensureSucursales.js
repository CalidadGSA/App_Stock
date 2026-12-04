const { query, insertRows, ident } = require('../../lib/db/app-db-cjs.cjs');

async function ensureSyncInfra() {
  // Tablas que forman parte de la infraestructura de sync legacy → base de la app
  const tablas = [
    'sucursales',
    'operadores',
    'medicamentos',
    'rubros',
    'subrubros',
    'categorias',
    'psicofarmacos',
    'sync_status',
    'audit_log',
  ];

  for (const table of tablas) {
    try {
      await query(`select * from ${ident(table)} limit 1`);
    } catch (error) {
      console.error(`❌ Error verificando tabla ${table} en la base de la app:`, error);
      throw error;
    }
  }

  // Registro de auditoría general de infraestructura de sync
  try {
    await insertRows('audit_log', [
      {
        entity: 'sync_infra',
        action: 'ensure',
        status: 'SUCCESS',
        message:
          'Verificación inicial de tablas de sync (sucursales, operadores, medicamentos, rubros, subrubros, categorias, psicofarmacos, sync_status, audit_log)',
      },
    ]);
  } catch (auditError) {
    console.error('❌ Error escribiendo en audit_log en la base de la app:', auditError);
    throw auditError;
  }

  console.log(
    '📦 Base de la app OK: infraestructura de sync (sucursales/operadores/medicamentos/rubros/subrubros/categorias/psicofarmacos/sync_status/audit_log) accesible'
  );
}

// Alias para mantener la firma usada en main.js (ensureDatos)
module.exports = {
  ensureSyncInfra,
  ensureDatos: ensureSyncInfra,
};
