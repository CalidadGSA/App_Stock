import { embed, execute, insertRows, query, queryOne } from '@/lib/db/app-db';
import { getOperadorSession } from '@/lib/auth/session';
import { canSeeAllInventarioTipos, getOperadorRbacContext } from '@/lib/auth/rbac';
import {
  nombreTipoControlInventario,
  tiposControlFiltrables,
  TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL,
  type TipoControlInventario,
} from '@/lib/inventario/tipo-control';
import {
  CATEGORIA_MACRO_SIN_PADRON,
  esCategoriaMacro,
  esCategoriaMacroInventarioDiario,
  esCategoriaMacroSinPadron,
  sqlFiltroMacro,
  type CategoriaMacroInventarioDiario,
} from '@/lib/inventario/categoria-macro';
import { obtenerProgresoTrimestreSucursal, trimestrePadronCompleto } from '@/lib/inventario/trimestre-base';
import { leerVueltasPsicosSucursal } from '@/lib/inventario/vueltas-psicos-sucursal';
import {
  filtrarIdsSinConflictoMacroPadron,
  getFichasInventarioDiario,
  padronProductosDisponible,
} from '@/lib/padron-productos-lookup';
import { baseRequiereFiltroMacroPadron } from '@/lib/inventario/macro-base-legacy';
import { quantioProductosDisponible } from '@/lib/quantio-productos-lookup';
import { esSucursalDrogueria } from '@/lib/sucursales/drogueria';
import {
  obtenerTrimestreVigenteDrogueria,
  seleccionarIdsInventarioDiarioDrogueria,
} from '@/lib/inventario/base-productos-drogueria';
import { debeOcultarInventariosDeAdmin, idsOperadoresAdminLike } from '@/lib/auth/operadores-admin-like';
import { listarOperadoresDeControlesInventario } from '@/lib/controles-operadores-opciones';
import { NextRequest, NextResponse } from 'next/server';
import { parsePaginationParams } from '@/lib/api/pagination';
import { esMotivoInventarioOcasional } from '@/lib/inventario/motivos-ocasional';
import { fechaHoyArgentinaYmd, parseYmdCalendario, rangoFechasArgentinaIso } from '@/lib/utils';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

/**
 * Aviso para el operador cuando no hay productos para armar el inventario diario.
 * Si no quedan pendientes en ningún lado, la sucursal llegó al 100 % de la categoría en el trimestre.
 */
function avisoSinPendientes(
  categoriaMacro: CategoriaMacroInventarioDiario,
  enOtroAbierto: boolean
): { motivoVacio: string; completado: boolean } {
  const nombre = categoriaMacro === 'PSICOTROPICOS' ? 'psicotrópicos' : `productos de ${categoriaMacro}`;
  if (enOtroAbierto) {
    return {
      motivoVacio: `Los ${nombre} que faltan inventariar ya están en otro inventario diario abierto. Terminá ese inventario para seguir.`,
      completado: false,
    };
  }
  return {
    motivoVacio: `¡Felicitaciones! Esta sucursal ya inventarió el 100 % de los ${nombre} de este trimestre.`,
    completado: true,
  };
}

