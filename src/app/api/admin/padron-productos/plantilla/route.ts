import { requirePermission } from '@/lib/auth/rbac';
import { isPadronDatabaseConfigured } from '@/lib/padron-final-db';
import { generarPlantillaVacia, plantillaFileName } from '@/lib/padron-plantilla-modificacion';
import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

/** GET — plantilla de modificación vacía: idproducto + las columnas editables elegidas. */
export async function GET(request: NextRequest) {
  const guard = await requirePermission('admin.padron_productos');
  if (!guard.ok) return guard.response;

  if (!isPadronDatabaseConfigured()) {
    return NextResponse.json({ error: 'Base padron (abastecimiento) no configurada' }, { status: 503 });
  }

  const columnas = (new URL(request.url).searchParams.get('columns') ?? '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);

  try {
    const buf = await generarPlantillaVacia(columnas);
    return new Response(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${plantillaFileName(false)}"`,
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Error al generar la plantilla';
    const esValidacion = msg.includes('no son editables') || msg.includes('Elegí al menos');
    return NextResponse.json({ error: msg }, { status: esValidacion ? 400 : 500 });
  }
}
