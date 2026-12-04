import { execute, insertRows, query } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import {
  getCategoriaPorSubrubroOnze,
  getNombresCategoriasOnze,
} from '@/lib/legacy-db/onze-catalogos';
import { requirePermission } from '@/lib/auth/rbac';
import {
  type CategoriaMacro,
  esCategoriaMacro,
  normalizarCategoriaMacro,
} from '@/lib/inventario/categoria-macro';
import {
  inferirTipoControlInventario,
  nombreTipoControlInventario,
  type TipoControlInventario,
} from '@/lib/inventario/tipo-control';
import { esProductoControlado } from '@/lib/medicamentos/clasificacion-controlados';
import { getPadronPorProductos } from '@/lib/padron-final-db';
import {
  getCostosMedicamentosOnze,
  getFichasMedicamento,
  getUnidadesPorCajaOnze,
} from '@/lib/legacy-db/onze-medicamentos';
import { cajasEquivalentes } from '@/lib/inventario/diferencia-valorizada';
import { macroDesdePadron, padronParaProducto } from '@/lib/vencimientos-drogueria-lab';
import { macroDesdeCategoriaStock } from '@/lib/inventario/generar-base/padron';
import { NextResponse } from 'next/server';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

const DETALLE_SELECT_AUDITORIA =
  'id, control_id, producto_id_sistema, codigo_barras, descripcion, presentacion, laboratorio, stock_sistema, stock_sist_cajas, stock_sist_unidades, stock_real_cajas, stock_real_unidades, diferencia, estado, auditado, ajustado, con_diferencias, fecha_registro';

const LIMITE_AUDITORIA_PSICO = 30;
const LIMITE_AUDITORIA_OTRAS = 50;

/** Una diferencia ajustada hace más de esto sin auditar se da por vencida (sale de la cola). */
const DIAS_VENCIMIENTO_AUDITORIA = 90;
/** Diferencias de menos de este valor (cajas × costo) no se auditan. Los psicotrópicos, siempre. */
const VALOR_MINIMO_AUDITORIA = 5000;

function clavesProductoId(id: string | number | null | undefined): string[] {
  const s = String(id ?? '').trim();
  if (!s) return [];
  const keys = new Set<string>([s]);
  const n = Number(s);
  if (Number.isFinite(n)) keys.add(String(n));
  return Array.from(keys);
}

function idProductoCanonico(id: string | number | null | undefined): string {
  const keys = clavesProductoId(id);
  if (keys.length === 0) return '';
  const n = Number(keys[0]);
  return Number.isFinite(n) ? String(n) : keys[0];
}

function esPsicotropicoProducto(productoId: string, psicotropicosIds: Set<string>): boolean {
  return clavesProductoId(productoId).some((k) => psicotropicosIds.has(k));
}

/**
 * Categoría del producto en la auditoría: la misma que en la base de inventario
 * (`categoriastock` del padrón). Si no tiene una categoría de stock reconocida: psicotrópico
 * si el ERP lo marca controlado; si no, `cat_macro` del padrón; si no, FARMA.
 */
function macroProductoAuditoria(
  productoId: string,
  padron: Awaited<ReturnType<typeof getPadronPorProductos>>,
  psicotropicosIds: Set<string>
): CategoriaMacro {
  const porStock = macroDesdeCategoriaStock(padronParaProducto(padron, productoId)?.categoriastock);
  if (porStock === 'Farma') return 'FARMA';
  if (porStock === 'Bienestar') return 'BIENESTAR';
  if (porStock === 'Psicotropicos') return 'PSICOTROPICOS';
  if (esPsicotropicoProducto(productoId, psicotropicosIds)) return 'PSICOTROPICOS';
  const desdePadron = macroDesdePadron(padronParaProducto(padron, productoId)?.cat_macro);
  if (desdePadron) return desdePadron;
  return 'FARMA';
}

