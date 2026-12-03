/** Catálogo de permisos de la aplicación (espejo de app_permissions en BD). */
export interface PermissionDefinition {
  codigo: string;
  nombre: string;
  descripcion: string;
  categoria: string;
  orden: number;
}

export const PERMISSIONS_CATALOG: PermissionDefinition[] = [
  { codigo: 'dashboard.view', nombre: 'Ver dashboard', descripcion: 'Acceso al panel principal y al manual de usuario', categoria: 'general', orden: 10 },
  { codigo: 'kpis.mensuales', nombre: 'KPIs mensuales', descripcion: 'Indicadores mensuales de la sucursal', categoria: 'general', orden: 12 },
  { codigo: 'estado.sucursal', nombre: 'Estado de la sucursal', descripcion: 'Envíos interfarmacia sin recibir, vales pendientes de entrega y quiebres de stock', categoria: 'general', orden: 13 },
  { codigo: 'estado.descartar_cargadas_diferencia', nombre: 'Descartar facturas cargadas con diferencia', descripcion: 'Dar por buena una factura cargada con diferencia para que no cuente en la vista Estado', categoria: 'general', orden: 14 },
  { codigo: 'stock.psicotropicos', nombre: 'Psicotrópicos en stock', descripcion: 'Consulta de psicotrópicos con existencia', categoria: 'general', orden: 14 },
  { codigo: 'sesiones.revocar', nombre: 'Cerrar sesión en otros dispositivos', descripcion: 'Invalidar las sesiones abiertas del propio usuario', categoria: 'general', orden: 16 },
  { codigo: 'inventario.diario', nombre: 'Inventario diario', descripcion: 'Crear controles de inventario diario', categoria: 'inventario', orden: 20 },
  { codigo: 'inventario.ocasional', nombre: 'Inventario ocasional', descripcion: 'Inventarios ocasionales de sucursal', categoria: 'inventario', orden: 30 },
  { codigo: 'inventario.stock_negativo', nombre: 'Inventario stock negativo', descripcion: 'Abrir un inventario con hasta 50 productos activos con stock negativo de una categoría macro', categoria: 'inventario', orden: 35 },
  { codigo: 'inventario.auditoria', nombre: 'Auditoría de inventario', descripcion: 'Controles de auditoría', categoria: 'inventario', orden: 40 },
  { codigo: 'inventario.informe_auditoria', nombre: 'Generar informe de auditoría', descripcion: 'Informe de auditoría de stock y cumplimiento de procedimientos de la sucursal, con puntaje, en PDF', categoria: 'inventario', orden: 42 },
  { codigo: 'inventario.laboratorio', nombre: 'Inventario por laboratorio', descripcion: 'Abrir un inventario con todos los productos activos de Farma de un laboratorio', categoria: 'inventario', orden: 45 },
  { codigo: 'inventario.lista', nombre: 'Lista de inventarios', descripcion: 'Ver historial de controles', categoria: 'inventario', orden: 50 },
  { codigo: 'inventario.diferencias_resumen', nombre: 'Resumen de diferencias', descripcion: 'Reporte consolidado de diferencias', categoria: 'inventario', orden: 60 },
  { codigo: 'inventario.diferencias_consolidado', nombre: 'Diferencias consolidado', descripcion: 'Diferencias de inventario en todas las sucursales', categoria: 'inventario', orden: 65 },
  { codigo: 'inventario.excluir_diferencias', nombre: 'Excluir diferencias de KPIs', descripcion: 'Marcar diferencias que no son responsabilidad de la sucursal para que no cuenten en KPIs y métricas', categoria: 'inventario', orden: 67 },
  { codigo: 'vencimientos.nuevo', nombre: 'Nuevo control vencimientos', descripcion: 'Iniciar control de vencimientos', categoria: 'vencimientos', orden: 70 },
  { codigo: 'vencimientos.lista', nombre: 'Lista vencimientos', descripcion: 'Historial de controles de vencimientos', categoria: 'vencimientos', orden: 80 },
  { codigo: 'vencimientos.por_vencer', nombre: 'Por vencer', descripcion: 'Listado de productos por vencer', categoria: 'vencimientos', orden: 90 },
  { codigo: 'vencimientos.consolidado', nombre: 'Por vencer consolidado', descripcion: 'Vista multi-sucursal por vencer', categoria: 'vencimientos', orden: 100 },
  { codigo: 'vencimientos.vencidos', nombre: 'Vencidos', descripcion: 'Productos vencidos', categoria: 'vencimientos', orden: 110 },
  { codigo: 'vencimientos.devoluciones', nombre: 'Devoluciones', descripcion: 'Devoluciones de vencimientos', categoria: 'vencimientos', orden: 120 },
  { codigo: 'vencimientos.descuentos', nombre: 'Descuentos', descripcion: 'Gestión de descuentos por vencimiento', categoria: 'vencimientos', orden: 130 },
  { codigo: 'vencimientos.eliminar', nombre: 'Eliminar controles de vencimientos', descripcion: 'Borrar un control de vencimientos cargado por error, con todos sus productos', categoria: 'vencimientos', orden: 135 },
  { codigo: 'admin.tablero', nombre: 'Tablero de sucursales', descripcion: 'Resumen mensual de todas las sucursales en una pantalla', categoria: 'administracion', orden: 195 },
  { codigo: 'admin.resumen_trimestral', nombre: 'Resumen trimestral', descripcion: 'Progreso trimestral por sucursal', categoria: 'administracion', orden: 200 },
  { codigo: 'admin.informe_mensual_sucursales', nombre: 'Informe mensual sucursales', descripcion: 'Vencidos cargados/vendidos y diferencias inventario por mes', categoria: 'administracion', orden: 205 },
  { codigo: 'admin.diferencias_psico', nombre: 'Dif. psico / estupefacientes', descripcion: 'Diferencias en controlados', categoria: 'administracion', orden: 210 },
  { codigo: 'admin.incidencias', nombre: 'Incidencias', descripcion: 'Productos con más diferencias de inventario por sucursal', categoria: 'administracion', orden: 215 },
  { codigo: 'admin.ajustes', nombre: 'Ajustes', descripcion: 'Exportar y gestionar ajustes', categoria: 'administracion', orden: 220 },
  { codigo: 'admin.ajustes_historial', nombre: 'Historial de ajustes', descripcion: 'Ver historial de ajustes', categoria: 'administracion', orden: 230 },
  { codigo: 'admin.roles_manage', nombre: 'Roles y permisos', descripcion: 'Administrar roles y asignaciones', categoria: 'administracion', orden: 240 },
  { codigo: 'admin.padron_productos', nombre: 'Padrón productos', descripcion: 'CRUD padron_final (abastecimiento)', categoria: 'administracion', orden: 245 },
  { codigo: 'admin.base_productos', nombre: 'Generar bases de inventario', descripcion: 'Generar la base trimestral de sucursales y droguería', categoria: 'administracion', orden: 247 },
  { codigo: 'admin.correos_sucursales', nombre: 'Correos de sucursales', descripcion: 'Cargar a qué correo se envían los informes de cada sucursal', categoria: 'administracion', orden: 248 },
  { codigo: 'admin.operadores_manage', nombre: 'Gestionar operadores', descripcion: 'Asignar roles a operadores', categoria: 'administracion', orden: 250 },
  { codigo: 'admin.maintenance', nombre: 'Modo mantenimiento', descripcion: 'Activar/desactivar mantenimiento', categoria: 'sistema', orden: 300 },
  { codigo: 'admin.sync', nombre: 'Sincronización legacy', descripcion: 'Sync sucursales y medicamentos', categoria: 'sistema', orden: 310 },
  { codigo: 'sistema.diccionario_datos', nombre: 'Diccionario de datos', descripcion: 'Ver de dónde sale cada indicador de los informes y KPIs, con su definición y consulta', categoria: 'sistema', orden: 320 },
];

