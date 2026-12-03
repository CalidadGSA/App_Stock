import { createAdminClient } from '@/lib/supabase/server';
import { canSeeAllInventarioTipos, getOperadorRbacContext } from '@/lib/auth/rbac';
import {
  inferirTipoControlInventario,
  nombreTipoControlInventario,
} from '@/lib/inventario/tipo-control';
import {
  validarMotivoOcasional,
  type MotivoInventarioOcasional,
} from '@/lib/inventario/motivos-ocasional';
import { NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/** POST /api/inventario/ocasional - crear inventario ocasional (admin y operadores) */
export async function POST(request: Request) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const operador = rbac.operador;

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  let body: { motivo?: string; descripcion?: string; confirm_override?: boolean } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    // body vacío: la validación del motivo responde el error
  }

  // Motivo predefinido obligatorio; descripción opcional (obligatoria con «Otro»).
  const descripcionLibre = typeof body.descripcion === 'string' ? body.descripcion.trim() : '';
  const errorMotivo = validarMotivoOcasional(body.motivo, descripcionLibre);
  if (errorMotivo) {
    return NextResponse.json({ error: errorMotivo }, { status: 400 });
  }
  const motivo = body.motivo as MotivoInventarioOcasional;

  const admin = await createAdminClient();
  const esAdmin = canSeeAllInventarioTipos(rbac);
  const tipoObjetivo =
    esAdmin ? 'ocasional_auditoria' : 'ocasional_sucursal';

  const { data: controlesAbiertos, error: abiertosError } = await admin
    .from('controles_inventario')
    .select('id, origen, tipo, categoria_macro, descripcion')
    .eq('sucursal_id', parseInt(sucursalId, 10))
    .eq('estado', 'en_progreso');

  if (abiertosError) {
    return NextResponse.json({ error: abiertosError.message }, { status: 500 });
  }

  const controlAbiertoMismoTipo = (controlesAbiertos ?? []).find(
    (control) => inferirTipoControlInventario(control) === tipoObjetivo
  );

  if (controlAbiertoMismoTipo) {
    const warning = `Ya hay un ${nombreTipoControlInventario(tipoObjetivo)} abierto. ¿Querés crearlo de todas formas?`;

    if (body.confirm_override !== true) {
      return NextResponse.json(
        {
          error: warning,
          warning,
          requires_confirmation: true,
        },
        { status: 409 }
      );
    }
  }

  const fila = {
    sucursal_id: parseInt(sucursalId, 10),
    usuario_id: operador.idoperador,
    origen: esAdmin ? 'Auditoria' : 'Sucursal',
    tipo: esAdmin ? 'ocasional_auditoria' : 'ocasional_sucursal',
  };

  let { data, error } = await admin
    .from('controles_inventario')
    .insert({ ...fila, motivo, descripcion: descripcionLibre || null })
    .select()
    .single();

  // Sin la migración 050 no existe la columna `motivo`: se guarda en la descripción para no
  // bloquear la creación del inventario.
  if (error && /motivo/i.test(error.message)) {
    console.warn('[inventario/ocasional] sin columna motivo (migración 050):', error.message);
    ({ data, error } = await admin
      .from('controles_inventario')
      .insert({
        ...fila,
        descripcion: descripcionLibre ? `${motivo} — ${descripcionLibre}` : motivo,
      })
      .select()
      .single());
  }

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? 'Error al crear inventario ocasional' },
      { status: 500 }
    );
  }

  return NextResponse.json({ data }, { status: 201 });
}

