import { NextResponse } from 'next/server';
import { query, queryOne } from '@/lib/db/app-db';
import { getOperadorRbacContext, hasPermission } from '@/lib/auth/rbac';
import { getSucursalSession } from '@/lib/sucursales/sucursal-session';
import { atrasoInventarioHoy } from '@/lib/kpis/avance-inventario';
import { enviosPendientesDeRecibir, valesPendientesDeEntrega } from '@/lib/estado/pendientes-onze';
import { RANGOS_PENDIENTES, rangoDeAntiguedad, nombrePropio, type ClaveRangoPendiente } from '@/lib/informe-auditoria/puntaje';
import { fechaHoyArgentinaYmd } from '@/lib/utils';

export const dynamic = 'force-dynamic';

function diasEntre(desdeYmd: string, hastaYmd: string): number {
  const a = Date.UTC(+desdeYmd.slice(0, 4), +desdeYmd.slice(5, 7) - 1, +desdeYmd.slice(8, 10));
  const b = Date.UTC(+hastaYmd.slice(0, 4), +hastaYmd.slice(5, 7) - 1, +hastaYmd.slice(8, 10));
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * GET /api/informe-auditoria — datos para generar el informe de auditoría de la sucursal de la
 * sesión: auditor, responsables para elegir, atraso del inventario diario (esperado hasta ayer) y,
 * como referencia, los pendientes de entrega e interfarmacias sin confirmar que figuran en Onze.
 */
export async function GET() {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  if (!hasPermission(rbac, 'inventario.informe_auditoria')) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
  }
  const sucursal = await getSucursalSession();
  if (!sucursal) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });
  const sucursalId = parseInt(sucursal.id, 10);
  const hoy = fechaHoyArgentinaYmd();

  const rol = await queryOne<{ id: number }>(
    `select id from app_roles where codigo = 'responsable_de_sucursal' limit 1`
  ).catch(() => null);

  const [datosSucursal, responsables, avance, onze] = await Promise.all([
    queryOne<{ nombrefantasia: string | null; domicilio: string | null; telefono: string | null }>(
      'select nombrefantasia, domicilio, telefono from sucursales where sucursal = $1 limit 1',
      [sucursalId]
    ).catch(() => null),
    rol
      ? query<{ idoperador: number; nombrecompleto: string | null }>(
          `select idoperador, nombrecompleto from operadores where app_role_id = $1 and activo = 'S'`,
          [rol.id]
        )
          .catch(() => [] as Array<{ idoperador: number; nombrecompleto: string | null }>)
          .then((data) =>
            data
              .filter((o) => o.nombrecompleto?.trim())
              .map((o) => ({ id: o.idoperador, nombre: nombrePropio(String(o.nombrecompleto)) }))
              .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
          )
      : Promise.resolve([]),
    atrasoInventarioHoy(sucursalId, sucursal.esDrogueria).catch((e: unknown) => {
      console.error('informe auditoría (avance):', e instanceof Error ? e.message : e);
      return null;
    }),
    sucursal.esDrogueria
      ? Promise.resolve(null)
      : Promise.all([valesPendientesDeEntrega(sucursalId), enviosPendientesDeRecibir(sucursalId)])
          .then(([vales, envios]) => {
            const pendientes = Object.fromEntries(RANGOS_PENDIENTES.map((r) => [r.clave, 0])) as Record<
              ClaveRangoPendiente,
              number
            >;
            for (const v of vales) pendientes[rangoDeAntiguedad(diasEntre(v.fecha, hoy))] += v.productos.length;
            return { pendientes, vales: vales.length, interfarmacias: envios.length };
          })
          .catch((e: unknown) => {
            console.warn('informe auditoría (Onze):', e instanceof Error ? e.message : e);
            return null;
          }),
  ]);

  return NextResponse.json({
    data: {
      fecha: hoy,
      sucursal: {
        id: sucursalId,
        nombre: String(datosSucursal?.nombrefantasia ?? sucursal.nombre ?? '').trim(),
        domicilio: String(datosSucursal?.domicilio ?? '').trim(),
        telefono: String(datosSucursal?.telefono ?? '').trim(),
      },
      auditor: nombrePropio(rbac.operador.nombrecompleto || rbac.operador.operador || ''),
      responsables,
      avance,
      onze,
    },
  });
}
