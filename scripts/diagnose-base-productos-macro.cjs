require('../src/load-env.js');
const { ident, query, queryOne } = require('../src/lib/db/app-db-cjs.cjs');

function fechaHoyArgentinaYmd() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function contar(sucId, trimestre, patronMacro) {
  const sql =
    'select count(*)::int as n from base_productos where idsucursal = $1 and trimestre = $2' +
    (patronMacro != null ? ' and categoriamacro ilike $3' : '');
  const params = patronMacro != null ? [sucId, trimestre, patronMacro] : [sucId, trimestre];
  const fila = await queryOne(sql, params);
  return fila?.n ?? 0;
}

async function main() {
  const hoy = fechaHoyArgentinaYmd();
  console.log('Hoy AR:', hoy);

  let sucursales;
  try {
    sucursales = await query(
      'select sucursal, nombrefantasia from sucursales where nombrefantasia ilike $1',
      ['%CENTRAL%']
    );
  } catch (e) {
    console.error(e);
    process.exit(1);
  }

  console.log('Sucursales CENTRAL:', sucursales);

  for (const suc of sucursales) {
    const sucId = suc.sucursal;
    const tr = await queryOne(
      `select trimestre, fechainicio, fechafin
         from base_productos
        where idsucursal = $1 and fechainicio <= $2::date and fechafin >= $2::date
        limit 1`,
      [sucId, hoy]
    );

    const trimestre = tr?.trimestre;
    console.log(`\n=== Sucursal ${sucId} (${suc.nombrefantasia}) trimestre vigente: ${trimestre} ===`);
    if (!trimestre) continue;

    const totalAll = await contar(sucId, trimestre, null);
    console.log('Total filas trimestre:', totalAll);

    const macros = [
      'FARMA',
      'BIENESTAR',
      'PSICOTROPICOS',
      'PSICOTROPICO',
      'Sin padron',
      'Sin padrón',
      'SIN PADRON',
      'SIN PADRÓN',
    ];
    let sumMacros = 0;
    for (const m of macros) {
      const count = await contar(sucId, trimestre, m);
      if (count > 0) {
        console.log(`  ilike '${m}':`, count);
        if (['FARMA', 'BIENESTAR', 'PSICOTROPICOS'].includes(m)) sumMacros += count;
      }
    }
    console.log('Suma FARMA+BIENESTAR+PSICOTROPICOS (ilike exacto):', sumMacros);

    // Simula obtenerProgresoPorMacroTrimestre + totalesDesdeProgresoPorMacro
    const MACROS = ['FARMA', 'BIENESTAR', 'PSICOTROPICOS'];
    let simTotal = 0;
    for (const macro of MACROS) {
      simTotal += await contar(sucId, trimestre, macro);
    }
    console.log('Total simulado progreso (suma 3 macros):', simTotal);

    // Probar qué columna resuelve resolverCampoMacro (como en trimestre-base)
    const MACRO_FIELDS = ['categoriamacro', 'categoriaMacro', 'categoria_macro'];
    for (const mf of MACRO_FIELDS) {
      let error = null;
      try {
        await query(
          `select ${ident(mf)} from base_productos where idsucursal = $1 and trimestre = $2 limit 1`,
          [sucId, trimestre]
        );
      } catch (e) {
        error = e;
      }
      console.log(`  probe select ${mf}:`, error ? `ERROR ${error.message}` : 'ok');
    }

    const padronLike = await contar(sucId, trimestre, '%padron%');
    console.log("ilike '%padron%':", padronLike);

    const distinct = await query(
      `select coalesce(categoriamacro, '(null)') as k, count(*)::int as n
         from base_productos
        where idsucursal = $1 and trimestre = $2
        group by 1`,
      [sucId, trimestre]
    );

    console.log('Distinct categoriamacro (conteo real):');
    distinct
      .sort((a, b) => b.n - a.n)
      .forEach(({ k, n }) => console.log(`  ${JSON.stringify(k)}: ${n}`));
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