export const PERMISSION_CATEGORIES: Record<string, string> = {
  general: 'General',
  inventario: 'Inventario',
  vencimientos: 'Vencimientos',
  administracion: 'Administración',
  sistema: 'Sistema',
};

/** Permisos que implican capacidades de administrador (nav admin, APIs admin). */
export const ADMIN_LIKE_PERMISSIONS = new Set(
  PERMISSIONS_CATALOG.filter((p) => p.codigo.startsWith('admin.')).map((p) => p.codigo),
);

export const ALL_PERMISSION_CODES = PERMISSIONS_CATALOG.map((p) => p.codigo);

/** Fallback si RBAC no está migrado en BD (permissions vacío en sesión). */
export const LEGACY_ROLE_PERMISSIONS: Record<string, readonly string[]> = {
  superadmin: ALL_PERMISSION_CODES,
  admin: ALL_PERMISSION_CODES.filter(
    (c) =>
      !['admin.base_productos', 'admin.sync', 'admin.maintenance', 'vencimientos.eliminar'].includes(c),
  ),
  responsable_de_sucursal: [
    'dashboard.view',
    'kpis.mensuales',
    'estado.sucursal',
    'estado.descartar_cargadas_diferencia',
    'stock.psicotropicos',
    'sesiones.revocar',
    'inventario.diario',
    'inventario.ocasional',
    'inventario.stock_negativo',
    'inventario.lista',
    'inventario.diferencias_resumen',
    'vencimientos.nuevo',
    'vencimientos.lista',
    'vencimientos.por_vencer',
    'vencimientos.vencidos',
    'vencimientos.devoluciones',
  ],
  operador_sucursal: [
    'dashboard.view',
    'sesiones.revocar',
    'inventario.diario',
    'inventario.ocasional',
    'inventario.stock_negativo',
    'inventario.lista',
    'inventario.diferencias_resumen',
    'vencimientos.nuevo',
    'vencimientos.lista',
    'vencimientos.por_vencer',
  ],
};

