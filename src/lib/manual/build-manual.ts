import type { RolOperador } from '@/lib/auth/roles';
import { isSuperAdminRole } from '@/lib/auth/roles';
import { getVisibleNavSections } from '@/lib/navigation/app-nav';
import {
  MANUAL_NAV_CONTENT,
  MANUAL_STATIC_PAGES,
  MANUAL_SISTEMA_PAGES,
  ROL_LABELS,
} from '@/lib/manual/content-map';
import type { ManualBlock, ManualCoverMeta, ManualPageDef, ManualVisibilidad } from '@/lib/manual/types';

const STATIC_ORDER = ['portada', 'introduccion', 'acceso', 'navegacion'] as const;

type Perfil = {
  rol: RolOperador;
  permissions: string[];
  /** Puede elegir sucursal (admin o superadmin): ve lo que es solo para administración. */
  esAdmin: boolean;
};

/**
 * Manual del operador: solo las pantallas que su rol puede abrir (las mismas que el menú) y, dentro
 * de cada una, solo los bloques que le corresponden. Se arma en el servidor para que el contenido
 * de las pantallas sin permiso no llegue al navegador.
 */
export function buildManualPages(perfil: Perfil): { pages: ManualPageDef[]; cover: ManualCoverMeta } {
  const { rol, permissions } = perfil;
  const superadmin = isSuperAdminRole(rol);
  const tiene = (codigo: string) => superadmin || permissions.includes(codigo);
  const visible = (v: ManualVisibilidad) =>
    (!v.permission || tiene(v.permission)) && (!v.soloAdmin || perfil.esAdmin || superadmin);

  const filtrar = (def: ManualPageDef): ManualPageDef => ({
    ...def,
    blocks: def.blocks.filter(visible).map((b): ManualBlock => (b.type === 'faq' ? { ...b, items: b.items.filter(visible) } : b)),
  });

  const sections = getVisibleNavSections(rol, permissions);
  const moduleLabels = sections.map((s) => s.label);
  const pages: ManualPageDef[] = [];

  for (const key of STATIC_ORDER) pages.push(filtrar(MANUAL_STATIC_PAGES[key]));

  for (const section of sections) {
    for (const item of section.items) {
      const content = MANUAL_NAV_CONTENT[item.id];
      if (content) pages.push(filtrar(content));
    }
  }

  // Opciones de la sección Sistema del menú lateral, con la misma regla que el menú.
  for (const { permiso, page } of MANUAL_SISTEMA_PAGES) {
    if (permiso === 'superadmin' ? superadmin : tiene(permiso)) pages.push(filtrar(page));
  }

  pages.push(filtrar(MANUAL_STATIC_PAGES.faq));

  const cover: ManualCoverMeta = {
    rolLabel: ROL_LABELS[rol] ?? rol,
    edition: new Date().getFullYear().toString(),
    modules: moduleLabels,
  };

  return { pages, cover };
}

export function manualPdfFileName(rol: RolOperador): string {
  return `manual-gestion-stock-${rol}.pdf`;
}
