/**
 * Reclasifica `base_productos` de un trimestre según `padron_final.categoriastock`.
 * Es lo mismo que hace el botón «Reclasificar modificados» de /admin/base-productos; la lógica
 * está en src/lib/inventario/reclasificar-base/reclasificar.ts.
 *
 *   npx tsx --env-file=.env.local scripts/reclasificar-base-categoriastock.ts            # simula
 *   npx tsx --env-file=.env.local scripts/reclasificar-base-categoriastock.ts --aplicar  # escribe
 *   npx tsx --env-file=.env.local scripts/reclasificar-base-categoriastock.ts --restaurar backups/archivo.json
 *
 * Opciones: `--trimestre Q42026` (por defecto Q42026).
 */

import { createClient } from '@supabase/supabase-js';
import { getPadronPool } from '@/lib/padron-final-db';
import {
  ejecutarReclasificacion,
  restaurarReclasificacion,
} from '@/lib/inventario/reclasificar-base/reclasificar';

function argumento(nombre: string): string | null {
  const i = process.argv.indexOf(nombre);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main(): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Faltan NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.');
  const admin = createClient(url, key, { auth: { persistSession: false } });

  const archivoRestaurar = argumento('--restaurar');
  if (archivoRestaurar) {
    await restaurarReclasificacion(admin, archivoRestaurar, (l) => console.log(l));
    return;
  }

  const trimestre = argumento('--trimestre') ?? 'Q42026';
  const aplicar = process.argv.includes('--aplicar');
  console.log(`${aplicar ? 'APLICANDO' : 'SIMULACIÓN (sin --aplicar no se escribe nada)'} — ${trimestre}\n`);

  const r = await ejecutarReclasificacion(admin, {
    trimestre,
    aplicar,
    onPaso: aplicar ? (m) => console.log(`  ${m}`) : undefined,
  });

  console.log(`\nSucursales: ${r.filas} filas en ${r.sucursales} sucursales (la droguería no se toca)`);
  console.log('  categorías antes: ', r.porCategoriaAntes);
  console.log('  categorías después:', r.porCategoriaDespues);
  console.log('  cambios de categoría:', r.cambiosDeCategoria);
  console.log(
    `  cambian de categoría ${r.cambianDeCategoria} (ya inventariados: ${r.yaInventariadas}, conservan su conteo); ` +
      `filas a escribir (categoría u orden): ${r.filasAEscribir}`
  );
  console.log(`\nCantidades diarias (${r.diasHabiles} días hábiles), antes → después:`);
  for (const c of r.cantidadesDiarias) {
    console.log(
      `  suc ${String(c.idSucursal).padStart(3)} ${c.categoriaMacro.padEnd(14)} ` +
        `total ${c.totalAntes ?? '-'} → ${c.totalDespues}, diaria ${c.diariaAntes ?? '-'} → ${c.diariaDespues}`
    );
  }

  if (!aplicar) {
    console.log('\nNo se escribió nada. Para aplicar: agregar --aplicar.');
    return;
  }
  if (!r.aplicado) {
    console.log('\nNo había nada para cambiar.');
    return;
  }
  console.log(`\nRespaldo: ${r.archivoRespaldo}`);
  console.log(`Filas escritas: ${r.filasEscritas}`);
  if (r.cantidadesGuardadas) {
    const g = r.cantidadesGuardadas;
    console.log(`Cantidades diarias: ${g.actualizadas} actualizadas, ${g.agregadas} agregadas, ${g.borradas} borradas`);
  }
  console.log(
    r.retenidas > 0
      ? `\nListo, pero ${r.retenidas} productos quedaron sin mover por estar en inventarios abiertos: aplicar la migración 036 y volver a correr.`
      : '\nListo. No quedó nada pendiente.'
  );
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => getPadronPool().end().catch(() => undefined));
