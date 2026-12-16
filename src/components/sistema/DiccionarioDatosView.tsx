'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { BookOpenText, ChevronDown, ChevronRight, Database, Search } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import {
  CRITERIOS_COMUNES,
  DESCRIPCION_BASE,
  DICCIONARIO_DATOS,
  type BaseDatos,
  type EntradaDiccionario,
} from '@/lib/sistema/diccionario-datos';
import { normalizarTextoBusqueda } from '@/lib/text-normalize';

const COLOR_BASE: Record<BaseDatos, string> = {
  gestionstock: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200',
  onze_center: 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-200',
  plexdr: 'bg-violet-100 text-violet-800 dark:bg-violet-950/50 dark:text-violet-200',
  Abastecimiento: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-200',
};

function BadgeBase({ base }: { base: BaseDatos }) {
  return (
    <span
      title={DESCRIPCION_BASE[base]}
      className={`inline-flex cursor-help items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${COLOR_BASE[base]}`}
    >
      <Database className="h-3 w-3" />
      {base}
    </span>
  );
}

function textoBuscable(e: EntradaDiccionario): string {
  return normalizarTextoBusqueda(
    [e.pantalla, e.indicador, e.definicion, e.tablas.join(' '), e.bases.join(' '), e.query, e.codigo].join(' ')
  );
}

function Entrada({ e, abierta, onAlternar }: { e: EntradaDiccionario; abierta: boolean; onAlternar: () => void }) {
  return (
    <li className="rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
      <button
        type="button"
        onClick={onAlternar}
        aria-expanded={abierta}
        className="flex w-full items-start gap-2 px-4 py-3 text-left hover:bg-gray-50 dark:hover:bg-gray-800/50"
      >
        {abierta ? (
          <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
        ) : (
          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-gray-900 dark:text-gray-100">{e.indicador}</span>
          <span className="mt-0.5 block text-sm text-gray-600 dark:text-gray-400">{e.definicion}</span>
          <span className="mt-1.5 flex flex-wrap gap-1">
            {e.bases.map((b) => (
              <BadgeBase key={b} base={b} />
            ))}
          </span>
        </span>
      </button>
      {abierta && (
        <div className="flex flex-col gap-3 border-t border-gray-100 px-4 py-3 text-sm dark:border-gray-800">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Tablas</p>
            <ul className="mt-1 list-inside list-disc text-gray-700 dark:text-gray-300">
              {e.tablas.map((t) => (
                <li key={t} className="font-mono text-xs">
                  {t}
                </li>
              ))}
            </ul>
          </div>
          {e.criterios && e.criterios.length > 0 && (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Criterios que aplica</p>
              <ul className="mt-1 flex flex-wrap gap-1">
                {e.criterios.map((c) => (
                  <li key={c}>
                    <a
                      href={`#criterio-${c}`}
                      className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300"
                    >
                      {c}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Consulta</p>
            <pre className="mt-1 overflow-x-auto rounded-md bg-gray-900 p-3 text-[12px] leading-relaxed text-gray-100">
              {e.query}
            </pre>
          </div>
          <p className="text-xs text-gray-500">
            Código: <span className="font-mono">{e.codigo}</span>
          </p>
        </div>
      )}
    </li>
  );
}

export default function DiccionarioDatosView() {
  const [busqueda, setBusqueda] = useState('');
  const [base, setBase] = useState<BaseDatos | ''>('');
  const [abiertas, setAbiertas] = useState<Set<string>>(() => new Set());

  const indice = useMemo(() => new Map(DICCIONARIO_DATOS.map((e) => [e.id, textoBuscable(e)])), []);

  const filtradas = useMemo(() => {
    const term = normalizarTextoBusqueda(busqueda).trim();
    return DICCIONARIO_DATOS.filter(
      (e) => (!base || e.bases.includes(base)) && (!term || (indice.get(e.id) ?? '').includes(term))
    );
  }, [busqueda, base, indice]);

  const porPantalla = useMemo(() => {
    const m = new Map<string, EntradaDiccionario[]>();
    for (const e of filtradas) m.set(e.pantalla, [...(m.get(e.pantalla) ?? []), e]);
    return [...m];
  }, [filtradas]);

  function alternar(id: string) {
    setAbiertas((prev) => {
      const sig = new Set(prev);
      if (sig.has(id)) sig.delete(id);
      else sig.add(id);
      return sig;
    });
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 sm:gap-6">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
          <BookOpenText className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">Diccionario de datos</h1>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            De dónde sale cada indicador de los informes y KPIs: definición, base, tablas y consulta.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar indicador, tabla o pantalla…"
            className="h-9 w-full rounded-md border border-gray-300 bg-white pl-8 pr-2 text-sm shadow-sm outline-none ring-blue-500 focus:ring-2 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
          />
        </label>
        <select
          value={base}
          onChange={(e) => setBase(e.target.value as BaseDatos | '')}
          className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm shadow-sm dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
          aria-label="Filtrar por base de datos"
        >
          <option value="">Todas las bases</option>
          {(Object.keys(DESCRIPCION_BASE) as BaseDatos[]).map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() =>
            setAbiertas((prev) => (prev.size > 0 ? new Set() : new Set(filtradas.map((e) => e.id))))
          }
          className="h-9 rounded-md border border-gray-300 px-3 text-sm hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800"
        >
          {abiertas.size > 0 ? 'Cerrar todo' : 'Abrir todo'}
        </button>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-2 p-4">
          <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">Bases de datos</p>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(Object.entries(DESCRIPCION_BASE) as Array<[BaseDatos, string]>).map(([b, d]) => (
              <li key={b} className="flex items-start gap-2 text-sm text-gray-600 dark:text-gray-400">
                <BadgeBase base={b} />
                <span>{d}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {porPantalla.length === 0 ? (
        <p className="rounded-lg bg-gray-50 px-4 py-6 text-center text-sm text-gray-600 dark:bg-gray-900 dark:text-gray-400">
          No hay indicadores que coincidan con la búsqueda.
        </p>
      ) : (
        porPantalla.map(([pantalla, entradas]) => (
          <section key={pantalla} className="flex flex-col gap-2">
            <h2 className="flex items-baseline gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
              {pantalla}
              <Link href={entradas[0]!.ruta} className="text-xs font-normal text-blue-700 hover:underline dark:text-blue-300">
                {entradas[0]!.ruta}
              </Link>
            </h2>
            <ul className="flex flex-col gap-2">
              {entradas.map((e) => (
                <Entrada key={e.id} e={e} abierta={abiertas.has(e.id)} onAlternar={() => alternar(e.id)} />
              ))}
            </ul>
          </section>
        ))
      )}

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">Criterios comunes</h2>
        <ul className="flex flex-col gap-2">
          {CRITERIOS_COMUNES.map((c) => (
            <li
              key={c.titulo}
              id={`criterio-${c.titulo}`}
              className="scroll-mt-20 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm dark:border-gray-800 dark:bg-gray-900"
            >
              <p className="font-medium text-gray-900 dark:text-gray-100">{c.titulo}</p>
              <p className="mt-0.5 text-gray-600 dark:text-gray-400">{c.detalle}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
