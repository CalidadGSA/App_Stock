import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import {
  DESDE_PENDIENTES,
  enviosPendientesDeRecibir,
  valesPendientesDeEntrega,
} from '@/lib/estado/pendientes-onze';
import { cargarQuiebresSucursal, resumenQuiebresSucursales } from '@/lib/estado/quiebres';
import { resolverSucursalEstado } from '@/lib/estado/sucursal-request';
import { hasPermission } from '@/lib/auth/rbac';
import { getProductosPadronByIds } from '@/lib/padron-productos-lookup';
import { facturasSinCargar, resumenFacturasSinCargar } from '@/lib/estado/facturas-sin-erp';
import {
  DIAS_FACTURAS_CON_DIFERENCIA,
  facturasCargadasConDiferencia,
  resumenFacturasCargadasConDiferencia,
} from '@/lib/estado/facturas-con-diferencia';

export const dynamic = 'force-dynamic';

type Seccion<T> = { estado: 'ok'; data: T } | { estado: 'unavailable' | 'no_aplica'; error: string };

async function seccion<T>(fn: () => Promise<T>, etiqueta: string): Promise<Seccion<T>> {
  try {
    return { estado: 'ok', data: await fn() };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`estado (${etiqueta}):`, error);
    return { estado: 'unavailable', error };
  }
}

/**
 * GET /api/estado[?sucursal_id=N] — envíos interfarmacia sin recibir, vales sin entregar y
 * quiebres de stock de la sucursal. La sucursal sale de la sesión; `sucursal_id` solo lo usa
 * admin/superadmin (para el resto, si no coincide con la sesión → 403).
 */
export async function GET(request: NextRequest) {
  const r = await resolverSucursalEstado(request);
  if (!r.ok) return r.res;
  const { sucursalId, sucursalNombre, esDrogueria, esAdmin, sucursalSesion } = r.data;

  const admin = await createAdminClient();
  const noAplica = { estado: 'no_aplica' as const, error: 'La droguería no usa el ERP de sucursales' };

  const [
    envios,
    vales,
    quiebres,
    resumen,
    facturas,
    resumenFacturas,
    conDiferencia,
    resumenConDiferencia,
    { data: sucursales },
  ] = await Promise.all([
    esDrogueria ? Promise.resolve(noAplica) : seccion(() => enviosPendientesDeRecibir(sucursalId), 'envíos'),
    esDrogueria ? Promise.resolve(noAplica) : seccion(() => valesPendientesDeEntrega(sucursalId), 'vales'),
    esDrogueria
      ? Promise.resolve({ estado: 'no_aplica' as const, error: 'La droguería no tiene pedido de Abastecimiento' })
      : seccion(() => cargarQuiebresSucursal(sucursalId), 'quiebres'),
    esAdmin ? seccion(() => resumenQuiebresSucursales(), 'resumen quiebres') : Promise.resolve(null),
    // La droguería (13) ve los transfers de laboratorio, que en Abastecimiento son de la 901.
    seccion(() => facturasSinCargar(sucursalId), 'facturas sin cargar'),
    esAdmin ? seccion(() => resumenFacturasSinCargar(), 'resumen facturas') : Promise.resolve(null),
    // La droguería (13) lee sus compras en plexdr; el resto, en onze_center.
    seccion(() => facturasCargadasConDiferencia(admin, sucursalId), 'cargadas con diferencia'),
    esAdmin
      ? seccion(() => resumenFacturasCargadasConDiferencia(admin), 'resumen cargadas con diferencia')
      : Promise.resolve(null),
    admin.from('sucursales').select('sucursal, nombrefantasia'),
  ]);

  // Nombres de los productos de envíos y vales, desde el padrón.
  const ids = new Set<number>();
  for (const s of [envios, vales]) {
    if (s.estado !== 'ok') continue;
    for (const item of s.data) for (const p of item.productos) ids.add(Number(p.idproducto));
  }
  if (conDiferencia.estado === 'ok') {
    for (const f of conDiferencia.data) for (const l of f.lineas) ids.add(Number(l.idproducto));
  }
  const nombres: Record<string, string> = {};
  if (ids.size > 0) {
    try {
      for (const f of await getProductosPadronByIds([...ids].filter(Number.isFinite))) {
        nombres[String(Number(f.producto_id_sistema))] = [f.descripcion, f.presentacion]
          .filter(Boolean)
          .join(' ')
          .trim();
      }
    } catch (e) {
      console.warn('estado (nombres de productos):', e instanceof Error ? e.message : e);
    }
  }

  const nombreSucursal: Record<string, string> = {};
  for (const s of (sucursales ?? []) as Array<{ sucursal: number; nombrefantasia: string | null }>) {
    nombreSucursal[String(s.sucursal)] = String(s.nombrefantasia ?? s.sucursal);
  }

  return NextResponse.json({
    data: {
      sucursal_id: sucursalId,
      sucursal_nombre: sucursalNombre,
      puede_elegir_sucursal: esAdmin,
      sucursal_sesion: sucursalSesion,
      desde_pendientes: DESDE_PENDIENTES,
      envios,
      vales,
      quiebres,
      resumen_quiebres: resumen,
      facturas_sin_cargar: facturas,
      resumen_facturas_sin_cargar: resumenFacturas,
      facturas_con_diferencia: conDiferencia,
      dias_facturas_con_diferencia: DIAS_FACTURAS_CON_DIFERENCIA,
      resumen_facturas_con_diferencia: resumenConDiferencia,
      puede_descartar_cargadas: hasPermission(r.data.rbac, 'estado.descartar_cargadas_diferencia'),
      nombres_productos: nombres,
      nombres_sucursales: nombreSucursal,
    },
  });
}
