'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Si la ventana cumple la media query. Sirve para dibujar solo una de dos vistas (tabla o
 * cards) cuando la oculta sería cara: `hidden md:block` igual crea todos los nodos.
 * En el servidor devuelve `valorServidor`.
 */
export function useMediaQuery(query: string, valorServidor = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => valorServidor
  );
}
