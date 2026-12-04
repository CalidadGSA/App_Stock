require('../src/load-env');

async function main() {
  const { query } = await import('../src/lib/db/app-db.ts');
  const { ejecutarCierreInventariosVencidos } = await import(
    '../src/lib/inventario/cierre-inventarios-vencidos.ts'
  );

  const horas = parseInt(process.env.INVENTARIO_CIERRE_HORAS || '72', 10);
  const res = await ejecutarCierreInventariosVencidos({
    horasAbiertas: Number.isFinite(horas) && horas > 0 ? horas : 72,
  });

  console.log(JSON.stringify(res, null, 2));

  // Snapshot del stock valorizado (KPIs mensuales): a las 00:00 del día 1 cierra el mes anterior.
  try {
    const { tomarSnapshotStockValorizadoDiario } = await import('../src/lib/kpis/kpis-mensuales.ts');
    const { SUCURSALES_EXCLUIDAS_LOGIN } = await import('../src/lib/sucursales/login-sucursales.ts');
    const sucs = await query(
      'select sucursal from sucursales where activa = true and sucursal <> all($1::int[])',
      [SUCURSALES_EXCLUIDAS_LOGIN]
    );
    const ids = sucs.map((r) => Number(r.sucursal)).filter((n) => Number.isFinite(n));
    const snap = await tomarSnapshotStockValorizadoDiario(ids);
    console.log('Snapshot stock valorizado:', JSON.stringify(snap));

    // Avance de inventario del mes (KPI esperado vs real): mismo criterio de cierre de mes.
    const { tomarSnapshotAvanceConCierreDeMes } = await import(
      '../src/lib/kpis/avance-inventario.ts'
    );
    const { esSucursalDrogueriaPorId } = await import('../src/lib/sucursales/drogueria.ts');
    const { fechaHoyArgentinaYmd } = await import('../src/lib/utils.ts');
    const avance = await tomarSnapshotAvanceConCierreDeMes(
      ids.map((id) => ({ id, esDrogueria: esSucursalDrogueriaPorId(id) })),
      fechaHoyArgentinaYmd()
    );
    console.log(
      'Snapshot avance inventario:',
      `mes en curso ${avance.mesActual} sucursales · cierre del mes anterior ${avance.mesAnterior}`
    );
  } catch (e) {
    console.error('Snapshots de KPIs fallaron:', e instanceof Error ? e.message : e);
  } finally {
    // El pool MySQL (keep-alive) mantendría vivo el proceso y el cron acumularía hijos.
    const { cerrarOnzePool } = await import('../src/lib/legacy-db/mysql-stock.ts');
    await cerrarOnzePool();
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
