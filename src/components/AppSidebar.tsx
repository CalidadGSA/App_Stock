'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Building2, User, X } from 'lucide-react';
import type { RolOperador } from '@/lib/auth/roles';
import {
  getActiveNavItemId,
  getVisibleNavSections,
} from '@/lib/navigation/app-nav';
import { cn } from '@/lib/utils';
import { useMaintenanceStatus } from '@/components/MaintenanceGuard';
import SidebarSection from '@/components/SidebarSection';
import SidebarSystemSection from '@/components/SidebarSystemSection';
import SidebarLegacySyncButton from '@/components/SidebarLegacySyncButton';
import { isSuperAdminRole } from '@/lib/auth/roles';

const CLAVE_SECCIONES = 'gestionstock.menu.secciones';
const SECCION_SISTEMA = 'sistema';

/**
 * Secciones que el usuario abrió o cerró a mano (JSON id → abierta). Se recuerda en este
 * navegador; si no se puede guardar, queda en memoria hasta recargar.
 */
let seccionesEnMemoria = '{}';
const oyentesSecciones = new Set<() => void>();

function suscribirSecciones(avisar: () => void) {
  oyentesSecciones.add(avisar);
  return () => {
    oyentesSecciones.delete(avisar);
  };
}

function leerSecciones(): string {
  try {
    return window.localStorage.getItem(CLAVE_SECCIONES) ?? seccionesEnMemoria;
  } catch {
    return seccionesEnMemoria;
  }
}

function guardarSecciones(valor: Record<string, boolean>) {
  seccionesEnMemoria = JSON.stringify(valor);
  try {
    window.localStorage.setItem(CLAVE_SECCIONES, seccionesEnMemoria);
  } catch {
    // Queda en memoria.
  }
  oyentesSecciones.forEach((avisar) => avisar());
}

function parsearSecciones(json: string): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

interface AppSidebarProps {
  rol: RolOperador;
  permissions: string[];
  nombreUsuario: string;
  nombreSucursal: string;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

export default function AppSidebar({
  rol,
  permissions,
  nombreUsuario,
  nombreSucursal,
  mobileOpen,
  onMobileClose,
}: AppSidebarProps) {
  const pathname = usePathname();
  const { maintenance } = useMaintenanceStatus();
  const sections = getVisibleNavSections(rol, permissions);
  const activeId = getActiveNavItemId(pathname, sections);

  const enSistema = /^\/admin\/(rendimiento|diccionario-datos)(\/|$)/.test(pathname);
  const seccionActiva = enSistema
    ? SECCION_SISTEMA
    : sections.find((s) => s.items.some((i) => i.id === activeId))?.id ?? null;

  const seccionesJson = useSyncExternalStore(suscribirSecciones, leerSecciones, () => '{}');
  const secciones = useMemo(() => parsearSecciones(seccionesJson), [seccionesJson]);

  // La sección de la pantalla actual arranca abierta; si se cierra, vale hasta cambiar de sección.
  const [activaCerrada, setActivaCerrada] = useState(false);
  const [seccionAnterior, setSeccionAnterior] = useState(seccionActiva);
  if (seccionAnterior !== seccionActiva) {
    setSeccionAnterior(seccionActiva);
    setActivaCerrada(false);
  }

  const estaAbierta = (id: string) =>
    id === seccionActiva
      ? !activaCerrada
      : secciones[id] ?? (sections.length === 1 && id === sections[0].id);

  function alternarSeccion(id: string) {
    const abrir = !estaAbierta(id);
    if (id === seccionActiva) setActivaCerrada(!abrir);
    guardarSecciones({ ...secciones, [id]: abrir });
  }

  const sucursalNombre = nombreSucursal.trim() || 'Sucursal';
  const operadorNombre = nombreUsuario.trim() || 'Operador';

  const navContent = (
    <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-4">
      {sections.map((section) => (
        <SidebarSection
          key={section.id}
          label={section.label}
          abierta={estaAbierta(section.id)}
          onToggle={() => alternarSeccion(section.id)}
          contieneActiva={section.id === seccionActiva}
        >
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const isActive = item.id === activeId;
              const disabled = maintenance && item.disabledInMaintenance === true;
              const Icon = item.icon;

              if (disabled) {
                return (
                  <li key={item.id}>
                    <span
                      className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-gray-400 dark:text-gray-600"
                      title="No disponible en modo mantenimiento"
                    >
                      <Icon className="h-4 w-4 shrink-0 text-gray-400 dark:text-gray-600" />
                      <span className="truncate">{item.label}</span>
                    </span>
                  </li>
                );
              }

              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    onClick={onMobileClose}
                    className={cn(
                      'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'
                    )}
                    aria-current={isActive ? 'page' : undefined}
                    title={item.label}
                  >
                    <Icon
                      className={cn(
                        'h-4 w-4 shrink-0',
                        isActive ? 'text-white' : 'text-gray-500 dark:text-gray-400'
                      )}
                    />
                    <span className="truncate">{item.label}</span>
                  </Link>
                </li>
              );
            })}
            {section.id === 'administracion' && isSuperAdminRole(rol) ? (
              <li key="admin-sync-legacy">
                <SidebarLegacySyncButton onAfterClick={onMobileClose} />
              </li>
            ) : null}
          </ul>
        </SidebarSection>
      ))}
      <div className="mt-auto">
        <SidebarSystemSection
          rol={rol}
          permissions={permissions}
          onAfterClick={onMobileClose}
          abierta={estaAbierta(SECCION_SISTEMA)}
          onToggle={() => alternarSeccion(SECCION_SISTEMA)}
        />
      </div>
    </nav>
  );

  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          aria-label="Cerrar menú"
          onClick={onMobileClose}
        />
      )}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-gray-200 bg-white shadow-xl transition-transform duration-200 dark:border-gray-800 dark:bg-gray-950 lg:hidden',
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        )}
        aria-label="Menú principal"
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-gray-100 px-4 py-3 dark:border-gray-800">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div
              className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-2 dark:border-gray-700 dark:bg-gray-900"
              title={operadorNombre}
            >
              <User className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden />
              <p className="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
                {operadorNombre}
              </p>
            </div>
            <div
              className="flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-2 dark:border-gray-700 dark:bg-gray-900"
              title={sucursalNombre}
            >
              <Building2 className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden />
              <p className="truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
                {sucursalNombre}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onMobileClose}
            className="shrink-0 rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
            aria-label="Cerrar menú"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">{navContent}</div>
      </aside>

      <aside
        className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-gray-200 lg:bg-white lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] dark:lg:border-gray-800 dark:lg:bg-gray-950"
        aria-label="Menú principal"
      >
        {navContent}
      </aside>
    </>
  );
}
