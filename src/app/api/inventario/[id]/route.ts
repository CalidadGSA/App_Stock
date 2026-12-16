import { embed, query, queryOne } from '@/lib/db/app-db';
import {
  canSeeAllInventarioTipos,
  esResponsableContext,
  getOperadorRbacContext,
} from '@/lib/auth/rbac';
import {
  validarAccesoControlPorSucursal,
  sincronizarCookieSucursal,
} from '@/lib/inventario/acceso-control-sucursal';
import {
  esTipoAuditoria,
  esTipoControlVisibleParaOperadorSucursal,
  inferirTipoControlInventario,
} from '@/lib/inventario/tipo-control';
import { diferenciaSucursalParaProducto } from '@/lib/inventario/diferencia-sucursal-auditoria';
import { cargarDiferenciasSucursalPorProducto } from '@/lib/inventario/diferencia-sucursal-auditoria-server';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import {
  debeOcultarInventariosDeAdmin,
  esUsuarioAdminLikeId,
  idsOperadoresAdminLike,
} from '@/lib/auth/operadores-admin-like';
import { NextRequest, NextResponse } from 'next/server';
import { getIdsRefrigeradosPadron, padronProductosDisponible } from '@/lib/padron-productos-lookup';
import { cargarUltimoAjustePorProducto } from '@/lib/inventario/ajustes-producto-sucursal';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/** GET /api/inventario/[id] - obtener un control con sus detalles */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const operador = rbac.operador;

  const { id } = await params;
  const sucursalId = await getSucursalIdSesion();
  const esAdmin = canSeeAllInventarioTipos(rbac);

  type ControlConDetalle = Record<string, unknown> & {
    id: string;
    sucursal_id: number;
    usuario_id: number | null;
    estado: string;
    origen: string | null;
    tipo: string | null;
    descripcion: string | null;
    sucursales: { nombrefantasia?: string } | null;
    controles_inventario_detalle: Array<Record<string, unknown>>;
  };
  let data: ControlConDetalle | null;
  try {
    data = await queryOne<ControlConDetalle>(
      `select c.*,
              ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')},
              ${embed('operadores', ['nombrecompleto'], 'idoperador', 'c.usuario_id')},
              coalesce(
                -- Desempate por ctid (orden físico de inserción), no por id: id es un uuid aleatorio y
                -- mezclaba las listas precargadas cuyas líneas comparten fecha_registro.
                (select json_agg(d order by d.fecha_registro, d.ctid)
                   from controles_inventario_detalle d
                  where d.control_id = c.id),
                '[]'::json
              ) as controles_inventario_detalle
         from controles_inventario c
        where c.id = $1::uuid
        limit 1`,
      [id]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'No encontrado' }, { status: 404 });
  }

  if (!data) return NextResponse.json({ error: 'No encontrado' }, { status: 404 });

  const tipoControl = inferirTipoControlInventario(data);
  if (!esAdmin && !esTipoControlVisibleParaOperadorSucursal(tipoControl)) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }
  if (
    !validarAccesoControlPorSucursal({
      controlSucursalId: data.sucursal_id,
      cookieSucursalId: sucursalId,
      esAdmin,
      tipoControl,
    })
  ) {
    return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
  }

  if (debeOcultarInventariosDeAdmin(rbac)) {
    const idsAdminLike = await idsOperadoresAdminLike();
    if (esUsuarioAdminLikeId(data.usuario_id as number | string | null, idsAdminLike)) {
      return NextResponse.json({ error: 'Sin acceso' }, { status: 403 });
    }
  }

  const sucursalJoin = data.sucursales as { nombrefantasia?: string } | { nombrefantasia?: string }[] | null;
  const sucursalNombre = Array.isArray(sucursalJoin)
    ? sucursalJoin[0]?.nombrefantasia
    : sucursalJoin?.nombrefantasia;
  if (sucursalNombre && String(data.sucursal_id) !== String(sucursalId ?? '')) {
    await sincronizarCookieSucursal(
      data.sucursal_id,
      sucursalNombre,
      await esSucursalDrogueria(Number(data.sucursal_id))
    );
  }
  // Si el inventario está en progreso, solo puede ingresar el operador que lo abrió, un admin o
  // un responsable (que supervisa los de toda la sucursal). Las auditorías ya quedaron afuera
  // arriba: no son visibles para quien no es admin.
  if (
    !esAdmin &&
    !esResponsableContext(rbac) &&
    data.estado === 'en_progreso' &&
    String(data.usuario_id ?? '') !== String(operador.idoperador ?? '')
  ) {
    return NextResponse.json(
      { error: 'Este inventario en progreso solo puede abrirlo el operador que lo inició.' },
      { status: 403 }
    );
  }

  let payload = data as typeof data & { es_drogueria?: boolean };
  const esDrogueria = await esSucursalDrogueria(Number(data.sucursal_id));
  payload = {
    ...payload,
    es_drogueria: esDrogueria,
  };

  if (
    esDrogueria &&
    Array.isArray(data.controles_inventario_detalle) &&
    data.controles_inventario_detalle.length > 0
  ) {
    const detalles = data.controles_inventario_detalle as Array<{
      producto_id_sistema?: string;
      laboratorio?: string | null;
    }>;
    const sinLab = detalles.filter((d) => !String(d.laboratorio ?? '').trim());
    if (sinLab.length > 0) {
      try {
        const { getFichasDesdeProductosQuantio } = await import(
          '@/lib/quantio-productos-lookup'
        );
        const ids = sinLab
          .map((d) => Number(d.producto_id_sistema))
          .filter((n) => Number.isFinite(n) && n > 0);
        const fichas = await getFichasDesdeProductosQuantio(ids);
        const labPorId = new Map(
          fichas.map((f) => [String(f.producto_id_sistema), f.laboratorio ?? null])
        );
        payload = {
          ...payload,
          controles_inventario_detalle: detalles.map((d) => {
            const actual = String(d.laboratorio ?? '').trim();
            if (actual) return d;
            const lab = labPorId.get(String(d.producto_id_sistema ?? ''));
            return lab ? { ...d, laboratorio: lab } : d;
          }),
        };
      } catch (e) {
        console.warn(
          '[inventario/id] enriquecer laboratorio droguería:',
          (e as Error).message
        );
      }
    }
  }

  if (
    esTipoAuditoria(tipoControl) &&
    Array.isArray(payload.controles_inventario_detalle) &&
    payload.controles_inventario_detalle.length > 0
  ) {
    const productoIds = payload.controles_inventario_detalle.map(
      (d: { producto_id_sistema?: string }) => String(d.producto_id_sistema ?? '')
    );
    try {
      const difSucursalMap = await cargarDiferenciasSucursalPorProducto(
        Number(data.sucursal_id),
        productoIds
      );
      payload = {
        ...payload,
        controles_inventario_detalle: payload.controles_inventario_detalle.map(
          (d: { producto_id_sistema?: string }) => {
            const dif = diferenciaSucursalParaProducto(
              difSucursalMap,
              String(d.producto_id_sistema ?? '')
            );
            return {
              ...d,
              diferencia_sucursal_cajas: dif?.cajas ?? null,
              diferencia_sucursal_unidades: dif?.unidades ?? null,
              diferencia_sucursal_operador: dif?.operador ?? null,
            };
          }
        ),
      };
    } catch (e) {
      console.warn('[inventario/id] diferencia sucursal auditoría:', (e as Error).message);
    }
  }

  // Nombre de quien corrigió cada línea (Revisar diferencias / Resumen de diferencias).
  const detallesPayload = (payload.controles_inventario_detalle ?? []) as Array<{ editado_por?: number | null }>;
  const idsEditores = Array.from(
    new Set(detallesPayload.map((d) => d.editado_por).filter((v): v is number => v != null))
  );
  if (idsEditores.length > 0) {
    const ops = await query<{ idoperador: number; nombrecompleto: string | null }>(
      'select idoperador, nombrecompleto from operadores where idoperador = any($1::int[])',
      [idsEditores]
    ).catch(() => []);
    const nombres = new Map(ops.map((o) => [Number(o.idoperador), String(o.nombrecompleto ?? '').trim()]));
    payload = {
      ...payload,
      controles_inventario_detalle: detallesPayload.map((d) => ({
        ...d,
        editado_por_nombre:
          d.editado_por != null ? nombres.get(Number(d.editado_por)) || `Operador ${d.editado_por}` : null,
      })),
    };
  }

  // Refrigerados en una sola consulta al padrón (antes: un fetch por línea desde el cliente).
  const detallesRefrig = (payload.controles_inventario_detalle ?? []) as Array<{
    producto_id_sistema?: string | null;
  }>;
  if (detallesRefrig.length > 0 && padronProductosDisponible()) {
    try {
      const refrigerados = await getIdsRefrigeradosPadron(
        detallesRefrig.map((d) => String(d.producto_id_sistema ?? ''))
      );
      payload = {
        ...payload,
        controles_inventario_detalle: detallesRefrig.map((d) => ({
          ...d,
          refrigerado: refrigerados.has(String(d.producto_id_sistema ?? '').trim()),
        })),
      };
    } catch (e) {
      console.warn('[inventario/id] refrigerados padrón:', (e as Error).message);
    }
  }

  // Revisar diferencias (?ultimo_ajuste=1): último ajuste exportado del producto en la sucursal,
  // solo para las líneas con diferencia. Auditoría ya muestra su propia columna "Ajuste sucursal".
  if (request.nextUrl.searchParams.get('ultimo_ajuste') === '1' && !esTipoAuditoria(tipoControl)) {
    const detalles = (payload.controles_inventario_detalle ?? []) as Array<{
      producto_id_sistema?: string | null;
      con_diferencias?: number | null;
    }>;
    const conDif = detalles.filter((d) => Number(d.con_diferencias ?? 0) === 1);
    if (conDif.length > 0) {
      try {
        const ultimos = await cargarUltimoAjustePorProducto(
          Number(data.sucursal_id),
          conDif.map((d) => d.producto_id_sistema),
          String(data.id)
        );
        payload = {
          ...payload,
          controles_inventario_detalle: detalles.map((d) => ({
            ...d,
            ultimo_ajuste: ultimos.get(String(d.producto_id_sistema ?? '').trim()) ?? null,
          })),
        };
      } catch (e) {
        console.warn('[inventario/id] último ajuste:', (e as Error).message);
      }
    }
  }

  return NextResponse.json({ data: payload });
}
