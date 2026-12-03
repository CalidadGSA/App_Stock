import { redirect } from 'next/navigation';
import { getOperadorRbacContext, hasPermission } from '@/lib/auth/rbac';
import DiccionarioDatosView from '@/components/sistema/DiccionarioDatosView';

export const metadata = { title: 'Diccionario de datos' };

export default async function DiccionarioDatosPage() {
  const ctx = await getOperadorRbacContext();
  if (!ctx || !hasPermission(ctx, 'sistema.diccionario_datos')) redirect('/dashboard');
  return <DiccionarioDatosView />;
}
