import { requirePermission } from '@/lib/auth/rbac';
import { isPadronDatabaseConfigured } from '@/lib/padron-final-db';
import {
  MAX_BYTES_IMPORTACION,
  MAX_CORRECCIONES,
  importarPlantillaPadron,
  type CorreccionImportacion,
} from '@/lib/padron-plantilla-modificacion';
import { NextRequest, NextResponse } from 'next/server';
import { esErrorDatoInvalidoPadron } from '@/lib/padron/droguerias-compra-db';

export const runtime = 'nodejs';
export const maxDuration = 300;

/**
 * POST (multipart) — importa una plantilla de modificación del padrón.
 * Campos: `archivo` (.xlsx), `aplicar` ('1' escribe; si no, solo vista previa),
 * `vaciar` ('1': una celda vacía borra el valor; si no, se ignora),
 * `correcciones` (JSON opcional: [{ pk, columna, valor }] corregidos en la vista previa).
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
  const correcciones = leerCorrecciones(form?.get('correcciones'));
  if (correcciones === 'invalido') {
    return NextResponse.json({ error: 'Las correcciones enviadas no son válidas' }, { status: 400 });
  }

  try {
    const res = await importarPlantillaPadron(await archivo.arrayBuffer(), { aplicar, vaciar, correcciones });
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
        correcciones: correcciones.length,
      });
    }
    return NextResponse.json(res);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Error al importar la plantilla';
    const esValidacion =
      esErrorDatoInvalidoPadron(e) ||
      msg.startsWith('No se pudo leer') ||
      msg.startsWith('Falta la columna') ||
      msg.startsWith('El archivo');
    return NextResponse.json({ error: msg }, { status: esValidacion ? 400 : 500 });
  }
}

function leerCorrecciones(campo: FormDataEntryValue | null | undefined): CorreccionImportacion[] | 'invalido' {
  if (campo == null || campo === '') return [];
  if (typeof campo !== 'string') return 'invalido';
  let datos: unknown;
  try {
    datos = JSON.parse(campo);
  } catch {
    return 'invalido';
  }
  if (!Array.isArray(datos) || datos.length > MAX_CORRECCIONES) return 'invalido';
  const out: CorreccionImportacion[] = [];
  for (const d of datos) {
    const c = d as Partial<CorreccionImportacion> | null;
    if (
      !c ||
      typeof c.pk !== 'string' ||
      typeof c.columna !== 'string' ||
      !(c.valor === null || typeof c.valor === 'string')
    ) {
      return 'invalido';
    }
    out.push({ pk: c.pk, columna: c.columna, valor: c.valor === null ? null : c.valor.slice(0, 2000) });
  }
  return out;
}
