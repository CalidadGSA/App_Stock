'use client';

import { useState } from 'react';
import {
  COLUMNA_CENTRALIZADO,
  COMPRA_TODAS,
  codigosCompraExclusiva,
  normalizarColumnaCompra,
  type DrogueriaCompra,
} from '@/lib/padron/compra-droguerias';

const CLASE_SELECT =
  'w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-gray-100 disabled:text-gray-500';

/**
 * Campo de `centralizado` (S / N) o `compra_exclusiva` (todas o algunas droguerías) del padrón.
 * Sin la lista de droguerías (no cargó), `compra_exclusiva` cae a texto libre y valida la base.
 */
export default function PadronCampoCompra({
  columna,
  valor,
  droguerias,
  disabled,
  ocultarAvisoInvalido,
  onChange,
}: {
  columna: string;
  valor: string;
  droguerias: DrogueriaCompra[] | null;
  disabled?: boolean;
  /** No mostrar «el valor guardado no es válido» (cuando el motivo ya se ve en otro lado). */
  ocultarAvisoInvalido?: boolean;
  onChange: (nuevo: string) => void;
}) {
  // «Solo en estas droguerías» elegido sin ninguna casilla tildada todavía. No hay forma de
  // guardar «ninguna» (vacío = TODAS), así que el valor sigue en TODAS hasta que se tilde una.
  const [soloSinElegir, setSoloSinElegir] = useState(false);

  if (columna.toLowerCase() === COLUMNA_CENTRALIZADO) {
    const actual = String(valor ?? '').trim().toUpperCase() === 'N' ? 'N' : 'S';
    return (
      <select
        value={actual}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={CLASE_SELECT}
      >
        <option value="S">S · Se compra por la app de Abastecimiento</option>
        <option value="N">N · No se compra por la app</option>
      </select>
    );
  }

  if (!droguerias || droguerias.length === 0) {
    return (
      <input
        type="text"
        disabled={disabled}
        value={valor}
        placeholder="TODAS o códigos separados por coma"
        onChange={(e) => onChange(e.target.value)}
        className={CLASE_SELECT}
      />
    );
  }

  // Lo guardado puede venir sin normalizar (cargado antes de la validación) o con un código que
  // ya no existe: se muestra el aviso y, al tocar una casilla, queda solo lo válido.
  const norm = normalizarColumnaCompra('compra_exclusiva', valor, droguerias);
  const elegidos = norm?.ok ? codigosCompraExclusiva(norm.valor) : codigosCompraExclusiva(valor);
  const todas = elegidos.length === 0 && !soloSinElegir;
  const faltaElegir = elegidos.length === 0 && soloSinElegir;

  function alternar(codigo: string) {
    const validos = elegidos.filter((c) => droguerias!.some((d) => d.codigo === c));
    const next = validos.includes(codigo)
      ? validos.filter((c) => c !== codigo)
      : [...validos, codigo];
    // El orden no importa para Abastecimiento; se guarda en el orden de la lista.
    const ordenados = droguerias!.map((d) => d.codigo).filter((c) => next.includes(c));
    // Al destildar la última se queda en «Solo en estas» esperando otra (guarda TODAS mientras).
    setSoloSinElegir(ordenados.length === 0);
    onChange(ordenados.length === 0 ? COMPRA_TODAS : ordenados.join(','));
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-input px-2 py-1.5">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          disabled={disabled}
          checked={todas}
          onChange={() => {
            setSoloSinElegir(false);
            onChange(COMPRA_TODAS);
          }}
        />
        Todas las droguerías
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          disabled={disabled}
          checked={!todas}
          onChange={() => {
            if (todas) setSoloSinElegir(true);
          }}
        />
        Solo en estas droguerías:
      </label>
      <div className="ml-6 flex flex-wrap gap-x-3 gap-y-1">
        {droguerias.map((d) => (
          <label
            key={d.codigo}
            className={`flex items-center gap-1 text-sm ${todas ? 'text-gray-400' : 'text-gray-800'}`}
            title={d.alias.length > 0 ? `También: ${d.alias.join(', ')}` : undefined}
          >
            <input
              type="checkbox"
              disabled={disabled}
              checked={elegidos.includes(d.codigo)}
              onChange={() => alternar(d.codigo)}
            />
            {d.nombre}
          </label>
        ))}
      </div>
      {faltaElegir && (
        <p className="text-xs text-amber-700">
          Tildá al menos una droguería. Si no elegís ninguna, queda en «Todas las droguerías».
        </p>
      )}
      {!todas && !faltaElegir && (
        <p className="text-xs text-gray-500">
          Si ninguna de las elegidas tiene stock, no se pide en otra.
        </p>
      )}
      {norm && !norm.ok && !ocultarAvisoInvalido && (
        <p className="text-xs text-red-600">
          El valor guardado («{valor}») no es válido: {norm.error}
        </p>
      )}
    </div>
  );
}