function normalizarEstadoDetalle(estado: string | null | undefined): string {
  return String(estado ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function fechaDetalleMs(detalle: { fecha_registro?: string | null }): number {
  const ms = Date.parse(String(detalle.fecha_registro ?? ''));
  return Number.isFinite(ms) ? ms : 0;
}

function detalleElegibleParaAuditoria(detalle: DetalleConDiferencia): boolean {
  const estado = normalizarEstadoDetalle(detalle.estado);
  if (Number(detalle.auditado ?? 0) === 1) return false;
  if (estado === 'descartado') return false;
  if (estado === 'ajustado_auditoria') return false;
  if (estado === 'sin diferencias' || estado === 'sin_diferencias') return false;

  // Solo la diferencia exportada a Plex. `ajustado = 1` también se usa al quitar
  // repetidos (estado = descartado) y esas líneas no deben ir a auditoría.
  if (estado !== 'ajustado_sucursal') return false;

  return Number(detalle.con_diferencias ?? 0) === 1;
}

async function cargarPsicotropicosIds(codplexIds: string[]): Promise<Set<string>> {
  const psicotropicosIds = new Set<string>();
  const unicos = Array.from(new Set(codplexIds.map((id) => idProductoCanonico(id)).filter(Boolean)));
  const { fichas } = await getFichasMedicamento(unicos);
  for (const [codplex, f] of fichas) {
    if (!esProductoControlado(f.idpsicofarmaco)) continue;
    for (const k of clavesProductoId(codplex)) psicotropicosIds.add(k);
  }
  return psicotropicosIds;
}

/** Ordenadas por fecha_registro: la deduplicación depende de ese orden. */
async function cargarDetallesCerradosParaAuditoria(idsCerrados: string[]): Promise<DetalleConDiferencia[]> {
  return query<DetalleConDiferencia>(
    `select ${DETALLE_SELECT_AUDITORIA}
       from controles_inventario_detalle
      where control_id = any($1::uuid[])
      order by fecha_registro, id`,
    [idsCerrados]
  );
}

/**
 * Controles cerrados de sucursal (no auditoría ni integral) con diferencias ya ajustadas.
 * El inventario por laboratorio tampoco: lo hace auditoría, sus diferencias no se reauditan.
 */
function esControlOrigenParaAuditar(control: {
  tipo?: string | null;
  origen?: string | null;
}): boolean {
  const tipo = inferirTipoControlInventario(control);
  const excluidos: TipoControlInventario[] = [
    'auditoria',
    'auditoria_integral',
    'ocasional_auditoria',
    'laboratorio',
  ];
  return !excluidos.includes(tipo);
}

type DetalleConDiferencia = {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string | null;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  stock_sistema: number | null;
  stock_sist_cajas: number | null;
  stock_sist_unidades: number | null;
  stock_real_cajas?: number | null;
  stock_real_unidades?: number | null;
  diferencia?: number | null;
  estado?: string | null;
  auditado?: number | null;
  ajustado?: number | null;
  con_diferencias?: number | null;
  fecha_registro?: string | null;
};

/** POST /api/inventario/auditoria - crear auditoría de inventario (solo admin) */
export async function POST(request: Request) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  const guard = await requirePermission('inventario.auditoria');
  if (!guard.ok) return guard.response;

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const tipoObjetivo = 'auditoria';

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

  let body: {
    descripcion?: string;
    categoria_macro?: string;
    confirm_override?: boolean;
  } = {};
  try {
    body = (await request.json()) as {
      descripcion?: string;
      categoria_macro?: string;
      confirm_override?: boolean;
    };
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido' }, { status: 400 });
  }

  const categoriaMacroRaw =
    typeof body.categoria_macro === 'string' ? body.categoria_macro.trim().toUpperCase() : '';
  if (!esCategoriaMacro(categoriaMacroRaw)) {
    return NextResponse.json(
      { error: 'Seleccioná una categoría macro (FARMA, BIENESTAR o PSICOTROPICOS)' },
      { status: 400 }
    );
  }
  const categoriaMacro: CategoriaMacro = categoriaMacroRaw;

  const controlesAbiertosMismaCategoria = controlesAbiertos.filter((control) => {
    if (inferirTipoControlInventario(control) !== tipoObjetivo) return false;
    return normalizarCategoriaMacro(control.categoria_macro) === categoriaMacro;
  });

  const warning =
    controlesAbiertosMismaCategoria.length > 0
      ? `Ya hay una ${nombreTipoControlInventario(tipoObjetivo)} abierta para ${categoriaMacro}. Se abrirá una nueva y se omitirán los productos ya asignados en las auditorías abiertas de esa categoría.`
      : null;

  if (warning && body.confirm_override !== true) {
    return NextResponse.json(
      {
        error: warning,
        warning,
        requires_confirmation: true,
      },
      { status: 409 }
    );
  }

  // Productos ya cargados en auditorías abiertas de la misma macro → no repetir.
  const idsExcluidos = new Set<string>();
  if (controlesAbiertosMismaCategoria.length > 0) {
    const idsAbiertos = controlesAbiertosMismaCategoria.map((c) => c.id);
    try {
      const detallesAbiertos = await query<{ producto_id_sistema: string | null }>(
        'select producto_id_sistema from controles_inventario_detalle where control_id = any($1::uuid[])',
        [idsAbiertos]
      );
      for (const row of detallesAbiertos) {
        for (const k of clavesProductoId(row.producto_id_sistema)) {
          idsExcluidos.add(k);
        }
      }
    } catch (detallesAbiertosError) {
      console.error('Error obteniendo productos de auditorías abiertas:', detallesAbiertosError);
    }
  }

  const descripcion =
    body.descripcion && body.descripcion.trim().length > 0
      ? body.descripcion.trim()
      : `Auditoría de inventario — ${categoriaMacro}`;

  // Crear el control de auditoría
  let control: Record<string, unknown> | undefined;
  try {
    [control] = await insertRows(
      'controles_inventario',
      [
        {
          sucursal_id: parseInt(sucursalId, 10),
          usuario_id: operador.idoperador,
          origen: 'Auditoria',
          tipo: 'auditoria',
          categoria_macro: categoriaMacro,
          descripcion,
        },
      ],
      { returning: '*' }
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Error al crear auditoría' },
      { status: 500 }
    );
  }
  if (!control) {
    return NextResponse.json({ error: 'Error al crear auditoría' }, { status: 500 });
  }

  const controlId = control.id as string;
  // No dejar una auditoría vacía creada.
  const borrarControl = () =>
    execute('delete from controles_inventario where id = $1::uuid', [controlId]).catch((e) =>
      console.error('[auditoria] no se pudo borrar la auditoría vacía:', e)
    );

  // Traer productos con diferencias en controles cerrados de esta sucursal
  const controlesCerrados = await query<{ id: string; tipo: string | null }>(
    `select id, tipo from controles_inventario where sucursal_id = $1 and estado = 'cerrado'`,
    [parseInt(sucursalId, 10)]
  ).catch(() => null);

  let totalInsertados = 0;

  if (controlesCerrados && controlesCerrados.length > 0) {
    const idsCerrados = controlesCerrados
      .filter((c) => esControlOrigenParaAuditar(c))
      .map((c) => c.id);

    if (idsCerrados.length > 0) {
      let detallesConDif: DetalleConDiferencia[];
      try {
        detallesConDif = await cargarDetallesCerradosParaAuditoria(idsCerrados);
      } catch (difError) {
        const msg = difError instanceof Error ? difError.message : 'Error al buscar diferencias';
        await borrarControl();
        return NextResponse.json(
          { error: `Error al buscar diferencias para auditoría: ${msg}` },
          { status: 500 }
        );
      }

      if (detallesConDif.length > 0) {
        // «El último conteo manda»: por producto se mira su conteo más reciente en los controles
        // de sucursal. Solo se audita si ese último conteo es una diferencia ya ajustada y sin
        // auditar. Si después se volvió a contar y dio bien, el stock ya quedó confirmado; si dio
        // otra diferencia, la vieja quedó superada (y la nueva entra cuando se ajuste).
        // Las líneas descartadas al quitar repetidos no cuentan como conteo.
        const ultimoConteoPorProducto = new Map<string, DetalleConDiferencia>();
        // Diferencias ajustadas por producto en la ventana: los que reinciden van primero.
        const repeticionesPorProducto = new Map<string, number>();
        const corteVencimientoMs = Date.now() - DIAS_VENCIMIENTO_AUDITORIA * 86_400_000;
        for (const d of detallesConDif) {
          const productoId = idProductoCanonico(d.producto_id_sistema);
          if (!productoId) continue;
          if (normalizarEstadoDetalle(d.estado) === 'descartado') continue;
          const contado =
            d.stock_real_cajas != null ||
            d.stock_real_unidades != null ||
            normalizarEstadoDetalle(d.estado) === 'ajustado_sucursal';
          if (!contado) continue;
          const actual = ultimoConteoPorProducto.get(productoId);
          if (!actual || fechaDetalleMs(d) > fechaDetalleMs(actual)) {
            ultimoConteoPorProducto.set(productoId, d);
          }
          if (
            normalizarEstadoDetalle(d.estado) === 'ajustado_sucursal' &&
            Number(d.con_diferencias ?? 0) === 1 &&
            fechaDetalleMs(d) >= corteVencimientoMs
          ) {
            repeticionesPorProducto.set(productoId, (repeticionesPorProducto.get(productoId) ?? 0) + 1);
          }
        }

        const porProducto = new Map<string, DetalleConDiferencia>();
        for (const [productoId, ultimo] of ultimoConteoPorProducto) {
          if (!detalleElegibleParaAuditoria(ultimo)) continue;
          // Vencida: más de 90 días ajustada y sin auditar. El próximo conteo trimestral la revisa.
          if (fechaDetalleMs(ultimo) < corteVencimientoMs) continue;
          porProducto.set(productoId, ultimo);
        }

        const productosUnicos = Array.from(porProducto.values());
        const codplexIds = productosUnicos
          .map((d) => d.producto_id_sistema)
          .filter((id): id is string => !!id);

        let padronPorProducto: Awaited<ReturnType<typeof getPadronPorProductos>> = new Map();
        try {
          padronPorProducto = await getPadronPorProductos(codplexIds);
        } catch (padronError) {
          console.warn(
            '[auditoria] No se pudo consultar padron_final; se usa fallback psicotrópico/FARMA:',
            padronError
          );
        }

        let psicotropicosIds = new Set<string>();
        const subrubroPorCodplex = new Map<string, number | null>();
        if (codplexIds.length > 0) {
          try {
            psicotropicosIds = await cargarPsicotropicosIds(codplexIds);
          } catch (medsError) {
            const msg = medsError instanceof Error ? medsError.message : 'Error en medicamentos';
            return NextResponse.json(
              { error: `Error al clasificar psicotrópicos: ${msg}` },
              { status: 500 }
            );
          }

          const unicosMeds = Array.from(
            new Set(codplexIds.map((id) => idProductoCanonico(id)).filter(Boolean))
          );
          const { fichas: fichasSub } = await getFichasMedicamento(unicosMeds);
          for (const [codplex, f] of fichasSub) {
            for (const k of clavesProductoId(codplex)) {
              subrubroPorCodplex.set(k, f.idsubrubro);
            }
          }
        }

        const categoriaPorSubrubro = new Map<number, string>();
        const subrubrosIds = Array.from(
          new Set(
            Array.from(subrubroPorCodplex.values()).filter(
              (v): v is number => typeof v === 'number' && Number.isFinite(v)
            )
          )
        );
        if (subrubrosIds.length > 0) {
          const idCategoriaPorSubrubro = await getCategoriaPorSubrubroOnze();
          const subrubros = subrubrosIds.map((idsubrubro) => ({
            idsubrubro,
            idcategoria: idCategoriaPorSubrubro.get(idsubrubro) ?? null,
          }));

          const idsCategoria = Array.from(
            new Set(
              subrubros
                .map((s) => s.idcategoria)
                .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
            )
          );

          const nombreCategoriaPorId =
            idsCategoria.length > 0 ? await getNombresCategoriasOnze() : new Map<number, string>();

          for (const s of subrubros) {
            if (typeof s.idcategoria === 'number') {
              categoriaPorSubrubro.set(s.idsubrubro, nombreCategoriaPorId.get(s.idcategoria) ?? '');
            }
          }
        }

        const getTexto = (v: string | null | undefined) =>
          String(v ?? '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toUpperCase();

        const enriquecidos = productosUnicos.map((d) => {
          const productoId = idProductoCanonico(d.producto_id_sistema);
          const macro = macroProductoAuditoria(productoId, padronPorProducto, psicotropicosIds);
          const padron = padronParaProducto(padronPorProducto, productoId);
          const idSubrubro =
            clavesProductoId(productoId)
              .map((k) => subrubroPorCodplex.get(k))
              .find((v) => v != null) ?? null;
          // Bienestar se recorre por categoría de stock (MAQUILLAJE, FRAGANCIAS…), como la base.
          const categoriaBienestar =
            String(padron?.categoriastock ?? '').trim() ||
            String(padron?.categoria ?? '').trim() ||
            (idSubrubro != null ? categoriaPorSubrubro.get(idSubrubro) ?? '' : '');
          return {
            detalle: d,
            macro,
            categoriaBienestar: getTexto(categoriaBienestar),
            laboratorio: getTexto(d.laboratorio),
            // Nombre + presentación para orden alfabético
            nombrePresentacion: getTexto(
              `${d.descripcion ?? ''} ${d.presentacion ?? ''}`.replace(/\s+/g, ' ')
            ),
          };
        });

        const compararNombrePresentacion = (
          a: { nombrePresentacion: string },
          b: { nombrePresentacion: string }
        ) => a.nombrePresentacion.localeCompare(b.nombrePresentacion, 'es');

        const compararLabLuegoNombre = (
          a: { laboratorio: string; nombrePresentacion: string },
          b: { laboratorio: string; nombrePresentacion: string }
        ) => {
          const labCmp = a.laboratorio.localeCompare(b.laboratorio, 'es');
          if (labCmp !== 0) return labCmp;
          return compararNombrePresentacion(a, b);
        };

        const candidatos = enriquecidos
          .filter((x) => x.macro === categoriaMacro)
          .filter((x) => {
            if (idsExcluidos.size === 0) return true;
            const claves = clavesProductoId(x.detalle.producto_id_sistema);
            return !claves.some((k) => idsExcluidos.has(k));
          });

        // Valor de cada diferencia (cajas equivalentes × costo del ERP), para el mínimo y la
        // prioridad. Una sola persona no llega a auditar todo: lo que queda afuera tiene que ser
        // siempre lo menos importante.
        const idsCandidatos = Array.from(
          new Set(candidatos.map((x) => idProductoCanonico(x.detalle.producto_id_sistema)).filter(Boolean))
        );
        const [{ costos }, unidadesPorCaja] = await Promise.all([
          getCostosMedicamentosOnze(idsCandidatos),
          getUnidadesPorCajaOnze(idsCandidatos),
        ]);
        const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
        const conValor = candidatos.map((x) => {
          const d = x.detalle;
          const pid = idProductoCanonico(d.producto_id_sistema);
          const diferencia = cajasEquivalentes(
            num(d.stock_real_cajas) - num(d.stock_sist_cajas),
            num(d.stock_real_unidades) - num(d.stock_sist_unidades),
            unidadesPorCaja.get(pid)
          );
          return {
            ...x,
            valor: Math.abs(diferencia) * (costos.get(pid) ?? 0),
            repeticiones: repeticionesPorProducto.get(pid) ?? 1,
            ms: fechaDetalleMs(d),
          };
        });

        // Los psicotrópicos se auditan siempre; el resto, desde $5.000 de diferencia.
        const auditables = conValor.filter(
          (x) => x.macro === 'PSICOTROPICOS' || x.valor >= VALOR_MINIMO_AUDITORIA
        );
        // Prioridad: valor de la diferencia, con más peso a los que reinciden; a igual
        // prioridad, la más reciente.
        const prioridad = (x: (typeof auditables)[number]) =>
          x.valor * (1 + 0.5 * Math.max(0, x.repeticiones - 1));
        auditables.sort((a, b) => prioridad(b) - prioridad(a) || b.ms - a.ms);

        const limite =
          categoriaMacro === 'PSICOTROPICOS' ? LIMITE_AUDITORIA_PSICO : LIMITE_AUDITORIA_OTRAS;
        // Lo elegido se ordena para el recorrido en góndola:
        // FARMA / PSICO: laboratorio → nombre+presentación
        // BIENESTAR: categoría de stock → laboratorio → nombre+presentación
        const enriquecidosCategoria = auditables.slice(0, limite).sort((a, b) => {
          if (categoriaMacro === 'BIENESTAR') {
            const catCmp = a.categoriaBienestar.localeCompare(b.categoriaBienestar, 'es');
            if (catCmp !== 0) return catCmp;
            return compararLabLuegoNombre(a, b);
          }
          return compararLabLuegoNombre(a, b);
        });
        // Mantener el orden de armado al insertar (no reordenar por fecha).
        const seleccionados = enriquecidosCategoria.map((x) => x.detalle);

        // Para auditoría no precargamos stock en el listado.
        // El stock se obtiene en tiempo real cuando se abre la card del producto.
        // fecha_registro escalonada: al recargar (order by fecha_registro) se conserva lab/nombre.
        const baseMs = Date.now();
        const filasInsert = seleccionados.map((d, i) => ({
          control_id: controlId,
          producto_id_sistema: d.producto_id_sistema,
          codigo_barras: d.codigo_barras,
          descripcion: d.descripcion,
          presentacion: d.presentacion ?? null,
          laboratorio: d.laboratorio ?? null,
          stock_sistema: 0,
          stock_sist_cajas: null,
          stock_sist_unidades: null,
          stock_real_cajas: null,
          stock_real_unidades: null,
          stock_real: 0,
          fecha_registro: new Date(baseMs + i).toISOString(),
        }));

        if (filasInsert.length > 0) {
          try {
            await insertRows('controles_inventario_detalle', filasInsert);
          } catch (insertError) {
            await borrarControl();
            const msg = insertError instanceof Error ? insertError.message : String(insertError);
            return NextResponse.json(
              { error: `Error al cargar productos de auditoría: ${msg}` },
              { status: 500 }
            );
          }
          const detalleIdsAuditados = seleccionados
            .map((d) => d.id)
            .filter((detalleId): detalleId is string => Boolean(detalleId));
          if (detalleIdsAuditados.length > 0) {
            try {
              await execute(
                'update controles_inventario_detalle set auditado = 1 where id = any($1::uuid[])',
                [detalleIdsAuditados]
              );
            } catch (marcarAuditadoError) {
              await borrarControl();
              const msg =
                marcarAuditadoError instanceof Error ? marcarAuditadoError.message : String(marcarAuditadoError);
              return NextResponse.json(
                { error: `Error al marcar ítems auditados: ${msg}` },
                { status: 500 }
              );
            }
          }
          totalInsertados = filasInsert.length;
        }
      }
    }
  }

  if (totalInsertados === 0) {
    await borrarControl();
    return NextResponse.json(
      {
        error:
          idsExcluidos.size > 0
            ? `No hay más productos pendientes para auditar en ${categoriaMacro} (los disponibles ya están en auditorías abiertas o ya fueron auditados).`
            : `No hay productos con diferencias ya ajustadas en sucursal para auditar en ${categoriaMacro} (se excluyen las que tienen más de ${DIAS_VENCIMIENTO_AUDITORIA} días, las de menos de $${VALOR_MINIMO_AUDITORIA.toLocaleString('es-AR')} salvo psicotrópicos y las que se volvieron a contar después)`,
      },
      { status: 400 }
    );
  }

  return NextResponse.json({ data: control, warning }, { status: 201 });
}

