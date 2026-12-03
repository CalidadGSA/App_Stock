/**
 * Deshace una marca masiva de «devuelto» en controles_vencimientos_detalle a partir del backup
 * que se tomó antes de aplicarla (JSON con `ids`). Solo vuelve a 0 las líneas del backup que
 * siguen con devuelto = 1 y no están en ninguna devolución registrada después.
 *
 * Uso:
 *   npx tsx --env-file=.env.local scripts/deshacer-marcar-devuelto.ts backups/<archivo>.json
 */
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';

(async () => {
  const archivo = process.argv[2];
  if (!archivo) throw new Error('Falta el archivo de backup');
  const backup = JSON.parse(readFileSync(archivo, 'utf-8')) as { ids: string[] };
  const s = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

  // Las que después se devolvieron de verdad desde la pantalla no se tocan.
  const conDevolucion = new Set<string>();
  for (let i = 0; i < backup.ids.length; i += 100) {
    const { data, error } = await s
      .from('devoluciones_vencimientos_detalle')
      .select('detalle_vencimiento_id')
      .in('detalle_vencimiento_id', backup.ids.slice(i, i + 100));
    if (error) throw error;
    for (const r of data ?? []) conDevolucion.add(String(r.detalle_vencimiento_id));
  }
  const ids = backup.ids.filter((id) => !conDevolucion.has(id));

  let revertidas = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await s
      .from('controles_vencimientos_detalle')
      .update({ devuelto: 0 })
      .in('id', ids.slice(i, i + 100))
      .eq('devuelto', 1)
      .select('id');
    if (error) throw error;
    revertidas += data?.length ?? 0;
  }
  console.log(`Revertidas ${revertidas} de ${backup.ids.length} (${conDevolucion.size} con devolución real, sin tocar).`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
