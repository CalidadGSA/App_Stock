import { NextRequest, NextResponse } from 'next/server';
import { execute, query, queryOne } from '@/lib/db/app-db';
import { requirePermission } from '@/lib/auth/rbac';
import { serializarCsvDescuentos } from '@/lib/csv-descuentos';
import { getPadronOpcionesPerfumeria } from '@/lib/padron-final-db';
import { esSucursalVisibleEnLogin, SUCURSALES_EXCLUIDAS_LOGIN } from '@/lib/sucursales/login-sucursales';
import { listarProductosConDescuentoAplicado } from '@/lib/vencimientos-por-vencer-list';
import { getSucursalIdSesion } from '@/lib/sucursales/sucursal-session';

type CategoriaFinalPayload = {
  subrubro?: string;
  categoria: string;
  categoria_final: string;
};

type DescuentoPayload = {
  categoria_final_id: number;
  descuento: number;
  dias_min: number;
  dias_max: number;
};

const SUBRUBRO_TODOS = '-';

async function requireAdmin() {
  const guard = await requirePermission('vencimientos.descuentos');
  if (!guard.ok) return { error: guard.response };
  return { ok: true as const };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;

  const sucursalId = await getSucursalIdSesion();
  const sucursalParam = request.nextUrl.searchParams.get('sucursal');
  const sucursalFromQuery = Number(sucursalParam ?? 0);
  const sucursalFromCookie = Number(sucursalId ?? 0);
  const sucursalNum =
    Number.isFinite(sucursalFromQuery) && sucursalFromQuery > 0 ? sucursalFromQuery : sucursalFromCookie;

  let padron: Array<{ subrubro: string; categoria: string }> = [];
  try {
    padron = await getPadronOpcionesPerfumeria();
  } catch (e) {
    return NextResponse.json(
      { error: `Error consultando base de abastecimiento: ${(e as Error).message}` },
      { status: 500 }
    );
  }

  let categoriasFinales: Array<Record<string, unknown>>;
  type ReglaRow = {
    id: number;
    id_categoriafinal: number;
    descuento: number;
    dias_min: number | null;
    dias_max: number | null;
    categoria_final: string | null;
  };
  let descuentosRows: ReglaRow[];
  try {
    [categoriasFinales, descuentosRows] = await Promise.all([
      query('select id, subrubro_nombre, categoria, categoria_final, created_at from categorias_finales order by id desc'),
      query<ReglaRow>(
        `select r.id, r.id_categoriafinal, r.descuento, r.dias_min, r.dias_max, cf.categoria_final
           from descuentos_vencimientos_reglas r
           join categorias_finales cf on cf.id = r.id_categoriafinal
          order by r.id desc`
      ),
    ]);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }

  const modoAplicarReal = request.nextUrl.searchParams.get('modo') === 'aplicar';
  const csvReal = request.nextUrl.searchParams.get('csv') === '1';

  if (modoAplicarReal) {
    if (!Number.isFinite(sucursalNum) || sucursalNum <= 0) {
      return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
    }
    if (!esSucursalVisibleEnLogin(sucursalNum)) {
      return NextResponse.json({ error: 'Sucursal no disponible' }, { status: 400 });
    }

    const days = Math.min(Math.max(parseInt(request.nextUrl.searchParams.get('days') ?? '365', 10) || 365, 1), 365);
    const daysMinRaw = parseInt(request.nextUrl.searchParams.get('daysMin') ?? '0', 10);
    const daysMin = Number.isNaN(daysMinRaw) ? 0 : Math.max(0, Math.min(daysMinRaw, days));

    const listado = await listarProductosConDescuentoAplicado({
      sucursalId: sucursalNum,
      days,
      daysMin,
    });
    if (!listado.ok) {
      return NextResponse.json({ error: listado.error }, { status: listado.status });
    }

    const [sucursalRow, sucursalesRows] = await Promise.all([
      queryOne<{ nombrefantasia: string | null }>('select nombrefantasia from sucursales where sucursal = $1', [
        sucursalNum,
      ]),
      query<{ sucursal: number; nombrefantasia: string | null }>(
        'select sucursal, nombrefantasia from sucursales where activa and sucursal <> all($1::int[]) order by nombrefantasia',
        [SUCURSALES_EXCLUIDAS_LOGIN]
      ),
    ]);

    const hoy = new Date();
    const mesNombre = hoy.toLocaleString('es-ES', { month: 'long' });
    const anio = hoy.getFullYear();
    const sucursalNombre = String(
      sucursalRow?.nombrefantasia ?? `Sucursal_${sucursalNum}`
    ).trim();
    const sanitize = (name: string) =>
      name.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
    const filename = `${sanitize(sucursalNombre)}_${sanitize(mesNombre)}_${anio}.csv`;

    const aplicados = listado.productos;

    if (csvReal) {
      const csvBody = serializarCsvDescuentos(aplicados);
      return new Response(csvBody, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
      });
    }

    return NextResponse.json({
      data: aplicados,
      meta: {
        sucursal_id: sucursalNum,
        sucursal_nombre: sucursalNombre,
        mes: mesNombre,
        anio,
        filename,
        days,
        daysMin,
      },
      sucursales:
        sucursalesRows.map((s) => ({
          sucursal: Number(s.sucursal ?? 0),
          nombrefantasia: String(s.nombrefantasia ?? ''),
        })),
    });
  }

  return NextResponse.json({
    opciones_padron: padron,
    categorias_finales: categoriasFinales,
    descuentos: descuentosRows.map((row) => ({
      id: row.id,
      categoria_final_id: row.id_categoriafinal,
      categoria_final: row.categoria_final ?? '',
      descuento: Number(row.descuento ?? 0),
      dias_min: Number(row.dias_min ?? 0),
      dias_max: Number(row.dias_max ?? 0),
    })),
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;

  const body = (await request.json()) as
    | { tipo: 'categoria_final'; payload: CategoriaFinalPayload }
    | { tipo: 'descuento'; payload: DescuentoPayload };

  if (body.tipo === 'categoria_final') {
    const subrubroInput = String(body.payload?.subrubro ?? '').trim();
    const subrubro = subrubroInput || SUBRUBRO_TODOS;
    const categoria = String(body.payload?.categoria ?? '').trim();
    const categoriaFinal = String(body.payload?.categoria_final ?? '').trim();
    if (!categoria || !categoriaFinal) {
      return NextResponse.json(
        { error: 'categoria y categoria_final son requeridos' },
        { status: 400 }
      );
    }

    try {
      const existente = await queryOne<{ id: number }>(
        'select id from categorias_finales where subrubro_nombre = $1 and categoria = $2 limit 1',
        [subrubro, categoria]
      );
      if (existente?.id) {
        await execute('update categorias_finales set categoria_final = $1 where id = $2', [categoriaFinal, existente.id]);
      } else {
        await execute('insert into categorias_finales (subrubro_nombre, categoria, categoria_final) values ($1, $2, $3)', [
          subrubro,
          categoria,
          categoriaFinal,
        ]);
      }
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  if (body.tipo === 'descuento') {
    const categoriaFinalId = Number(body.payload?.categoria_final_id);
    const descuento = Number(body.payload?.descuento);
    const diasMin = Number(body.payload?.dias_min);
    const diasMax = Number(body.payload?.dias_max);

    if (!Number.isFinite(categoriaFinalId) || categoriaFinalId <= 0) {
      return NextResponse.json({ error: 'categoria_final_id inválido' }, { status: 400 });
    }
    if (!Number.isFinite(descuento) || descuento < 1 || descuento > 100) {
      return NextResponse.json({ error: 'El descuento debe estar entre 1 y 100' }, { status: 400 });
    }
    if (!Number.isFinite(diasMin) || !Number.isFinite(diasMax)) {
      return NextResponse.json({ error: 'dias_min y dias_max son requeridos' }, { status: 400 });
    }
    if (diasMax < diasMin) {
      return NextResponse.json({ error: 'dias_max no puede ser menor a dias_min' }, { status: 400 });
    }

    // Validación de duplicados: misma categoría final + mismo rango de días.
    try {
      const repetidoRango = await queryOne(
        'select id from descuentos_vencimientos_reglas where id_categoriafinal = $1 and dias_min = $2 and dias_max = $3 limit 1',
        [categoriaFinalId, diasMin, diasMax]
      );
      if (repetidoRango) {
        return NextResponse.json(
          { error: 'Ya existe un descuento para esa categoría final con ese rango de días.' },
          { status: 409 }
        );
      }
      await execute(
        'insert into descuentos_vencimientos_reglas (id_categoriafinal, descuento, dias_min, dias_max) values ($1, $2, $3, $4)',
        [categoriaFinalId, descuento, diasMin, diasMax]
      );
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Tipo de operación inválido' }, { status: 400 });
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;
  const body = (await request.json()) as
    | { tipo: 'categoria_final'; id: number; categoria_final: string }
    | { tipo: 'descuento'; id: number; descuento: number; dias_min: number; dias_max: number };

  if (body.tipo === 'categoria_final') {
    const id = Number(body.id);
    const categoriaFinal = String(body.categoria_final ?? '').trim();
    if (!Number.isFinite(id) || id <= 0 || !categoriaFinal) {
      return NextResponse.json({ error: 'id y categoria_final son requeridos' }, { status: 400 });
    }
    try {
      await execute('update categorias_finales set categoria_final = $1 where id = $2', [categoriaFinal, id]);
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  if (body.tipo === 'descuento') {
    const id = Number(body.id);
    const descuento = Number(body.descuento);
    const diasMin = Number(body.dias_min);
    const diasMax = Number(body.dias_max);
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ error: 'id inválido' }, { status: 400 });
    }
    if (!Number.isFinite(descuento) || descuento < 1 || descuento > 100) {
      return NextResponse.json({ error: 'El descuento debe estar entre 1 y 100' }, { status: 400 });
    }
    if (!Number.isFinite(diasMin) || !Number.isFinite(diasMax) || diasMax < diasMin) {
      return NextResponse.json({ error: 'Rango de días inválido' }, { status: 400 });
    }
    // Evitar colisión de rangos al editar.
    try {
      const actual = await queryOne<{ id_categoriafinal: number | null }>(
        'select id_categoriafinal from descuentos_vencimientos_reglas where id = $1',
        [id]
      );
      if (!actual) {
        return NextResponse.json({ error: 'Descuento no encontrado' }, { status: 404 });
      }
      const categoriaFinalId = Number(actual.id_categoriafinal ?? 0);
      if (!Number.isFinite(categoriaFinalId) || categoriaFinalId <= 0) {
        return NextResponse.json({ error: 'Categoría final inválida en el descuento' }, { status: 400 });
      }
      const repetidoRango = await queryOne(
        `select id from descuentos_vencimientos_reglas
          where id_categoriafinal = $1 and dias_min = $2 and dias_max = $3 and id <> $4 limit 1`,
        [categoriaFinalId, diasMin, diasMax, id]
      );
      if (repetidoRango) {
        return NextResponse.json(
          { error: 'Ya existe otro descuento con ese rango de días para la misma categoría final.' },
          { status: 409 }
        );
      }
      await execute('update descuentos_vencimientos_reglas set descuento = $1, dias_min = $2, dias_max = $3 where id = $4', [
        descuento,
        diasMin,
        diasMax,
        id,
      ]);
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Tipo de operación inválido' }, { status: 400 });
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAdmin();
  if ('error' in auth) return auth.error;

  const body = (await request.json()) as
    | { tipo: 'categoria_final'; id: number }
    | { tipo: 'descuento'; id: number };

  if (body.tipo === 'categoria_final') {
    const id = Number(body.id);
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ error: 'id inválido' }, { status: 400 });
    }
    try {
      await execute('delete from categorias_finales where id = $1', [id]);
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  if (body.tipo === 'descuento') {
    const id = Number(body.id);
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ error: 'id inválido' }, { status: 400 });
    }
    try {
      await execute('delete from descuentos_vencimientos_reglas where id = $1', [id]);
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Tipo de operación inválido' }, { status: 400 });
}
