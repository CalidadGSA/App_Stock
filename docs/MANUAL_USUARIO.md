# Manual de usuario - GestionStock Farmacia

El manual vive en la aplicación: **General → Manual de usuario** (`/manual`). Desde ahí también se
descarga en PDF.

Cada operador ve solo las pantallas que su rol tiene habilitadas (las mismas del menú) y, dentro de
cada una, solo las acciones para las que tiene permiso. El manual se arma en el servidor, así que el
contenido de las pantallas sin permiso no llega al navegador.

## Para editarlo

- Contenido: `src/lib/manual/content-map.ts`. Cada entrada de `MANUAL_NAV_CONTENT` corresponde a un
  ítem del menú (`id` de `src/lib/navigation/app-nav.ts`) y se muestra solo si el operador puede ver
  ese ítem. Las opciones de la sección Sistema del menú están en `MANUAL_SISTEMA_PAGES`.
- Un bloque (o una pregunta frecuente) que describe una acción con permiso propio lleva
  `permission: '<codigo>'`; uno que es solo para perfiles que eligen sucursal, `soloAdmin: true`.
- Armado y filtro: `src/lib/manual/build-manual.ts`.
- Al agregar una pantalla al menú, agregá su entrada en el manual: sin entrada, la pantalla no aparece.
