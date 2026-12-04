/**
 * A qué correo se mandan los informes de una sucursal: el cargado en la app
 * (`sucursales.email_informes`, Administración → Correos de sucursales) o, si está vacío, el del ERP
 * (`sucursales.email`, que pisa la sincronización).
 */

import { queryOne } from '@/lib/db/app-db';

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

export async function emailInformesSucursal(sucursalId: number): Promise<EmailInformesSucursal> {
  const fila = await queryOne<{ nombrefantasia: string | null; email: string | null; email_informes: string | null }>(
    'select nombrefantasia, email, email_informes from sucursales where sucursal = $1',
    [sucursalId]
  );
  return {
    nombre: String(fila?.nombrefantasia ?? '').trim(),
    ...resolverEmailInformes(fila?.email_informes, fila?.email),
  };
}
