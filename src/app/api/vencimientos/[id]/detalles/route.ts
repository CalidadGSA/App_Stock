import { execute, insertRows, query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { NextRequest, NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

interface VencimientoDetalleBody {
  producto_id_sistema: string;
  codigo_barras?: string | null;
  descripcion: string;
  presentacion?: string;
  laboratorio?: string;
  fecha_vencimiento: string;
  /** Cajas. */
  cantidad: number;
  /** Unidades sueltas (productos fraccionables). */
  cantidad_unidades?: number;
}

function normalizarFechaVencimiento(fechaInput: string): string | null {
  const raw = (fechaInput ?? '').trim();
  if (!raw) return null;

  const ymdMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) return raw;

  const ymMatch = raw.match(/^(\d{4})-(\d{2})$/);
  if (!ymMatch) return null;
  const year = Number(ymMatch[1]);
  const month = Number(ymMatch[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStr = String(month).padStart(2, '0');
  const dayStr = String(lastDay).padStart(2, '0');
  return `${year}-${monthStr}-${dayStr}`;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id: controlId } = await params;
  const sucursalId = await getSucursalIdSesion();

  const control = await buscarControl(controlId);

  if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });
  if (String(control.sucursal_id) !== sucursalId) return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  if (control.estado !== 'en_progreso') return NextResponse.json({ error: 'Control cerrado' }, { status: 400 });

  let body: VencimientoDetalleBody;
  try {
    body = (await request.json()) as VencimientoDetalleBody;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  if (!String(body?.producto_id_sistema ?? '').trim() || !String(body?.descripcion ?? '').trim()) {
    return NextResponse.json(
      { error: 'producto_id_sistema y descripcion son requeridos' },
      { status: 400 }
    );
  }
  const cantidad = Number(body.cantidad ?? 0);
  const cantidadUnidades = Number(body.cantidad_unidades ?? 0);
  if (
    !Number.isInteger(cantidad) ||
    !Number.isInteger(cantidadUnidades) ||
    cantidad < 0 ||
    cantidadUnidades < 0
  ) {
    return NextResponse.json(
      { error: 'Las cajas y las unidades tienen que ser números enteros, sin negativos' },
      { status: 400 }
    );
  }
  if (cantidad === 0 && cantidadUnidades === 0) {
    return NextResponse.json({ error: 'Cargá al menos una caja o una unidad' }, { status: 400 });
  }
  const fechaVencimientoNormalizada = normalizarFechaVencimiento(body.fecha_vencimiento);
  if (!fechaVencimientoNormalizada) {
    return NextResponse.json({ error: 'fecha_vencimiento inválida' }, { status: 400 });
  }

  let data: Record<string, unknown> | undefined;
  try {
    [data] = await insertRows(
      'controles_vencimientos_detalle',
      [
        {
          control_id: controlId,
          producto_id_sistema: body.producto_id_sistema,
          codigo_barras: body.codigo_barras ?? null,
          descripcion: body.descripcion,
          presentacion: body.presentacion ?? null,
          laboratorio: body.laboratorio ?? null,
          fecha_vencimiento: fechaVencimientoNormalizada,
          cantidad,
          // Sin unidades no se manda la columna: toma el default 0.
          ...(cantidadUnidades > 0 ? { cantidad_unidades: cantidadUnidades } : {}),
        },
      ],
      { returning: '*' }
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  await tocarControl(controlId);

  return NextResponse.json({ data }, { status: 201 });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id: controlId } = await params;
  const sucursalId = await getSucursalIdSesion();
  const detalleId = new URL(request.url).searchParams.get('detalle_id');
  if (!detalleId) return NextResponse.json({ error: 'detalle_id requerido' }, { status: 400 });

  const control = await buscarControl(controlId);

  if (!control || String(control.sucursal_id) !== sucursalId) return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  if (control.estado !== 'en_progreso') return NextResponse.json({ error: 'Control cerrado' }, { status: 400 });

  // Scope al control validado: evita borrar líneas de otro control/sucursal por id.
  let borrados: Array<{ id: string }>;
  try {
    borrados = await query<{ id: string }>(
      'delete from controles_vencimientos_detalle where id = $1::uuid and control_id = $2::uuid returning id',
      [detalleId, controlId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (borrados.length === 0) {
    return NextResponse.json({ error: 'Detalle no encontrado' }, { status: 404 });
  }

  await tocarControl(controlId);

  return NextResponse.json({ ok: true });
}

/** Control o null: un id que no es uuid cuenta como inexistente. */
async function buscarControl(controlId: string) {
  return queryOne<{ estado: string; sucursal_id: number }>(
    'select estado, sucursal_id from controles_vencimientos where id = $1::uuid',
    [controlId]
  ).catch(() => null);
}

async function tocarControl(controlId: string) {
  await execute('update controles_vencimientos set updated_at = now() where id = $1::uuid', [controlId]).catch(
    (e: unknown) => console.error('controles_vencimientos updated_at:', e)
  );
}
