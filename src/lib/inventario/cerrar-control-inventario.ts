import { execute, query, queryOne } from '@/lib/db/app-db';
import { valorizarYGuardarControl } from '@/lib/inventario/valorizar-control';
import {
  CATEGORIA_MACRO_SIN_PADRON,
  esCategoriaMacroSinPadron,
  sqlFiltroMacro,
} from '@/lib/inventario/categoria-macro';
import { consolidarDiferenciasDetalleControl } from '@/lib/inventario/consolidar-diferencias-detalle';
import { esTipoCierreParcial, esTipoDiario, inferirTipoControlInventario } from '@/lib/inventario/tipo-control';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import {
  incrementarVecesInventariadoDrogueria,
  obtenerTrimestreVigenteDrogueria,
} from '@/lib/inventario/base-productos-drogueria';

export type ControlInventarioParaCerrar = {
  id: string;
  estado: string;
  sucursal_id: number;
  categoria_macro?: string | null;
  fecha_inicio: string;
  origen?: string | null;
  tipo?: string | null;
  descripcion?: string | null;
};

export interface CerrarControlInventarioResult {
  ok: true;
  controlId: string;
  fechaCierre: string;
  lineasConDiferencia: number;
}

export interface CerrarControlInventarioError {
  ok: false;
  controlId: string;
  code: 'no_encontrado' | 'ya_cerrado' | 'error';
  message: string;
}

export type CerrarControlInventarioResponse =
  | CerrarControlInventarioResult
  | CerrarControlInventarioError;

function mensajeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function cerrarControlInventario(
  controlId: string,
  opts?: {
    fechaCierreIso?: string;
    consolidarDiferencias?: boolean;
  }
): Promise<CerrarControlInventarioResponse> {
  let control: ControlInventarioParaCerrar | null;
  try {
    control = await queryOne<ControlInventarioParaCerrar>(
      `select id, estado, sucursal_id, categoria_macro, fecha_inicio, origen, tipo, descripcion
         from controles_inventario
        where id = $1::uuid
        limit 1`,
      [controlId]
    );
  } catch (e) {
    return { ok: false, controlId, code: 'error', message: mensajeError(e) };
  }
  if (!control) {
    return { ok: false, controlId, code: 'no_encontrado', message: 'Control no encontrado' };
  }
  if (control.estado !== 'en_progreso') {
    return { ok: false, controlId, code: 'ya_cerrado', message: 'Ya está cerrado' };
  }

  const fechaCierre = opts?.fechaCierreIso ?? new Date().toISOString();
  const consolidar = opts?.consolidarDiferencias !== false;

  // Inventario por laboratorio y de stock negativo: se cierran hasta donde se llegó. Lo que no
  // se contó se quita, para que no figure como inventariado ni genere diferencias.
  if (esTipoCierreParcial(inferirTipoControlInventario(control))) {
    try {
      await execute(
        `delete from controles_inventario_detalle
          where control_id = $1::uuid and stock_real_cajas is null and stock_real_unidades is null`,
        [controlId]
      );
    } catch (e) {
      return { ok: false, controlId, code: 'error', message: mensajeError(e) };
    }
  }

  let lineasConDiferencia = 0;
  if (consolidar) {
    const res = await consolidarDiferenciasDetalleControl(controlId);
    lineasConDiferencia = res.lineasConDiferencia;
  }

  try {
    await execute(
      `update controles_inventario
          set estado = 'cerrado', fecha_fin = $2::timestamptz, updated_at = $2::timestamptz
        where id = $1::uuid`,
      [controlId, fechaCierre]
    );
  } catch (e) {
    return { ok: false, controlId, code: 'error', message: mensajeError(e) };
  }

  // Valorizar lo controlado para los KPIs. Si falla, el control igual queda cerrado:
  // se puede recalcular después con scripts/valorizar-controles-cerrados.cjs.
  await valorizarYGuardarControl(controlId, fechaCierre);

  try {
    await execute(
      `update controles_inventario_detalle
          set fecha_registro = $2::timestamptz
        where control_id = $1::uuid and con_diferencias = 1`,
      [controlId, fechaCierre]
    );
  } catch (e) {
    return { ok: false, controlId, code: 'error', message: mensajeError(e) };
  }

  const tipoControl = inferirTipoControlInventario(control);
  const categoriaMacro = control.categoria_macro ?? null;
  const sucursalNum = Number(control.sucursal_id);

  if (esTipoDiario(tipoControl) && categoriaMacro && Number.isFinite(sucursalNum)) {
    const fechaControl = String(control.fecha_inicio).slice(0, 10);
    const macroBase = esCategoriaMacroSinPadron(categoriaMacro)
      ? CATEGORIA_MACRO_SIN_PADRON
      : categoriaMacro;
    const esDrogueria = await esSucursalDrogueria(sucursalNum);

    let trimestre: string | null = null;

    if (esDrogueria) {
      const trDro = await obtenerTrimestreVigenteDrogueria(fechaControl, macroBase);
      trimestre = trDro?.trimestre ?? null;
    } else {
      const filtroMacro = sqlFiltroMacro(macroBase, '$3');
      try {
        const trRow = await queryOne<{ trimestre: string }>(
          `select trimestre
             from base_productos
            where idsucursal = $1 and fechainicio <= $2::date and fechafin >= $2::date
              and ${filtroMacro.sql}
            limit 1`,
          [sucursalNum, fechaControl, filtroMacro.valor]
        );
        trimestre = trRow?.trimestre ?? null;
      } catch {
        // Sin trimestre no se incrementa vecesinventariado (igual que antes ante un error).
      }
    }

    if (trimestre) {
      let detRows: Array<{
        producto_id_sistema: string;
        stock_real_cajas: number | null;
        stock_real_unidades: number | null;
      }> = [];
      try {
        detRows = await query(
          `select producto_id_sistema, stock_real_cajas, stock_real_unidades
             from controles_inventario_detalle
            where control_id = $1::uuid`,
          [controlId]
        );
      } catch {
        detRows = [];
      }

      if (detRows.length > 0) {
        const idProductos = Array.from(
          new Set(
            detRows
              .filter((d) => d.stock_real_cajas != null || d.stock_real_unidades != null)
              .map((d) => Number(d.producto_id_sistema))
              .filter((n) => !Number.isNaN(n))
          )
        );

        if (idProductos.length > 0) {
          if (esDrogueria) {
            await incrementarVecesInventariadoDrogueria(trimestre, idProductos);
          } else {
            try {
              await execute(
                `select incrementar_veces_inventariado(
                   p_sucursal_id => $1::int, p_categoria_macro => $2::text,
                   p_trimestre => $3::text, p_id_productos => $4::bigint[])`,
                [sucursalNum, categoriaMacro, trimestre, idProductos]
              );
            } catch (rpcError) {
              console.error('Error al incrementar vecesInventariado en base_productos:', rpcError);
            }
          }
        }
      }
    }
  }

  return { ok: true, controlId, fechaCierre, lineasConDiferencia };
}