async function seleccionarIdsInventarioDiario(
  sucursalNum: number,
  categoriaMacro: CategoriaMacroInventarioDiario,
  trimestreActual: string,
  idsExcluidos: Set<number>,
  opts?: { drogueria?: boolean }
): Promise<{
  ids: number[];
  objetivo: number;
  /** Mensaje para el operador (sin términos técnicos). */
  motivoVacio: string | null;
  /** true si no hay productos porque la sucursal ya inventarió el 100 % de la categoría. */
  completado?: boolean;
  /** Detalle técnico del motivo, solo para el log del servidor. */
  detalle?: string;
}> {
  /** Cupo por defecto si no hay fila en cantidad_inventario. */
  function cupoFallbackSinCantidadInventario(): number {
    if (categoriaMacro === 'PSICOTROPICOS') return 20;
    // FARMA, BIENESTAR y Sin padrón
    return 50;
  }

  /**
   * Cupo del día desde cantidad_inventario.cantidadDiaria
   * (una fila por sucursal + categoriaMacro + trimestre).
   */
  async function obtenerObjetivoDiario(): Promise<{
    objetivo: number;
    foundRow: boolean;
    usedFallback: boolean;
    lastError: string | null;
  }> {
    let lastError: string | null = null;
    try {
      const row = await queryOne<{ cantidad_diaria: number | null }>(
        `select "cantidadDiaria" as cantidad_diaria
           from cantidad_inventario
          where "idSucursal" = $1 and "categoriaMacro" ilike $2 and trimestre = $3
          limit 1`,
        [sucursalNum, categoriaMacro, trimestreActual]
      );
      if (row) {
        const valor = Number(row.cantidad_diaria);
        if (Number.isFinite(valor) && valor > 0) {
          return {
            objetivo: Math.floor(valor),
            foundRow: true,
            usedFallback: false,
            lastError: null,
          };
        }
        return {
          objetivo: 0,
          foundRow: true,
          usedFallback: false,
          lastError: null,
        };
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }

    const fallback = cupoFallbackSinCantidadInventario();
    console.warn('cantidad_inventario ausente: usando cupo fallback', {
      sucursalNum,
      categoriaMacro,
      trimestreActual,
      fallback,
      lastError,
    });
    return {
      objetivo: fallback,
      foundRow: false,
      usedFallback: true,
      lastError,
    };
  }

  const { objetivo, foundRow, usedFallback } = await obtenerObjetivoDiario();
  if (objetivo <= 0) {
    return {
      ids: [],
      objetivo: 0,
      motivoVacio: `Esta sucursal no tiene asignada una cantidad diaria de productos de ${categoriaMacro} para inventariar. Si creés que es un error, avisá a administración.`,
      detalle: foundRow
        ? `El cupo diario (cantidad_inventario) para sucursal ${sucursalNum}, ${categoriaMacro}, trimestre «${trimestreActual}» es 0.`
        : `No hay fila en cantidad_inventario para sucursal ${sucursalNum}, categoría ${categoriaMacro} y trimestre «${trimestreActual}».`,
    };
  }

  if (usedFallback) {
    console.info(
      `Inventario diario sucursal ${sucursalNum} / ${categoriaMacro}: cupo fallback ${objetivo} (sin cantidad_inventario para «${trimestreActual}»).`
    );
  }

  if (opts?.drogueria) {
    const stats = { enOtroAbierto: false };
    const ids = await seleccionarIdsInventarioDiarioDrogueria(
      categoriaMacro,
      trimestreActual,
      objetivo,
      idsExcluidos,
      stats
    );
    if (ids.length > 0) return { ids, objetivo, motivoVacio: null };
    return {
      ids,
      objetivo,
      ...avisoSinPendientes(categoriaMacro, stats.enOtroAbierto),
      detalle: `Hay cupo (${objetivo}) pero no hay productos pendientes en base_productos_drogueria para ${categoriaMacro} / «${trimestreActual}» (en otro abierto: ${stats.enOtroAbierto}).`,
    };
  }

  const seleccionados: number[] = [];
  const vistos = new Set<number>();
  /** Algún pendiente quedó afuera por estar en otro inventario abierto (entonces no es 100 %). */
  let enOtroAbierto = false;
  const disponible = (n: number): boolean => {
    if (Number.isNaN(n) || vistos.has(n)) return false;
    if (idsExcluidos.has(n)) {
      enOtroAbierto = true;
      return false;
    }
    return true;
  };

  // Las bases hasta Q32026 se clasificaban por `cat_macro`, que mezcla categorías: para esas
  // hay que revalidar contra el padrón. Desde Q42026 la base ya viene clasificada por proveedor.
  const revalidarMacro = baseRequiereFiltroMacroPadron(trimestreActual);

  if (categoriaMacro === 'PSICOTROPICOS') {
    const vueltasMax = await leerVueltasPsicosSucursal(sucursalNum);

    const rows = await query<{ idproducto: number; vecesinventariado: number }>(
      `select idproducto, vecesinventariado
         from base_productos
        where idsucursal = $1 and categoriamacro ilike $2 and trimestre = $3 and vecesinventariado < $4
        order by vecesinventariado, orden, idproducto`,
      [sucursalNum, categoriaMacro, trimestreActual, vueltasMax]
    );
    const niveles = Array.from(new Set(rows.map((row) => row.vecesinventariado)));

    for (const nivel of niveles) {
      const candidatos = rows
        .filter((row) => row.vecesinventariado === nivel)
        .map((row) => Number(row.idproducto))
        .filter(disponible);

      for (const id of candidatos) vistos.add(id);

      const validos = revalidarMacro
        ? await filtrarIdsSinConflictoMacroPadron(candidatos, 'PSICOTROPICOS')
        : candidatos;

      for (const id of validos) {
        seleccionados.push(id);
        if (seleccionados.length === objetivo) break;
      }

      if (seleccionados.length === objetivo) {
        break;
      }
    }

    if (seleccionados.length === 0) {
      return {
        ids: [],
        objetivo,
        ...avisoSinPendientes(categoriaMacro, enOtroAbierto),
        detalle: `No hay productos PSICOTROPICOS pendientes en base_productos (sucursal ${sucursalNum}, trimestre «${trimestreActual}», vueltas < ${vueltasMax}, en otro abierto: ${enOtroAbierto}).`,
      };
    }

    return { ids: seleccionados, objetivo, motivoVacio: null };
  }

  if (
    categoriaMacro === 'FARMA' ||
    categoriaMacro === 'BIENESTAR' ||
    esCategoriaMacroSinPadron(categoriaMacro)
  ) {
    let offset = 0;
    const fetchSize = 200;
    const filtroMacro = sqlFiltroMacro(categoriaMacro, '$3');

    while (seleccionados.length < objetivo) {
      const baseRows = await query<{ idproducto: number }>(
        `select idproducto
           from base_productos
          where idsucursal = $1 and trimestre = $2 and vecesinventariado = 0 and ${filtroMacro.sql}
          order by orden, idproducto
          limit $4 offset $5`,
        [sucursalNum, trimestreActual, filtroMacro.valor, fetchSize, offset]
      );

      if (baseRows.length === 0) {
        break;
      }

      const candidatos = baseRows
        .map((r) => Number(r.idproducto))
        .filter(disponible);

      for (const id of candidatos) vistos.add(id);

      const validos =
        revalidarMacro && esCategoriaMacro(categoriaMacro)
          ? await filtrarIdsSinConflictoMacroPadron(candidatos, categoriaMacro)
          : candidatos;

      for (const id of validos) {
        seleccionados.push(id);
        if (seleccionados.length === objetivo) break;
      }

      offset += baseRows.length;
    }

    if (seleccionados.length === 0) {
      return {
        ids: [],
        objetivo,
        ...avisoSinPendientes(categoriaMacro, enOtroAbierto),
        detalle: `No hay productos ${categoriaMacro} con vecesinventariado = 0 en base_productos (sucursal ${sucursalNum}, trimestre «${trimestreActual}», en otro abierto: ${enOtroAbierto}).`,
      };
    }

    return { ids: seleccionados, objetivo, motivoVacio: null };
  }

  return {
    ids: [],
    objetivo: 0,
    motivoVacio: `La categoría ${categoriaMacro} no se puede usar para el inventario diario.`,
    detalle: `Categoría macro no soportada para inventario diario: ${categoriaMacro}`,
  };
}

/** GET /api/inventario - listar controles de inventario de la sucursal (con paginación y filtros) */
export async function GET(request: NextRequest) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const { searchParams } = new URL(request.url);
  // Valida page/pageSize (NaN o tamaños enormes rompían `.range()` o traían toda la tabla).
  const { page, pageSize } = parsePaginationParams(searchParams);
  // Fechas inválidas se ignoran (antes rompían la consulta con 500).
  const desde = parseYmdCalendario(searchParams.get('desde')) ? searchParams.get('desde') : null;
  const hasta = parseYmdCalendario(searchParams.get('hasta')) ? searchParams.get('hasta') : null;
  const estado = searchParams.get('estado');
  const operadorRaw = String(searchParams.get('operador') ?? '').trim();
  const operadorId = operadorRaw ? parseInt(operadorRaw, 10) : NaN;
  const esAdmin = canSeeAllInventarioTipos(rbac);
  const ocultarAdminLike = debeOcultarInventariosDeAdmin(rbac);
  const idsAdminLike = ocultarAdminLike ? await idsOperadoresAdminLike() : [];

  // --- Filtros nuevos -------------------------------------------------------------------
  // Fecha de inicio (por defecto) o de cierre: el CSV de ajuste arma su rango por cierre.
  const campoFecha = searchParams.get('fecha_por') === 'cierre' ? 'fecha_fin' : 'fecha_inicio';
  const macroRaw = String(searchParams.get('macro') ?? '').trim();
  const macro = esCategoriaMacroInventarioDiario(macroRaw) ? macroRaw : null;
  const origenRaw = String(searchParams.get('origen') ?? '').trim();
  // El operador de sucursal solo ve controles de sucursal: el filtro de origen es de admin.
  const origen = esAdmin && (origenRaw === 'Sucursal' || origenRaw === 'Auditoria') ? origenRaw : null;
  const motivoRaw = searchParams.get('motivo');
  const motivo = esMotivoInventarioOcasional(motivoRaw) ? motivoRaw : null;
  const diferenciasRaw = searchParams.get('diferencias');
  const diferencias =
    diferenciasRaw === 'con' || diferenciasRaw === 'sin_ajustar' ? diferenciasRaw : null;
  // Los comodines que escriba el usuario no se interpretan en el ilike.
  const limpiarBusqueda = (v: string | null) =>
    String(v ?? '').replace(/[,()*%"\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  const descripcionQ = limpiarBusqueda(searchParams.get('q'));
  const productoQ = limpiarBusqueda(searchParams.get('producto'));

  const params: unknown[] = [parseInt(sucursalId, 10)];
  const where = ['c.sucursal_id = $1'];
  const agregar = (sql: (p: string) => string, valor: unknown) => {
    params.push(valor);
    where.push(sql(`$${params.length}`));
  };

  if (!esAdmin) {
    agregar((p) => `c.tipo = any(${p}::text[])`, TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL);
  }
  if (idsAdminLike.length > 0) {
    agregar((p) => `c.usuario_id <> all(${p}::int[])`, idsAdminLike);
  }

  // Límites en días calendario Argentina (las fechas son timestamptz).
  if (desde) {
    agregar((p) => `c.${campoFecha} >= ${p}::timestamptz`, rangoFechasArgentinaIso(desde, desde).desdeIso);
  }
  if (hasta) {
    agregar((p) => `c.${campoFecha} <= ${p}::timestamptz`, rangoFechasArgentinaIso(hasta, hasta).hastaIso);
  }
  if (estado === 'en_progreso' || estado === 'cerrado') {
    agregar((p) => `c.estado = ${p}`, estado);
  }
  if (Number.isFinite(operadorId) && operadorId > 0) {
    agregar((p) => `c.usuario_id = ${p}`, operadorId);
  }
  // Tipo de control: solo los que ese rol puede ver (un valor ajeno se ignora).
  const tiposPermitidos = tiposControlFiltrables(esAdmin);
  const tipoParam = String(searchParams.get('tipo') ?? '').trim() as TipoControlInventario;
  if (tiposPermitidos.includes(tipoParam)) {
    agregar((p) => `c.tipo = ${p}`, tipoParam);
  }
  if (macro) {
    const filtroMacro = sqlFiltroMacro(macro, `$${params.length + 1}`, 'c.categoria_macro');
    params.push(filtroMacro.valor);
    where.push(filtroMacro.sql);
  }
  if (motivo) {
    // Solo ocasionales creados desde la migración 050 tienen motivo.
    agregar((p) => `c.motivo = ${p}`, motivo);
  }
  if (origen) {
    agregar((p) => `c.origen = ${p}`, origen);
  }
  if (descripcionQ) {
    agregar((p) => `c.descripcion ilike ${p}`, `%${descripcionQ}%`);
  }
  if (diferencias) {
    // Mismo criterio que el CSV de ajuste para «sin ajustar»: control cerrado, línea con diferencia sin ajustar.
    where.push(
      `exists (select 1 from controles_inventario_detalle dif
                where dif.control_id = c.id and dif.con_diferencias = 1${
                  diferencias === 'sin_ajustar' ? ' and dif.ajustado = 0' : ''
                })`
    );
    if (diferencias === 'sin_ajustar') where.push(`c.estado = 'cerrado'`);
  }
  if (productoQ) {
    // Código de barras / ID exacto si es numérico; si no, parte del nombre.
    agregar(
      (p) =>
        `exists (select 1 from controles_inventario_detalle prod
                  where prod.control_id = c.id and ${
                    /^\d+$/.test(productoQ)
                      ? `(prod.codigo_barras = ${p} or prod.producto_id_sistema = ${p})`
                      : `prod.descripcion ilike ${p}`
                  })`,
      /^\d+$/.test(productoQ) ? productoQ : `%${productoQ}%`
    );
  }

  const from = (page - 1) * pageSize;
  const whereSql = where.join(' and ');

  let filas: Array<Record<string, unknown>>;
  let total: number;
  let operadores: Awaited<ReturnType<typeof listarOperadoresDeControlesInventario>>;
  try {
    const [rows, conteo, ops] = await Promise.all([
      query(
        `select c.*,
                ${embed('sucursales', ['nombrefantasia'], 'sucursal', 'c.sucursal_id')},
                ${embed('operadores', ['nombrecompleto'], 'idoperador', 'c.usuario_id')}
           from controles_inventario c
          where ${whereSql}
          order by c.created_at desc, c.id
          limit ${pageSize} offset ${from}`,
        params
      ),
      queryOne<{ n: number }>(`select count(*)::int as n from controles_inventario c where ${whereSql}`, params),
      listarOperadoresDeControlesInventario({
        sucursalId,
        esAdmin,
        excluirUsuarioIds: idsAdminLike,
      }),
    ]);
    filas = rows;
    total = Number(conteo?.n ?? rows.length);
    operadores = ops;
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
  return NextResponse.json({
    data: filas,
    total,
    page,
    pageSize,
    operadores,
    tipos: tiposPermitidos,
    puede_filtrar_origen: esAdmin,
  });
}

/** POST /api/inventario - crear nuevo control de inventario */
export async function POST(request: NextRequest) {
  const operador = await getOperadorSession();
  if (!operador) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });

  const sucursalId = await getSucursalIdSesion();
  if (!sucursalId) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  type CrearBody = {
    descripcion?: string;
    categoria_macro?: CategoriaMacroInventarioDiario | null;
    confirm_override?: boolean;
  };
  let body: CrearBody;
  try {
    body = (await request.json()) as CrearBody;
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
  }

  const tipoObjetivo = 'diario';
  const categoriaMacroRaw = body.categoria_macro;
  if (categoriaMacroRaw && !esCategoriaMacroInventarioDiario(categoriaMacroRaw)) {
    return NextResponse.json({ error: 'Categoría macro no válida' }, { status: 400 });
  }
  const categoriaMacro = categoriaMacroRaw ?? null;

  let controlesAbiertosMismaCategoria: Array<{ id: string }>;
  try {
    controlesAbiertosMismaCategoria = await query<{ id: string }>(
      `select id
         from controles_inventario
        where sucursal_id = $1 and estado = 'en_progreso' and tipo = 'diario'
          and categoria_macro is not distinct from $2::text`,
      [parseInt(sucursalId, 10), categoriaMacro]
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const warning =
    categoriaMacro && controlesAbiertosMismaCategoria.length > 0
      ? `Ya hay un ${nombreTipoControlInventario(tipoObjetivo)} abierto para la categoría ${categoriaMacro}. Se abrirá uno nuevo y se omitirán los productos ya asignados en los diarios abiertos de esa categoría.`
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

  const sinProductosMsg = 'No hay productos para inventariar';
  const sucursalNum = parseInt(sucursalId, 10);
  const esDrogueriaSucursal = await esSucursalDrogueria(sucursalNum);

  const esDiarioGuiado = !!categoriaMacro && esCategoriaMacroInventarioDiario(categoriaMacro);

  let idsProductosPrecargados: number[] = [];
  let trimestrePrecarga: string | null = null;
  let cupoObjetivoDiario = 0;
  let idsExcluidosAbiertos = new Set<number>();

  // Inventario diario guiado: validar trimestre y que haya productos antes de crear el control
  if (esDiarioGuiado) {
    const hoy = fechaHoyArgentinaYmd();

    if (esCategoriaMacroSinPadron(categoriaMacro)) {
      const progreso = await obtenerProgresoTrimestreSucursal(sucursalNum, hoy);
      if (!trimestrePadronCompleto(progreso)) {
        return NextResponse.json(
          {
            error:
              'Completá el progreso trimestral (FARMA, BIENESTAR y PSICOTROPICOS) antes de inventariar productos Sin padrón.',
          },
          { status: 400 }
        );
      }
    } else if (esDrogueriaSucursal) {
      if (!(await quantioProductosDisponible())) {
        return NextResponse.json(
          { error: 'El catálogo de productos no está disponible en este momento. Avisá a administración.' },
          { status: 503 }
        );
      }
    } else if (!padronProductosDisponible()) {
      return NextResponse.json(
        { error: 'El catálogo de productos no está disponible en este momento. Avisá a administración.' },
        { status: 503 }
      );
    }

    const macroConsulta = esCategoriaMacroSinPadron(categoriaMacro)
      ? CATEGORIA_MACRO_SIN_PADRON
      : categoriaMacro;

    let trimestreActual: string | null = null;

    if (esDrogueriaSucursal) {
      const trDro = await obtenerTrimestreVigenteDrogueria(hoy, macroConsulta);
      trimestreActual = trDro?.trimestre ?? null;
    } else {
      const filtroMacro = sqlFiltroMacro(macroConsulta, '$3');
      let trRow: { trimestre: string | null } | null;
      try {
        trRow = await queryOne<{ trimestre: string | null }>(
          `select trimestre
             from base_productos
            where idsucursal = $1 and fechainicio <= $2::date and fechafin >= $2::date
              and ${filtroMacro.sql}
            limit 1`,
          [sucursalNum, hoy, filtroMacro.valor]
        );
      } catch (trError) {
        console.error('Error obteniendo trimestre base_productos:', trError);
        return NextResponse.json(
          {
            error: 'No se pudo consultar la lista de productos a inventariar. Probá de nuevo en unos minutos.',
          },
          { status: 400 }
        );
      }

      trimestreActual = trRow?.trimestre ? String(trRow.trimestre).trim() : null;
    }

    if (!trimestreActual) {
      console.warn(
        `Inventario diario: no hay trimestre vigente (fechainicio/fechafin que cubran hoy) para sucursal ${sucursalNum} / ${macroConsulta}${esDrogueriaSucursal ? ' (droguería)' : ''}.`
      );
      return NextResponse.json(
        {
          error: `Todavía no está cargada la lista de productos de ${macroConsulta} para inventariar en este período. Avisá a administración.`,
        },
        { status: 400 }
      );
    }
    trimestrePrecarga = trimestreActual;

    let idsExcluidos = new Set<number>();
    if (controlesAbiertosMismaCategoria.length > 0) {
      const idsControlesAbiertos = controlesAbiertosMismaCategoria.map((row) => row.id);

      try {
        const detallesAbiertos = await query<{ producto_id_sistema: string }>(
          'select producto_id_sistema from controles_inventario_detalle where control_id = any($1::uuid[])',
          [idsControlesAbiertos]
        );
        idsExcluidos = new Set(
          detallesAbiertos
            .map((row) => Number(row.producto_id_sistema))
            .filter((n) => !Number.isNaN(n))
        );
      } catch (detallesAbiertosError) {
        console.error(
          'Error obteniendo productos ya asignados en inventarios diarios abiertos:',
          detallesAbiertosError
        );
      }
    }
    idsExcluidosAbiertos = idsExcluidos;

    try {
      const seleccion = await seleccionarIdsInventarioDiario(
        sucursalNum,
        categoriaMacro!,
        trimestreActual,
        idsExcluidos,
        { drogueria: esDrogueriaSucursal }
      );
      idsProductosPrecargados = seleccion.ids;
      cupoObjetivoDiario = seleccion.objetivo;
      if (idsProductosPrecargados.length === 0) {
        if (seleccion.detalle) console.warn('Inventario diario sin productos:', seleccion.detalle);
        return NextResponse.json(
          { error: seleccion.motivoVacio ?? sinProductosMsg, completado: seleccion.completado === true },
          { status: 400 }
        );
      }
      if (idsProductosPrecargados.length < cupoObjetivoDiario) {
        console.warn('Inventario diario: selección bajo cupo', {
          sucursalNum,
          categoriaMacro,
          cupo: cupoObjetivoDiario,
          seleccionados: idsProductosPrecargados.length,
        });
      }
    } catch (selectionError) {
      console.error('Error seleccionando productos para inventario diario:', selectionError);
      return NextResponse.json({ error: sinProductosMsg }, { status: 400 });
    }
  }

  // 1) Crear el control de inventario
  let control: Record<string, unknown> | undefined;
  try {
    [control] = await insertRows(
      'controles_inventario',
      [
        {
          sucursal_id: parseInt(sucursalId, 10),
          usuario_id: operador.idoperador,
          origen: 'Sucursal',
          tipo: 'diario',
          categoria_macro: body.categoria_macro ?? null,
          descripcion: body.descripcion ?? null,
        },
      ],
      { returning: '*' }
    );
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Error al crear control' }, { status: 500 });
  }
  if (!control) {
    return NextResponse.json({ error: 'Error al crear control' }, { status: 500 });
  }

  const controlId = control.id as string;
  const borrarControl = () =>
    execute('delete from controles_inventario where id = $1::uuid', [controlId]).catch((e) =>
      console.error('[inventario] no se pudo borrar el control vacío:', e)
    );

  // 2) Si no se eligió categoría macro guiada, devolvemos solo el control (inventario libre)
  if (!esDiarioGuiado) {
    return NextResponse.json({ data: control, warning }, { status: 201 });
  }

  const idsProductos = idsProductosPrecargados;

  // 3) Precrear líneas de detalle desde padrón / Quantio + ubicación droguería
  if (idsProductos.length > 0) {
    const excluidosParaTopUp = new Set<number>([
      ...idsExcluidosAbiertos,
      ...idsProductos,
    ]);

    let fichasOrdenadas = await getFichasInventarioDiario(idsProductos, {
      sinPadron: esCategoriaMacroSinPadron(categoriaMacro),
      drogueria: esDrogueriaSucursal,
      trimestre: trimestrePrecarga,
    });

    // Si faltan fichas respecto del cupo, reponer con más IDs de la misma macro.
    if (
      cupoObjetivoDiario > 0 &&
      fichasOrdenadas.length < cupoObjetivoDiario &&
      trimestrePrecarga &&
      categoriaMacro
    ) {
      const yaEnFicha = new Set(
        fichasOrdenadas.map((f) => Number(f.producto_id_sistema)).filter((n) => Number.isFinite(n))
      );
      for (const id of idsProductos) excluidosParaTopUp.add(id);

      let guard = 0;
      while (fichasOrdenadas.length < cupoObjetivoDiario && guard < 10) {
        guard += 1;
        const faltan = cupoObjetivoDiario - fichasOrdenadas.length;
        const mas = await seleccionarIdsInventarioDiario(
          sucursalNum,
          categoriaMacro,
          trimestrePrecarga,
          excluidosParaTopUp,
          { drogueria: esDrogueriaSucursal }
        );
        if (mas.ids.length === 0) break;

        for (const id of mas.ids) excluidosParaTopUp.add(id);

        const extras = await getFichasInventarioDiario(mas.ids, {
          sinPadron: esCategoriaMacroSinPadron(categoriaMacro),
          drogueria: esDrogueriaSucursal,
          trimestre: trimestrePrecarga,
        });
        if (extras.length === 0) break;

        for (const f of extras) {
          const id = Number(f.producto_id_sistema);
          if (!Number.isFinite(id) || yaEnFicha.has(id)) continue;
          yaEnFicha.add(id);
          fichasOrdenadas.push(f);
          if (fichasOrdenadas.length === cupoObjetivoDiario) break;
        }

        if (extras.length < faltan && mas.ids.length < faltan) {
          break;
        }
      }

      if (fichasOrdenadas.length < cupoObjetivoDiario) {
        console.warn('Inventario diario: fichas bajo cupo tras top-up', {
          sucursalNum,
          categoriaMacro,
          cupo: cupoObjetivoDiario,
          fichas: fichasOrdenadas.length,
        });
      }
    }

    if (fichasOrdenadas.length === 0) {
      await borrarControl();
      return NextResponse.json({ error: sinProductosMsg }, { status: 400 });
    }

    if (cupoObjetivoDiario > 0 && fichasOrdenadas.length > cupoObjetivoDiario) {
      fichasOrdenadas = fichasOrdenadas.slice(0, cupoObjetivoDiario);
    }

    // fecha_registro escalonada (1 ms por línea) para conservar el orden de armado al recargar: la
    // pantalla ordena por fecha_registro y, si todas las líneas tienen la misma, el desempate por id
    // (uuid aleatorio) las mezcla.
    const baseMs = Date.now();
    const filas = fichasOrdenadas.map((f, i) => ({
      control_id: controlId,
      producto_id_sistema: f.producto_id_sistema,
      codigo_barras: f.codigo_barras,
      descripcion: f.descripcion || `Producto ${f.producto_id_sistema}`,
      presentacion: f.presentacion,
      laboratorio: f.laboratorio,
      sector: f.sector ?? null,
      modulo: f.modulo ?? null,
      fila: f.fila ?? null,
      posicion: f.posicion ?? null,
      stock_sistema: 0,
      stock_sist_cajas: null,
      stock_sist_unidades: null,
      stock_real_cajas: null,
      stock_real_unidades: null,
      stock_real: 0,
      fecha_registro: new Date(baseMs + i).toISOString(),
    }));

    try {
      await insertRows('controles_inventario_detalle', filas);
    } catch (insertDetallesError) {
      console.error('Error insertando detalle inventario diario:', insertDetallesError);
      await borrarControl();
      return NextResponse.json(
        {
          error:
            (insertDetallesError instanceof Error && insertDetallesError.message) ||
            'Error al precargar productos del inventario',
        },
        { status: 500 }
      );
    }

    const warningCupo =
      cupoObjetivoDiario > 0 && fichasOrdenadas.length < cupoObjetivoDiario
        ? `Se precargaron ${fichasOrdenadas.length} de ${cupoObjetivoDiario} productos del cupo diario. Puede no haber más pendientes en base_productos o haber productos ya asignados en otros diarios abiertos.`
        : null;

    const warningFinal = [warning, warningCupo].filter(Boolean).join(' ') || null;
    return NextResponse.json({ data: control, warning: warningFinal }, { status: 201 });
  }

  return NextResponse.json({ data: control, warning }, { status: 201 });
}
