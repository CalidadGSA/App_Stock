/**
 * Valoriza los controles de inventario ya cerrados que todavía no tienen los montos guardados
 * (columnas de la migración 033). A partir de ahora cada cierre se valoriza solo; esto es para
 * el histórico.
 *
 * Importa módulos TypeScript con alias `@/`, así que va con el loader de tsx:
 *
 *   npm run valorizar:controles                                → todos los pendientes
 *   node --import tsx scripts/valorizar-controles-cerrados.cjs --desde=2026-07-01
 *   node --import tsx scripts/valorizar-controles-cerrados.cjs --limite=200
 *   node --import tsx scripts/valorizar-controles-cerrados.cjs --rehacer
 */

require('../src/load-env');

function arg(nombre, porDefecto) {
  const found = process.argv.find((a) => a.startsWith(`--${nombre}=`));
  return found ? found.split('=')[1] : porDefecto;
}

async function main() {
  const { execute, query } = await import('../src/lib/db/app-db.ts');
  const { calcularValorizacionControl } = await import(
    '../src/lib/inventario/valorizar-control.ts'
  );

  const desde = arg('desde', null);
  const limite = parseInt(arg('limite', '0'), 10) || 0;
  const rehacer = process.argv.includes('--rehacer');

  // Si los primeros N fallan todos (Onze caído, por ejemplo), no tiene sentido seguir.
  const CORTE_SIN_EXITOS = 1000;

  const filtros = ["estado = 'cerrado'", 'fecha_fin is not null'];
  const params = [];
  if (!rehacer) filtros.push('valorizado_at is null');
  if (desde) {
    params.push(`${desde}T00:00:00-03:00`);
    filtros.push(`fecha_fin >= $${params.length}::timestamptz`);
  }
  if (limite > 0) params.push(limite);

  let controles;
  try {
    controles = await query(
      `select id, sucursal_id, fecha_fin
         from controles_inventario
        where ${filtros.join(' and ')}
        order by fecha_fin desc, id
        ${limite > 0 ? `limit $${params.length}` : ''}`,
      params
    );
  } catch (e) {
    console.error('No se pudieron listar los controles:', e instanceof Error ? e.message : e);
    process.exit(1);
  }

  console.log(`Controles a valorizar: ${controles.length}`);

  let ok = 0;
  let fallos = 0;
  let totalControlado = 0;
  let totalFaltante = 0;
  let procesados = 0;

  for (const c of controles) {
    if (ok === 0 && fallos >= CORTE_SIN_EXITOS) break;
    procesados += 1;
    try {
      const v = await calcularValorizacionControl(c.id);
      await execute(
        `update controles_inventario
            set lineas_controladas = $1, stock_controlado_costo = $2, dif_negativa_costo = $3,
                dif_positiva_costo = $4, valorizado_at = $5
          where id = $6`,
        [
          v.lineas_controladas,
          v.stock_controlado_costo,
          v.dif_negativa_costo,
          v.dif_positiva_costo,
          new Date().toISOString(),
          c.id,
        ]
      );

      ok += 1;
      totalControlado += v.stock_controlado_costo;
      totalFaltante += v.dif_negativa_costo;

      if (procesados % 100 === 0) {
        console.log(`  ${procesados} procesados · ok ${ok} · fallos ${fallos}`);
      }
    } catch (e) {
      fallos += 1;
      console.error(`  control ${c.id}:`, e instanceof Error ? e.message : e);
    }
  }

  console.log(
    `\nListo: ${ok} valorizados, ${fallos} con error.\n` +
      `Stock controlado acumulado: $${totalControlado.toLocaleString('es-AR')}\n` +
      `Faltantes acumulados: $${totalFaltante.toLocaleString('es-AR')}`
  );

  const { cerrarOnzePool } = await import('../src/lib/legacy-db/mysql-stock.ts');
  await cerrarOnzePool();
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
