import { getOperadorSession } from '@/lib/auth/session';
import { getOperadorRbacContext, permissionsToArray } from '@/lib/auth/rbac';
import type { RolOperador } from '@/lib/auth/roles';
import { puedeElegirSucursal } from '@/lib/estado/sucursal-request';
import { buildManualPages, manualPdfFileName } from '@/lib/manual/build-manual';
import ManualBookShell from '@/components/manual/ManualBookShell';

export const metadata = {
  title: 'Manual de usuario | Gestión Stock',
  description: 'Guía de uso según tu rol en la aplicación',
};

/** El manual se arma acá: al navegador solo llegan las páginas que el rol puede ver. */
export default async function ManualPage() {
  const operador = await getOperadorSession();
  const rbac = await getOperadorRbacContext();
  const rol = (rbac?.operador.rol ?? operador?.rol ?? 'operador_sucursal') as RolOperador;
  const { pages, cover } = buildManualPages({
    rol,
    permissions: rbac ? permissionsToArray(rbac) : [],
    esAdmin: rbac ? puedeElegirSucursal(rbac) : false,
  });

  return <ManualBookShell pages={pages} cover={cover} pdfFileName={manualPdfFileName(rol)} />;
}
