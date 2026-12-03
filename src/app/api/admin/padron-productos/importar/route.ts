import { requirePermission } from '@/lib/auth/rbac';
import { isPadronDatabaseConfigured } from '@/lib/padron-final-db';
import {
  MAX_BYTES_IMPORTACION,
  importarPlantillaPadron,
} from '@/lib/padron-plantilla-modificacion';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const maxDuration = 300;

/**
 * POST (multipart) — importa una plantilla de modificación del padrón.
 * Campos: `archivo` (.xlsx), `aplicar` ('1' escribe; si no, solo vista previa),
 * `vaciar` ('1': una celda vacía borra el valor; si no, se ignora).
 */
export async function POST(request: NextRequest) {
  const guard = await requirePermission('admin.padron_productos');
  if (!guard.ok) return guard.response;

  if (!isPadronDatabaseConfigured()) {
    return NextResponse.json({ error: 'Base padron (abastecimiento) no configurada' }, { status: 503 });
  }

  const form = await request.formData().catch(() => null);
  const archivo = form?.get('archivo');
  if (!archivo || typeof archivo === 'string') {
    return NextResponse.json({ error: 'Adjuntá el archivo Excel' }, { status: 400 });
  }
  if (archivo.size > MAX_BYTES_IMPORTACION) {
    return NextResponse.json(
      { error: `El archivo supera los ${Math.round(MAX_BYTES_IMPORTACION / 1024 / 1024)} MB` },
      { status: 400 }
    );
  }
  const aplicar = form?.get('aplicar') === '1';
  const vaciar = form?.get('vaciar') === '1';

  try {
    const res = await importarPlantillaPadron(await archivo.arrayBuffer(), { aplicar, vaciar });
    if (res.aplicado) {
      // Traza de auditoría: quién importó qué.
      console.info('[padron importar]', {
        operador: guard.ctx.operador.operador,
        idoperador: guard.ctx.operador.idoperador,
        archivo: archivo.name,
        columnas: Object.keys(res.cambiosPorColumna),
        productos: res.actualizados,
        cambios: res.totalCambios,
        vaciar,
      });
    }
    return NextResponse.json(res);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Error al importar la plantilla';
    const esValidacion =
      msg.startsWith('No se pudo leer') ||
      msg.startsWith('Falta la columna') ||
      msg.startsWith('El archivo');
    return NextResponse.json({ error: msg }, { status: esValidacion ? 400 : 500 });
  }
}
