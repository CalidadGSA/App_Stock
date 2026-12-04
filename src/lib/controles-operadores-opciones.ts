import { query } from '@/lib/db/app-db';
import { TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL } from '@/lib/inventario/tipo-control';

export type OperadorOpcionFiltro = {
  id: number;
  nombre: string;
};

type FilaOperadorControl = {
  usuario_id: number | string | null;
  operadores?: { nombrecompleto?: string | null } | null;
};

function dedupeOperadores(filas: FilaOperadorControl[]): OperadorOpcionFiltro[] {
  const porId = new Map<number, string>();
  for (const fila of filas) {
    const id = Number(fila.usuario_id);
    if (!Number.isFinite(id) || id <= 0 || porId.has(id)) continue;
    const nombre =
      String(fila.operadores?.nombrecompleto ?? '').trim() || `Operador ${id}`;
    porId.set(id, nombre);
  }
  return Array.from(porId.entries())
    .map(([id, nombre]) => ({ id, nombre }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

/** Operadores que tienen al menos un control de inventario en la sucursal. */
export async function listarOperadoresDeControlesInventario(opts: {
  sucursalId: string | number;
  esAdmin: boolean;
  excluirUsuarioIds: number[];
}): Promise<OperadorOpcionFiltro[]> {
  const params: unknown[] = [Number(opts.sucursalId)];
  const where = ['c.sucursal_id = $1'];
  if (!opts.esAdmin) {
    params.push(TIPOS_CONTROL_VISIBLES_OPERADOR_SUCURSAL);
    where.push(`c.tipo = any($${params.length}::text[])`);
  }
  if (opts.excluirUsuarioIds.length > 0) {
    params.push(opts.excluirUsuarioIds);
    where.push(`c.usuario_id <> all($${params.length}::int[])`);
  }

  try {
    const filas = await query<FilaOperadorControl>(
      `select c.usuario_id, json_build_object('nombrecompleto', max(o.nombrecompleto)) as operadores
         from controles_inventario c
         left join operadores o on o.idoperador = c.usuario_id
        where ${where.join(' and ')}
        group by c.usuario_id`,
      params
    );
    return dedupeOperadores(filas);
  } catch {
    return [];
  }
}

/** Operadores que tienen al menos un control de vencimientos en la sucursal. */
export async function listarOperadoresDeControlesVencimientos(
  sucursalId: string | number
): Promise<OperadorOpcionFiltro[]> {
  try {
    const filas = await query<FilaOperadorControl>(
      `select c.usuario_id, json_build_object('nombrecompleto', max(o.nombrecompleto)) as operadores
         from controles_vencimientos c
         left join operadores o on o.idoperador = c.usuario_id
        where c.sucursal_id = $1
        group by c.usuario_id`,
      [Number(sucursalId)]
    );
    return dedupeOperadores(filas);
  } catch {
    return [];
  }
}
