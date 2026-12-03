/**
 * A qué correo se mandan los informes de una sucursal: el cargado en la app
 * (`sucursales.email_informes`, Administración → Correos de sucursales) o, si está vacío, el del ERP
 * (`sucursales.email`, que pisa la sincronización).
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type OrigenEmailInformes = 'app' | 'erp';

export type EmailInformesSucursal = {
  nombre: string;
  email: string | null;
  origen: OrigenEmailInformes | null;
};

export function resolverEmailInformes(
  emailInformes: string | null | undefined,
  emailErp: string | null | undefined
): { email: string | null; origen: OrigenEmailInformes | null } {
  const app = String(emailInformes ?? '').trim();
  if (app) return { email: app, origen: 'app' };
  const erp = String(emailErp ?? '').trim();
  if (erp) return { email: erp, origen: 'erp' };
  return { email: null, origen: null };
}

export async function emailInformesSucursal(
  admin: SupabaseClient,
  sucursalId: number
): Promise<EmailInformesSucursal> {
  let { data, error } = await admin
    .from('sucursales')
    .select('nombrefantasia, email, email_informes')
    .eq('sucursal', sucursalId)
    .maybeSingle();
  // Migración 048 sin aplicar: solo el correo del ERP.
  if (error?.message?.includes('email_informes')) {
    ({ data, error } = await admin
      .from('sucursales')
      .select('nombrefantasia, email')
      .eq('sucursal', sucursalId)
      .maybeSingle());
  }
  if (error) throw new Error(error.message);

  const fila = (data ?? {}) as { nombrefantasia?: string | null; email?: string | null; email_informes?: string | null };
  return {
    nombre: String(fila.nombrefantasia ?? '').trim(),
    ...resolverEmailInformes(fila.email_informes, fila.email),
  };
}
