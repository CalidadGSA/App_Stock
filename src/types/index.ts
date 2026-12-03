// ============================================================
// TIPOS GLOBALES - GestionStock Farmacia
// ============================================================

import type { LineaAjusteProducto } from '@/lib/inventario/ajustes-producto-sucursal';

export type RolUsuario = 'superadmin' | 'admin' | 'operador_sucursal';
export type EstadoControl = 'en_progreso' | 'cerrado';
export type TipoControlInventario =
  | 'diario'
  | 'ocasional_sucursal'
  | 'ocasional_auditoria'
  | 'auditoria'
  | 'auditoria_integral'
  | 'laboratorio'
  | 'stock_negativo';

// ------------------------------------------------------------
// Entidades de la base de datos
// ------------------------------------------------------------

export interface Sucursal {
  id: string;
  nombre: string;
  codigo_interno: string;
  ubicacion: string | null;
  activa: boolean;
  created_at: string;
}

export interface Usuario {
  id: string;
  nombre: string;
  email: string;
  rol: RolUsuario;
  activo: boolean;
  created_at: string;
}

export interface ProductoCache {
  id: string;
  producto_id_sistema: string;
  codigo_barras: string | null;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
}

export interface ProductoLegacy {
  producto_id_sistema: string;
  codigo_barras: string | null;
  /** Troquel del medicamento (ficha PLEX / medicamentos). */
  troquel?: number | string | null;
  codigos_secundarios?: string[];
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  /** Stock del sistema en unidades totales (cajas*unidades_por_caja + unidades_sueltas) */
  stock_sistema: number;
  /** Stock del sistema expresado en cajas (si se conoce) */
  stock_cajas?: number;
  /** Stock del sistema expresado en unidades sueltas (si se conoce) */
  stock_unidades?: number;
  /** Unidades por caja según ficha de producto/stock (si se conoce) */
  unidades_por_caja?: number;
  /** Si el producto admite venta por unidades sueltas (1) o no (0). Base externa: tinyint. */
  fraccionable?: number;
  /** Si requiere cadena de frío (medicamentos.refrigeracion = 'S'). */
  refrigerado?: boolean;
  /** Ubicación física droguería (base_productos_drogueria). */
  sector?: number | null;
  modulo?: string | null;
  fila?: number | null;
  posicion?: number | null;
}

// ------------------------------------------------------------
// Controles de Inventario
// ------------------------------------------------------------

export interface ControlInventario {
  id: string;
  sucursal_id: string;
  usuario_id: string;
  fecha_inicio: string;
  fecha_fin: string | null;
  estado: EstadoControl;
  /** Origen del control: 'Sucursal' (operador) o 'Auditoria' (admin). */
  origen?: string | null;
  /** Tipo explícito del control para distinguir diarios, auditorías y ocasionales por origen. */
  tipo?: TipoControlInventario | null;
  /** Categoría macro del inventario: FARMA / BIENESTAR / PSICOTROPICOS */
  categoria_macro?: 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS' | null;
  descripcion: string | null;
  /** Motivo predefinido del inventario ocasional (migración 050). */
  motivo?: string | null;
  created_at: string;
  updated_at: string;
  sucursales?: Pick<Sucursal, 'nombre' | 'codigo_interno'>;
  usuarios?: Pick<Usuario, 'nombre'>;
}

