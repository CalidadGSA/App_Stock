import { insertRows, query } from '@/lib/db/app-db';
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

  const esAdmin = canSeeAllInventarioTipos(rbac);
  const tipoObjetivo =
    esAdmin ? 'ocasional_auditoria' : 'ocasional_sucursal';

  let controlesAbiertos: Array<{
    id: string;
    origen: string | null;
    tipo: string | null;
    categoria_macro: string | null;
    descripcion: string | null;
  }>;
  try {
    controlesAbiertos = await query(
      `select id, origen, tipo, categoria_macro, descripcion
         from controles_inventario
        where sucursal_id = $1 and estado = 'en_progreso'`,
      [parseInt(sucursalId, 10)]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const controlAbiertoMismoTipo = controlesAbiertos.find(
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

  let data: Record<string, unknown> | undefined;
  try {
    [data] = await insertRows('controles_inventario', [{ ...fila, motivo, descripcion: descripcionLibre || null }], {
      returning: '*',
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Error al crear inventario ocasional' },
      { status: 500 }
    );
  }

  if (!data) {
    return NextResponse.json({ error: 'Error al crear inventario ocasional' }, { status: 500 });
  }

  return NextResponse.json({ data }, { status: 201 });
}

