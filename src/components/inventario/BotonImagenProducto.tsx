'use client';

import { Search } from 'lucide-react';

/**
 * Abre una búsqueda de imágenes del producto (código + nombre + presentación) en una ventana
 * chica, para confirmar visualmente qué se está contando. Lo usan la ficha de conteo y el
 * cartel de corrección de diferencias.
 */
export default function BotonImagenProducto({
  codigoBarras,
  descripcion,
  presentacion,
}: {
  codigoBarras?: string | null;
  descripcion?: string | null;
  presentacion?: string | null;
}) {
  return (
    <button
      type="button"
      title="Buscar imagen del producto"
      aria-label="Buscar imagen del producto"
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-blue-200 bg-white text-blue-600 hover:bg-blue-50"
      onClick={() => {
        const partes = [codigoBarras, descripcion, presentacion].filter(
          (p) => p != null && String(p).trim() !== ''
        );
        const q = encodeURIComponent(partes.join(' '));
        window.open(
          `https://www.google.com/search?tbm=isch&q=${q}`,
          'img_lookup',
          'width=720,height=600,menubar=no,toolbar=no,location=yes,status=no,scrollbars=yes,resizable=yes'
        );
      }}
    >
      <Search className="h-4 w-4" />
    </button>
  );
}
