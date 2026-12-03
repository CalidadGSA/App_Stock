/**
 * Quién ve un bloque o una pregunta frecuente, además del permiso de la pantalla: `permission`
 * exige ese permiso (p. ej. una acción dentro de la pantalla) y `soloAdmin`, un perfil que puede
 * elegir sucursal (admin o superadmin). Se filtra en el servidor: lo que no corresponde no llega.
 */
export interface ManualVisibilidad {
  permission?: string;
  soloAdmin?: boolean;
}

export type ManualBlock = ManualVisibilidad &
  (
    | { type: 'paragraph'; text: string }
    | { type: 'list'; items: string[]; ordered?: boolean }
    | { type: 'steps'; steps: { title: string; text: string }[] }
    | {
        type: 'callout';
        title: string;
        text: string;
        variant?: 'info' | 'warning' | 'tip';
      }
    | { type: 'faq'; items: ({ q: string; a: string } & ManualVisibilidad)[] }
  );

export interface ManualPageDef {
  id: string;
  label: string;
  eyebrow: string;
  title: string;
  blocks: ManualBlock[];
  /** Portada especial (sin chrome de página). */
  isCover?: boolean;
}

export interface ManualCoverMeta {
  rolLabel: string;
  edition: string;
  modules: string[];
}
