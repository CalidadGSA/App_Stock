'use client';

import { useEffect, useState } from 'react';

export type VentanaVirtual = {
  /** Primera fila a dibujar (incluida). */
  inicio: number;
  /** Última fila a dibujar (excluida). */
  fin: number;
  /** Alto del espacio vacío antes de `inicio` y después de `fin`, en px. */
  rellenoArriba: number;
  rellenoAbajo: number;
};

/**
 * Filas de alto fijo que entran en el área scrolleable, más un margen arriba y abajo.
 * Con esto una tabla de cien mil filas dibuja solo unas decenas de `<tr>`.
 */
export function useVentanaVirtual(
  scrollEl: HTMLElement | null,
  cantFilas: number,
  alturaFila: number,
  margen = 10
): VentanaVirtual {
  const [vista, setVista] = useState({ scrollTop: 0, alto: 800 });

  useEffect(() => {
    if (!scrollEl) return;
    let frame = 0;
    const leer = () => {
      frame = 0;
      setVista((prev) =>
        prev.scrollTop === scrollEl.scrollTop && prev.alto === scrollEl.clientHeight
          ? prev
          : { scrollTop: scrollEl.scrollTop, alto: scrollEl.clientHeight }
      );
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(leer);
    };
    leer();
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(onScroll);
    observer.observe(scrollEl);
    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollEl]);

  const alto = Math.max(1, alturaFila);
  const inicio = Math.min(cantFilas, Math.max(0, Math.floor(vista.scrollTop / alto) - margen));
  const fin = Math.min(cantFilas, Math.ceil((vista.scrollTop + vista.alto) / alto) + margen);
  return {
    inicio,
    fin: Math.max(inicio, fin),
    rellenoArriba: inicio * alto,
    rellenoAbajo: Math.max(0, cantFilas - Math.max(inicio, fin)) * alto,
  };
}
