import { execute, insertRows, queryOne } from '@/lib/db/app-db';
import { canSeeAllInventarioTipos, getOperadorRbacContext } from '@/lib/auth/rbac';
import {
  MAX_STOCK_REAL_CAJAS,
  MAX_STOCK_REAL_UNIDADES,
  mensajeMaxStockRealCajas,
  mensajeMaxStockRealUnidades,
} from '@/lib/inventario/stock-limits';
import { validarAccesoControlPorSucursal } from '@/lib/inventario/acceso-control-sucursal';
import {
  esTipoAuditoria,
  esTipoControlVisibleParaOperadorSucursal,
  esTipoInventarioEditableCerrado,
  inferirTipoControlInventario,
} from '@/lib/inventario/tipo-control';
import { bloquearCampoUnidadesInventario } from '@/lib/inventario/fraccionable';
import { getProductoPadronById } from '@/lib/padron-productos-lookup';
import { NextRequest, NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';
import { valorizarYGuardarControl } from '@/lib/inventario/valorizar-control';
import { cargarPeriodosAjustados, periodoYaAjustado } from '@/lib/inventario/periodos-ajustados';
import { ymdDesdeIsoArgentina } from '@/lib/utils';

type ControlParaDetalle = {
  estado: string;
  sucursal_id: number;
  origen: string | null;
  tipo: string | null;
  categoria_macro: string | null;
  descripcion: string | null;
  fecha_fin: string | null;
};

/** Cabecera del control, o null si no existe (o el id no es un uuid válido). */
function cargarControl(controlId: string): Promise<ControlParaDetalle | null> {
  return queryOne<ControlParaDetalle>(
    `select estado, sucursal_id, origen, tipo, categoria_macro, descripcion, fecha_fin
       from controles_inventario
      where id = $1::uuid
      limit 1`,
    [controlId]
  ).catch(() => null);
}

function tocarControl(controlId: string, ahoraIso: string): Promise<unknown> {
  return execute('update controles_inventario set updated_at = $2::timestamptz where id = $1::uuid', [
    controlId,
    ahoraIso,
  ]).catch((e) => console.error('[inventario/detalles] updated_at:', e));
}

interface DetalleBody {
  producto_id_sistema: string;
  codigo_barras?: string | null;
  descripcion: string;
  presentacion?: string;
  laboratorio?: string;
  /** Ubicación física droguería (opcional) */
  sector?: number | null;
  modulo?: string | null;
  fila?: number | null;
  posicion?: number | null;
  stock_sistema: number;
  /** Stock de sistema desglosado, si el frontend lo conoce */
  stock_sist_cajas?: number;
  stock_sist_unidades?: number;
  /** Cantidad contada en cajas (opcional) */
  stock_real_cajas?: number;
  /** Cantidad contada en unidades sueltas (opcional) */
  stock_real_unidades?: number;
  /** Total contado en unidades (si el frontend lo calculó) */
  stock_real: number;
  /** Marca manual de revisión de diferencia (1/0) */
  verificado?: number | boolean | null;
}

/** POST /api/inventario/[id]/detalles - agregar una línea al control */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id: controlId } = await params;

  const sucursalId = await getSucursalIdSesion();
  const esAdmin = canSeeAllInventarioTipos(rbac);

  // Verificar que el control pertenece a la sucursal y está en progreso
  const control = await cargarControl(controlId);

  if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });
  const tipoControl = inferirTipoControlInventario(control);
  if (!esAdmin && !esTipoControlVisibleParaOperadorSucursal(tipoControl)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (
    !validarAccesoControlPorSucursal({
      controlSucursalId: control.sucursal_id,
      cookieSucursalId: sucursalId,
      esAdmin,
      tipoControl,
    })
  ) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (control.estado !== 'en_progreso') {
    return NextResponse.json({ error: 'Control cerrado' }, { status: 400 });
  }

  let body: DetalleBody;
  try {
    body = (await request.json()) as DetalleBody;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }
  if (!String(body?.producto_id_sistema ?? '').trim() || !String(body?.descripcion ?? '').trim()) {
    return NextResponse.json(
      { error: 'producto_id_sistema y descripcion son requeridos' },
      { status: 400 }
    );
  }

  const cajas =
    typeof body.stock_real_cajas === 'number' && !Number.isNaN(body.stock_real_cajas)
      ? body.stock_real_cajas
      : null;
  const unidadesSueltas =
    typeof body.stock_real_unidades === 'number' && !Number.isNaN(body.stock_real_unidades)
      ? body.stock_real_unidades
      : null;

  const sistCajas =
    typeof body.stock_sist_cajas === 'number' && !Number.isNaN(body.stock_sist_cajas)
      ? body.stock_sist_cajas
      : null;
  const sistUnidades =
    typeof body.stock_sist_unidades === 'number' && !Number.isNaN(body.stock_sist_unidades)
      ? body.stock_sist_unidades
      : null;

  if (cajas != null && cajas > MAX_STOCK_REAL_CAJAS) {
    return NextResponse.json({ error: mensajeMaxStockRealCajas() }, { status: 400 });
  }
  if (unidadesSueltas != null && unidadesSueltas > MAX_STOCK_REAL_UNIDADES) {
    return NextResponse.json({ error: mensajeMaxStockRealUnidades() }, { status: 400 });
  }

  const deltaC =
    cajas != null && sistCajas != null ? cajas - sistCajas : 0;
  const deltaU =
    unidadesSueltas != null && sistUnidades != null
      ? unidadesSueltas - sistUnidades
      : 0;

  let estado = 'en_progreso';
  let conDiferencias = 0;
  let auditado = 0;
  if (esTipoAuditoria(tipoControl)) {
    estado = 'auditado';
    auditado = 1;
    conDiferencias = deltaC === 0 && deltaU === 0 ? 0 : 1;
  } else if (deltaC === 0 && deltaU === 0) {
    estado = 'sin_diferencias';
    conDiferencias = 0;
  } else {
    estado = 'con_diferencia';
    conDiferencias = 1;
  }

  let data: Record<string, unknown> | undefined;
  try {
    [data] = await insertRows(
      'controles_inventario_detalle',
      [
        {
          control_id: controlId,
          producto_id_sistema: body.producto_id_sistema,
          codigo_barras: body.codigo_barras ?? null,
          descripcion: body.descripcion,
          presentacion: body.presentacion ?? null,
          laboratorio: body.laboratorio ?? null,
          sector: body.sector ?? null,
          modulo: body.modulo ?? null,
          fila: body.fila ?? null,
          posicion: body.posicion ?? null,
          stock_sistema: body.stock_sistema,
          stock_sist_cajas: sistCajas,
          stock_sist_unidades: sistUnidades,
          stock_real_cajas: cajas,
          stock_real_unidades: unidadesSueltas,
          stock_real: body.stock_real,
          estado,
          con_diferencias: conDiferencias,
          auditado,
          ajustado: 0,
          verificado: 0,
        },
      ],
      { returning: '*' }
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  // Actualizar updated_at del control
  await tocarControl(controlId, new Date().toISOString());

  return NextResponse.json({ data }, { status: 201 });
}

/** PATCH /api/inventario/[id]/detalles - actualizar una línea existente (revisión de diferencias) */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id: controlId } = await params;
  const sucursalId = await getSucursalIdSesion();
  const esAdmin = canSeeAllInventarioTipos(rbac);

  const control = await cargarControl(controlId);

  if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });
  const tipoControl = inferirTipoControlInventario(control);
  if (!esAdmin && !esTipoControlVisibleParaOperadorSucursal(tipoControl)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (
    !validarAccesoControlPorSucursal({
      controlSucursalId: control.sucursal_id,
      cookieSucursalId: sucursalId,
      esAdmin,
      tipoControl,
    })
  ) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  type PatchBody = {
    detalle_id: string;
    stock_real_cajas?: number | null;
    stock_real_unidades?: number | null;
    stock_real: number;
    stock_sist_cajas?: number | null;
    stock_sist_unidades?: number | null;
    verificado?: number | boolean | null;
  };
  let body: PatchBody;
  try {
    body = (await request.json()) as PatchBody;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }

  if (!body?.detalle_id) {
    return NextResponse.json({ error: 'detalle_id requerido' }, { status: 400 });
  }

  const cajas =
    typeof body.stock_real_cajas === 'number' && !Number.isNaN(body.stock_real_cajas)
      ? body.stock_real_cajas
      : null;
  const unidadesSueltas =
    typeof body.stock_real_unidades === 'number' && !Number.isNaN(body.stock_real_unidades)
      ? body.stock_real_unidades
      : null;

  if (cajas != null && cajas > MAX_STOCK_REAL_CAJAS) {
    return NextResponse.json({ error: mensajeMaxStockRealCajas() }, { status: 400 });
  }
  if (unidadesSueltas != null && unidadesSueltas > MAX_STOCK_REAL_UNIDADES) {
    return NextResponse.json({ error: mensajeMaxStockRealUnidades() }, { status: 400 });
  }

  // Obtener stock de sistema actual de la fila para recalcular diferencias
  const detalleActual = await queryOne<{
    stock_sist_cajas: number | null;
    stock_sist_unidades: number | null;
    stock_real_cajas: number | null;
    stock_real_unidades: number | null;
    stock_sistema: number | null;
    verificado: number | null;
    estado: string | null;
    ajustado: number | null;
    producto_id_sistema: string | null;
    codigo_barras: string | null;
  }>(
    `select stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades, stock_sistema,
            verificado, estado, ajustado, producto_id_sistema, codigo_barras
       from controles_inventario_detalle
      where id = $1::uuid
        -- El detalle debe pertenecer al control validado arriba (evita editar líneas de otro control/sucursal).
        and control_id = $2::uuid
      limit 1`,
    [body.detalle_id, controlId]
  ).catch(() => null);

  if (!detalleActual) {
    return NextResponse.json({ error: 'Detalle no encontrado' }, { status: 404 });
  }

  const detalleEstado = (detalleActual as { estado?: string | null }).estado ?? null;
  const detalleAjustado = (detalleActual as { ajustado?: number | null }).ajustado ?? 0;

  // Regla:
  // - En progreso: siempre editable.
  // - Cerrado: editable según tipo de control, solo mientras NO esté ajustado.
  if (control.estado !== 'en_progreso') {
    if (!esTipoInventarioEditableCerrado(tipoControl)) {
      return NextResponse.json(
        { error: 'Este tipo de control cerrado no permite edición de ítems.' },
        { status: 400 }
      );
    }
    if (
      detalleEstado === 'ajustado_sucursal' ||
      detalleEstado === 'ajustado_auditoria' ||
      detalleAjustado === 1
    ) {
      return NextResponse.json(
        { error: 'Este ítem ya fue ajustado y no puede editarse.' },
        { status: 400 }
      );
    }
    const actual = detalleActual as {
      stock_real_cajas?: number | null;
      stock_real_unidades?: number | null;
    };
    const sinDiferencia =
      (actual.stock_real_cajas ?? 0) === (detalleActual.stock_sist_cajas ?? 0) &&
      (actual.stock_real_unidades ?? 0) === (detalleActual.stock_sist_unidades ?? 0);
    if (sinDiferencia && control.estado === 'cerrado' && control.fecha_fin) {
      const dia = ymdDesdeIsoArgentina(control.fecha_fin);
      const periodos = await cargarPeriodosAjustados({
        sucursalId: control.sucursal_id,
        desde: dia,
        hasta: dia,
      });
      if (
        periodoYaAjustado(periodos, {
          sucursalId: control.sucursal_id,
          fechaFinControl: control.fecha_fin,
          origenControl: control.origen,
        })
      ) {
        return NextResponse.json(
          {
            error:
              'El período de este control ya fue ajustado: las líneas sin diferencia ya no se pueden modificar.',
          },
          { status: 400 }
        );
      }
    }
  }

  let sistCajas = detalleActual?.stock_sist_cajas ?? 0;
  let sistUnidades = detalleActual?.stock_sist_unidades ?? 0;

  if (typeof body.stock_sist_cajas === 'number' && !Number.isNaN(body.stock_sist_cajas)) {
    sistCajas = body.stock_sist_cajas;
  }
  if (typeof body.stock_sist_unidades === 'number' && !Number.isNaN(body.stock_sist_unidades)) {
    sistUnidades = body.stock_sist_unidades;
  }

  const detRow = detalleActual as {
    producto_id_sistema?: string | null;
    stock_sistema?: number | string | null;
  };
  const codPlex = parseInt(String(detRow.producto_id_sistema ?? ''), 10);
  let fraccionablePadron: number | undefined;
  if (Number.isFinite(codPlex)) {
    // La línea ya está en el control: vale aunque el producto se haya discontinuado.
    const ficha = await getProductoPadronById(codPlex, { incluirInactivos: true });
    if (ficha?.fraccionable != null) {
      fraccionablePadron = Number(ficha.fraccionable);
    }
  }

  // Alineado con la UI: si no es fraccionable y el sistema no tiene unidades sueltas,
  // se fuerza 0. Si el sistema sí tiene unidades, se permite corregir (p. ej. 20 → 0).
  // Antes se copiaba siempre sistUnidades y el diario (PATCH) nunca marcaba diferencia.
  let unidadesSueltasFinal =
    typeof unidadesSueltas === 'number' && !Number.isNaN(unidadesSueltas) ? unidadesSueltas : null;
  if (bloquearCampoUnidadesInventario(fraccionablePadron, sistUnidades)) {
    unidadesSueltasFinal = 0;
  }

  function inferirUnidadesPorCaja(d: {
    stock_sist_cajas?: number | null;
    stock_sist_unidades?: number | null;
    stock_sistema?: number | string | null;
  }): number {
    let upc = 1;
    const sc = d.stock_sist_cajas != null ? Number(d.stock_sist_cajas) : NaN;
    const su = d.stock_sist_unidades != null ? Number(d.stock_sist_unidades) : NaN;
    const ss = d.stock_sistema != null ? Number(d.stock_sistema) : NaN;
    if (Number.isFinite(sc) && sc > 0 && Number.isFinite(su) && su >= 0 && Number.isFinite(ss)) {
      const num = ss - su;
      const den = sc;
      if (den > 0) {
        const estimado = num / den;
        if (Number.isFinite(estimado) && estimado > 0) upc = estimado;
      }
    }
    return upc;
  }

  const cajasNum = cajas != null && !Number.isNaN(cajas) ? cajas : 0;
  const uSueltasNum =
    unidadesSueltasFinal != null && !Number.isNaN(unidadesSueltasFinal) ? unidadesSueltasFinal : 0;
  const upc = inferirUnidadesPorCaja({
    stock_sist_cajas: sistCajas,
    stock_sist_unidades: sistUnidades,
    stock_sistema: detRow.stock_sistema,
  });
  const stockSistemaRecalculado = sistCajas * upc + sistUnidades;
  const stockRealRecalculado = cajasNum * upc + uSueltasNum;

  const deltaC = cajas != null ? cajas - sistCajas : 0;
  const deltaU =
    unidadesSueltasFinal != null ? unidadesSueltasFinal - sistUnidades : 0;

  let estado = 'en_progreso';
  let conDiferencias = 0;
  let auditado = 0;
  if (esTipoAuditoria(tipoControl)) {
    estado = 'auditado';
    auditado = 1;
    conDiferencias = deltaC === 0 && deltaU === 0 ? 0 : 1;
  } else if (deltaC === 0 && deltaU === 0) {
    estado = 'sin_diferencias';
    conDiferencias = 0;
  } else {
    estado = 'con_diferencia';
    conDiferencias = 1;
  }

  const verificadoSolicitado =
    body.verificado == null
      ? undefined
      : (typeof body.verificado === 'boolean'
          ? body.verificado
          : Number(body.verificado) === 1);
  // Si ya no hay diferencias, no corresponde mantener "verificado".
  const verificadoFinal =
    conDiferencias === 0
      ? 0
      : (verificadoSolicitado !== undefined
          ? (verificadoSolicitado ? 1 : 0)
          : (detalleActual?.verificado === 1 ? 1 : 0));

  const ahora = new Date().toISOString();

  // Quién y cuándo corrigió la línea (la fecha de conteo no se toca).
  let data: Record<string, unknown> | null;
  try {
    data = await queryOne(
      `update controles_inventario_detalle
          set stock_sistema = $3, stock_sist_cajas = $4, stock_sist_unidades = $5,
              stock_real_cajas = $6, stock_real_unidades = $7, stock_real = $8,
              estado = $9, con_diferencias = $10, auditado = $11, verificado = $12,
              editado_por = $13, editado_at = $14::timestamptz
        where id = $1::uuid and control_id = $2::uuid
        returning *`,
      [
        body.detalle_id,
        controlId,
        stockSistemaRecalculado,
        sistCajas,
        sistUnidades,
        cajas,
        unidadesSueltasFinal,
        stockRealRecalculado,
        estado,
        conDiferencias,
        auditado,
        verificadoFinal,
        rbac.operador.idoperador ?? null,
        ahora,
      ]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Detalle no encontrado' }, { status: 500 });

  // Actualizar updated_at del control
  await tocarControl(controlId, ahora);

  // Control ya cerrado: los KPIs y el tablero usan la valorización guardada al cerrarlo, así que
  // se recalcula con la línea corregida (si no, quedaba la diferencia de antes de la edición).
  if (control.estado === 'cerrado') await valorizarYGuardarControl(controlId, ahora);

  return NextResponse.json({ data });
}

/** DELETE /api/inventario/[id]/detalles?detalle_id=xxx - eliminar una línea */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const { id: controlId } = await params;
  const sucursalId = await getSucursalIdSesion();
  const esAdmin = canSeeAllInventarioTipos(rbac);

  const detalleId = new URL(request.url).searchParams.get('detalle_id');
  if (!detalleId) return NextResponse.json({ error: 'detalle_id requerido' }, { status: 400 });

  const control = await cargarControl(controlId);

  if (!control) return NextResponse.json({ error: 'Control no encontrado' }, { status: 404 });
  const tipoControl = inferirTipoControlInventario(control);
  if (!esAdmin && !esTipoControlVisibleParaOperadorSucursal(tipoControl)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (
    !validarAccesoControlPorSucursal({
      controlSucursalId: control.sucursal_id,
      cookieSucursalId: sucursalId,
      esAdmin,
      tipoControl,
    })
  ) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (control.estado !== 'en_progreso') return NextResponse.json({ error: 'Control cerrado' }, { status: 400 });

  let borrados: number;
  try {
    borrados = await execute(
      'delete from controles_inventario_detalle where id = $1::uuid and control_id = $2::uuid',
      [detalleId, controlId]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  if (borrados === 0) {
    return NextResponse.json({ error: 'Detalle no encontrado' }, { status: 404 });
  }

  await tocarControl(controlId, new Date().toISOString());

  return NextResponse.json({ ok: true });
}