export interface ControlInventarioDetalle {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string | null;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  /** Ubicación física droguería (snapshot al precargar / enriquecer). */
  sector?: number | null;
  modulo?: string | null;
  fila?: number | null;
  posicion?: number | null;
  stock_sistema: number;
  stock_sist_cajas?: number | null;
  stock_sist_unidades?: number | null;
   /** Cantidad contada en cajas (si se registró en cajas/unidades) */
  stock_real_cajas?: number | null;
  /** Cantidad contada en unidades sueltas (si se registró en cajas/unidades) */
  stock_real_unidades?: number | null;
  /** Total contado en unidades (cajas*unidades_por_caja + unidades_sueltas) */
  stock_real: number;
  /** Diferencia que marcó la sucursal al ajustar (solo auditoría, enriquecido por API). */
  diferencia_sucursal_cajas?: number | null;
  diferencia_sucursal_unidades?: number | null;
  /** Operador que contó la línea de sucursal ajustada (solo auditoría, enriquecido por API). */
  diferencia_sucursal_operador?: string | null;
  /** Marcado manual como revisado en pantalla de recuento */
  verificado?: number | null;
  diferencia: number;
  fecha_registro: string;
  /** Última corrección de la línea (migración 049); la fecha de conteo sigue en fecha_registro. */
  editado_por?: number | null;
  editado_at?: string | null;
  /** Nombre de quien la corrigió (enriquecido por API). */
  editado_por_nombre?: string | null;
  /** Producto refrigerado según padrón (enriquecido por GET /api/inventario/[id]). */
  refrigerado?: boolean;
  /** Último ajuste exportado del producto en la sucursal (GET /api/inventario/[id]?ultimo_ajuste=1). */
  ultimo_ajuste?: LineaAjusteProducto | null;
}

// ------------------------------------------------------------
// Controles de Vencimientos
// ------------------------------------------------------------

export interface ControlVencimiento {
  id: string;
  sucursal_id: string;
  usuario_id: string;
  fecha_inicio: string;
  fecha_fin: string | null;
  estado: EstadoControl;
  observaciones: string | null;
  created_at: string;
  updated_at: string;
  /** Categoría macro del control de vencimientos: FARMA / BIENESTAR / PSICOTROPICOS */
  categoria_macro?: 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS' | null;
  sucursales?: Pick<Sucursal, 'nombre' | 'codigo_interno'>;
  usuarios?: Pick<Usuario, 'nombre'>;
}

export interface ControlVencimientoDetalle {
  id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string | null;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  fecha_vencimiento: string;
  /** Cajas (envases cerrados). */
  cantidad: number;
  /** Unidades sueltas (solo fraccionables; migración 038). */
  cantidad_unidades?: number;
  fecha_registro: string;
  /** 1 = línea anulada (error de carga), no lista operativa */
  eliminado?: number;
}

// ------------------------------------------------------------
// Dashboard
// ------------------------------------------------------------

export interface DashboardStats {
  rol: RolUsuario;
  inventarios_total: number;
  inventarios_mes: number;
  items_con_diferencia: number;
  controles_vencimientos_total: number;
  /** Líneas en ventana de devolución (misma regla que /vencimientos/para-devolver). */
  productos_para_devolver: number;
  productos_por_vencer_30: number;
  productos_por_vencer_60: number;
  productos_por_vencer_90: number;
  inventario_base_por_sucursal?: Array<{
    sucursal_id: number;
    sucursal_nombre: string;
    inventariados: number;
    pendientes: number;
    total: number;
    porcentaje: number;
    /** true cuando el trimestre de padrón (FARMA/BIENESTAR/PSICO) está al 100%. */
    trimestre_padron_completo?: boolean;
    por_macro?: Array<{
      macro: 'FARMA' | 'BIENESTAR' | 'PSICOTROPICOS';
      inventariados: number;
      pendientes: number;
      total: number;
      porcentaje: number;
    }>;
  }>;
  ultimos_inventarios: Pick<
    ControlInventario,
    'id' | 'fecha_inicio' | 'estado' | 'descripcion' | 'motivo' | 'categoria_macro' | 'sucursales'
  >[];
  ultimos_vencimientos: Pick<ControlVencimiento, 'id' | 'fecha_inicio' | 'estado' | 'observaciones' | 'categoria_macro' | 'sucursales'>[];
}

// ------------------------------------------------------------
// Sesión de sucursal
// ------------------------------------------------------------

export interface SucursalSession {
  sucursal_id: string;
  nombre: string;
  codigo_interno: string;
}

// ------------------------------------------------------------
// Respuestas de API
// ------------------------------------------------------------

export interface ApiResponse<T = unknown> {
  data?: T;
  error?: string;
}