export function legacyPermissionsForRol(rol: string | undefined): Set<string> {
  const list = LEGACY_ROLE_PERMISSIONS[rol ?? 'operador_sucursal'] ?? LEGACY_ROLE_PERMISSIONS.operador_sucursal;
  return new Set(list);
}

/**
 * Roles predeterminados: qué permisos trae cada uno al crearse o al restablecerlo.
 *
 * Es la fuente de verdad que usa la migración de roles y el botón «restablecer» de la pantalla
 * de Roles. Los permisos de cada operador se pueden ajustar después uno por uno, sin tocar el
 * rol (ver `operador_permisos`).
 */
export interface RolPredeterminado {
  codigo: string;
  nombre: string;
  descripcion: string;
  /** `null` = todos los permisos del catálogo. */
  permisos: string[] | null;
}

const TODOS = null;

export const ROLES_PREDETERMINADOS: RolPredeterminado[] = [
  {
    codigo: 'superadmin',
    nombre: 'Superadministrador',
    descripcion: 'Acceso total, incluido mantenimiento y sincronización.',
    permisos: TODOS,
  },
  {
    codigo: 'admin',
    nombre: 'Administrador',
    descripcion:
      'Todo menos generar bases de inventario, sincronizar la app, mantenimiento y eliminar controles de vencimientos (este último se puede dar por operador).',
    permisos: PERMISSIONS_CATALOG.map((p) => p.codigo).filter(
      (c) =>
        ![
          'admin.base_productos',
          'admin.sync',
          'admin.maintenance',
          'vencimientos.eliminar',
        ].includes(c)
    ),
  },
  {
    codigo: 'responsable_de_sucursal',
    nombre: 'Responsable',
    descripcion:
      'Operación de la sucursal más KPIs, psicotrópicos en stock, productos para devolver e historial de devoluciones.',
    permisos: [
      'dashboard.view',
      'kpis.mensuales',
      'estado.sucursal',
      'estado.descartar_cargadas_diferencia',
      'stock.psicotropicos',
      'sesiones.revocar',
      'inventario.diario',
      'inventario.ocasional',
      'inventario.stock_negativo',
      'inventario.lista',
      'inventario.diferencias_resumen',
      'vencimientos.nuevo',
      'vencimientos.lista',
      'vencimientos.por_vencer',
      'vencimientos.vencidos',
      'vencimientos.devoluciones',
    ],
  },
  {
    codigo: 'operador_sucursal',
    nombre: 'Operador de sucursal',
    descripcion: 'Operación diaria de inventario y vencimientos de su sucursal.',
    permisos: [
      'dashboard.view',
      'sesiones.revocar',
      'inventario.diario',
      'inventario.ocasional',
      'inventario.stock_negativo',
      'inventario.lista',
      'inventario.diferencias_resumen',
      'vencimientos.nuevo',
      'vencimientos.lista',
      'vencimientos.por_vencer',
    ],
  },
];

/** Permisos que le corresponden al rol según la definición de arriba. */
export function permisosDeRolPredeterminado(codigo: string): string[] {
  const rol = ROLES_PREDETERMINADOS.find((r) => r.codigo === codigo);
  if (!rol) return [];
  return rol.permisos ?? PERMISSIONS_CATALOG.map((p) => p.codigo);
}
