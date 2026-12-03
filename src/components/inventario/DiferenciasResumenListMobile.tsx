'use client';

import { BadgeExcluidaMetricas } from '@/components/inventario/ExclusionDiferencias';
import Link from 'next/link';
import { ExternalLink, Lock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { ListStatPill } from '@/components/list/ListStatPill';
import { formatDateTime, formatMoneda } from '@/lib/utils';
import { etiquetaTipoControlInventario, inferirTipoControlInventario } from '@/lib/inventario/tipo-control';
import {
  ETIQUETA_ESTADO_AJUSTE,
  VARIANTE_BADGE_ESTADO_AJUSTE,
  estadoAjusteDiferencia,
} from '@/lib/inventario/estado-ajuste-diferencia';

export interface DiferenciaResumenMobile {
  detalle_id: string;
  control_id: string;
  producto_id_sistema: string;
  codigo_barras: string;
  descripcion: string;
  presentacion: string | null;
  laboratorio: string | null;
  operador: string;
  fecha_control: string;
  control_tipo: string | null;
  control_descripcion: string | null;
  stockSistCajas?: number;
  stockSistUnidades?: number;
  stockRealCajas?: number;
  stockRealUnidades?: number;
  diffCajas: number;
  diffUnidades: number;
  precio?: number | null;
  monto?: number | null;
  ajustado?: boolean;
  excluida_metricas?: boolean;
  excluida_motivo?: string | null;
  periodo_ajustado?: boolean;
  operador_original?: string;
  editado_at?: string | null;
}

function etiquetaControl(r: DiferenciaResumenMobile): string {
  if (r.control_descripcion?.trim()) return r.control_descripcion.trim();
  if (r.control_tipo) {
    return etiquetaTipoControlInventario(
      inferirTipoControlInventario({ tipo: r.control_tipo })
    );
  }
  return `Control ${r.control_id.slice(0, 8)}…`;
}

export default function DiferenciasResumenListMobile({
  items,
}: {
  items: DiferenciaResumenMobile[];
}) {
  return (
    <div className="divide-y divide-gray-200 dark:divide-gray-800">
      {items.map((r) => (
        <article
          key={`${r.detalle_id}-${r.control_id}`}
          className="border-l-4 border-blue-400/70 bg-white px-3 py-3 dark:bg-slate-900"
        >
          <div className="flex items-start justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{r.descripcion}</h3>
          {r.excluida_metricas && <BadgeExcluidaMetricas motivo={r.excluida_motivo ?? null} />}
            <Badge variant={VARIANTE_BADGE_ESTADO_AJUSTE[estadoAjusteDiferencia(r)]}>
              {ETIQUETA_ESTADO_AJUSTE[estadoAjusteDiferencia(r)]}
            </Badge>
          </div>
          {estadoAjusteDiferencia(r) === 'sin_diferencia' && r.periodo_ajustado && (
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-gray-500">
              <Lock className="h-3 w-3" />
              Período ajustado: ya no se puede modificar
            </p>
          )}
          <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
            {r.presentacion} · {r.laboratorio}
          </p>
          <p className="mt-1 text-[11px] text-gray-500">ID {r.producto_id_sistema}</p>
          <p className="mt-1 font-mono text-[11px] text-gray-600 dark:text-gray-400">{r.codigo_barras}</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <ListStatPill
              label="Stock sist."
              value={`${r.stockSistCajas ?? 0} / ${r.stockSistUnidades ?? 0}`}
            />
            <ListStatPill
              label="Stock real"
              value={`${r.stockRealCajas ?? 0} / ${r.stockRealUnidades ?? 0}`}
            />
            <ListStatPill
              label="Dif. cajas"
              value={`${r.diffCajas > 0 ? '+' : ''}${r.diffCajas.toFixed(0)}`}
              emphasize
            />
            <ListStatPill
              label="Dif. unid."
              value={`${r.diffUnidades > 0 ? '+' : ''}${r.diffUnidades.toFixed(0)}`}
              emphasize
            />
          </div>
          <p
            className={`mt-2 text-xs font-medium ${
              r.monto == null
                ? 'text-gray-400'
                : r.monto < 0
                  ? 'text-red-600'
                  : r.monto > 0
                    ? 'text-green-600'
                    : 'text-gray-700'
            }`}
          >
            <span className="font-medium text-gray-500">Monto:</span>{' '}
            {r.monto != null ? formatMoneda(r.monto) : '—'}
          </p>
          <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
            <span className="font-medium text-gray-500">Control:</span> {etiquetaControl(r)}
          </p>
          {r.fecha_control ? (
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
              <span className="font-medium text-gray-500">Fecha:</span>{' '}
              {formatDateTime(r.fecha_control)}
            </p>
          ) : null}
          {r.operador ? (
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
              <span className="font-medium text-gray-500">Operador:</span> {r.operador}
            </p>
          ) : null}
          {r.editado_at ? (
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
              <span className="font-medium text-gray-500">Editado:</span> {formatDateTime(r.editado_at)}
              {r.operador_original && r.operador_original !== r.operador ? ` · contó ${r.operador_original}` : ''}
            </p>
          ) : null}
          <Link
            href={`/inventario/${r.control_id}`}
            className="mt-3 inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:border-gray-700 dark:text-blue-400 dark:hover:bg-blue-950"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Ver control
          </Link>
        </article>
      ))}
    </div>
  );
}
