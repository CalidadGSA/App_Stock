import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { getOperadorRbacContext, hasPermission } from '@/lib/auth/rbac';
import { getSucursalSession } from '@/lib/sucursales/sucursal-session';
import { nombrePropio } from '@/lib/informe-auditoria/puntaje';
import {
  carpetaInforme,
  faltantesConfiguracion,
  periodoAnterior,
  periodoSugerido,
  publicarInforme,
} from '@/lib/informes/publicar-informe';
import { fechaHoyArgentinaYmd } from '@/lib/utils';
import { emailInformesSucursal } from '@/lib/sucursales/email-informes';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BYTES = 20 * 1024 * 1024;

/** Formatos que se pueden publicar: el informe hoy es PDF, pero puede pasar a Excel o Word. */
const TIPOS_ARCHIVO: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/**
 * GET: si la publicación está configurada, a qué correo iría y a qué carpeta (mes) sugerimos
 * mandarlo, para confirmarlo antes. `?fecha=YYYY-MM-DD` (por defecto, hoy).
 */
export async function GET(request: Request) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  if (!hasPermission(rbac, 'inventario.informe_auditoria')) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
  }
  const sucursal = await getSucursalSession();
  if (!sucursal) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const fechaParam = new URL(request.url).searchParams.get('fecha') ?? '';
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(fechaParam) ? fechaParam : fechaHoyArgentinaYmd();
  const sucursalId = parseInt(sucursal.id, 10);
  const admin = await createAdminClient();
  const [destino, periodo] = await Promise.all([
    emailInformesSucursal(admin, sucursalId),
    periodoSugerido(admin, 'auditoria', sucursalId, fecha),
  ]);
  return NextResponse.json({
    data: {
      periodo_sugerido: periodo,
      // Las dos opciones de mes (el de la fecha y el anterior), con la carpeta a la que van.
      periodos: [fecha.slice(0, 7), periodoAnterior(fecha.slice(0, 7))].map((p) => ({
        periodo: p,
        carpeta: carpetaInforme(p).join(' / '),
      })),
      faltan: faltantesConfiguracion(),
      email_sucursal: destino.email,
      email_origen: destino.origen,
      puede_editar_correos: hasPermission(rbac, 'admin.correos_sucursales'),
    },
  });
}

/**
 * POST /api/informe-auditoria/publicar (multipart): `archivo`, `fecha` (YYYY-MM-DD) y `resumen`
 * (JSON con líneas cortas para el correo). Lo sube a SharePoint y lo manda a la sucursal de la sesión.
 */
export async function POST(request: Request) {
  const rbac = await getOperadorRbacContext();
  if (!rbac) return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  if (!hasPermission(rbac, 'inventario.informe_auditoria')) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 });
  }
  const sucursal = await getSucursalSession();
  if (!sucursal) return NextResponse.json({ error: 'Sucursal no seleccionada' }, { status: 400 });

  const faltan = faltantesConfiguracion();
  if (faltan.length > 0) {
    return NextResponse.json(
      { error: `La publicación en SharePoint y el envío por correo no están configurados (faltan ${faltan.join(', ')}).` },
      { status: 503 }
    );
  }

  const form = await request.formData().catch(() => null);
  const archivo = form?.get('archivo');
  const fecha = String(form?.get('fecha') ?? '');
  const periodo = String(form?.get('periodo') ?? '') || fecha.slice(0, 7);
  if (!(archivo instanceof File) || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return NextResponse.json({ error: 'Faltan el archivo o la fecha.' }, { status: 400 });
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo) || periodo > fecha.slice(0, 7)) {
    return NextResponse.json({ error: 'El mes del informe no es válido.' }, { status: 400 });
  }
  const extension = archivo.name.split('.').pop()?.toLowerCase() ?? '';
  const contentType = TIPOS_ARCHIVO[extension];
  if (!contentType) {
    return NextResponse.json({ error: `Formato no admitido (.${extension}).` }, { status: 400 });
  }
  if (archivo.size === 0 || archivo.size > MAX_BYTES) {
    return NextResponse.json({ error: 'El archivo está vacío o es demasiado grande.' }, { status: 400 });
  }

  let resumen: string[] = [];
  try {
    const r = JSON.parse(String(form?.get('resumen') ?? '[]'));
    if (Array.isArray(r)) resumen = r.map((x) => String(x).slice(0, 300)).slice(0, 20);
  } catch {
    /* sin resumen */
  }

  const sucursalId = parseInt(sucursal.id, 10);
  const admin = await createAdminClient();
  const destino = await emailInformesSucursal(admin, sucursalId);

  // Sin caracteres que SharePoint no acepta en nombres de archivo.
  const nombre = archivo.name.replace(/["*:<>?/\\|#%]+/g, ' ').replace(/\s+/g, ' ').trim();

  const resultado = await publicarInforme(admin, {
    tipo: 'auditoria',
    sucursalId,
    sucursalNombre: destino.nombre || String(sucursal.nombre ?? '').trim(),
    sucursalEmail: destino.email,
    fechaYmd: fecha,
    periodo,
    archivo: { nombre, contentType, contenido: new Uint8Array(await archivo.arrayBuffer()) },
    resumen,
    generadoPor: {
      id: Number(rbac.operador.idoperador),
      nombre: nombrePropio(rbac.operador.nombrecompleto || rbac.operador.operador || ''),
    },
  });

  return NextResponse.json({ data: resultado });
}
