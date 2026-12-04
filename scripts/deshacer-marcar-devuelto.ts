/**
 * Deshace una marca masiva de «devuelto» en controles_vencimientos_detalle a partir del backup
 * que se tomó antes de aplicarla (JSON con `ids`). Solo vuelve a 0 las líneas del backup que
 * siguen con devuelto = 1 y no están en ninguna devolución registrada después.
 *
 * Uso:
 *   npx tsx --env-file=.env.local scripts/deshacer-marcar-devuelto.ts backups/<archivo>.json
 */
import { readFileSync } from 'fs';
import { query } from '@/lib/db/app-db';

(async () => {
  const archivo = process.argv[2];
  if (!archivo) throw new Error('Falta el archivo de backup');
  const backup = JSON.parse(readFileSync(archivo, 'utf-8')) as { ids: string[] };

  // Las que después se devolvieron de verdad desde la pantalla no se tocan.
  const conDevolucionRows = await query<{ detalle_vencimiento_id: string }>(
    `select distinct detalle_vencimiento_id
       from devoluciones_vencimientos_detalle
      where detalle_vencimiento_id = any($1::uuid[])`,
    [backup.ids]
  );
  const conDevolucion = new Set(conDevolucionRows.map((r) => String(r.detalle_vencimiento_id)));
  const ids = backup.ids.filter((id) => !conDevolucion.has(id));

  const revertidas = await query<{ id: string }>(
    `update controles_vencimientos_detalle
        set devuelto = 0
      where id = any($1::uuid[]) and devuelto = 1
      returning id`,
    [ids]
  );
  console.log(
    `Revertidas ${revertidas.length} de ${backup.ids.length} (${conDevolucion.size} con devolución real, sin tocar).`
  );
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
