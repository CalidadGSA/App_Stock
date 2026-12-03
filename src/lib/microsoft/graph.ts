/**
 * Cliente mínimo de Microsoft Graph (Microsoft 365 de la empresa) con credenciales de aplicación.
 *
 * Requiere un registro de aplicación en Entra ID (Azure AD) con permisos de **aplicación**
 * (no delegados) y consentimiento del administrador:
 *  - `Sites.Selected` (con acceso de escritura al sitio de auditorías) o `Sites.ReadWrite.All`.
 *  - `Mail.Send`, idealmente limitado al buzón remitente con una Application Access Policy.
 *
 * Variables: `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`.
 */

const GRAPH = 'https://graph.microsoft.com/v1.0';

type Token = { valor: string; vence: number };
let cacheToken: Token | null = null;

export class ErrorGraph extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

function env(nombre: string): string {
  return String(process.env[nombre] ?? '').trim();
}

export function graphConfigurado(): boolean {
  return Boolean(env('MS_TENANT_ID') && env('MS_CLIENT_ID') && env('MS_CLIENT_SECRET'));
}

async function token(): Promise<string> {
  if (cacheToken && cacheToken.vence > Date.now() + 60_000) return cacheToken.valor;

  const res = await fetch(`https://login.microsoftonline.com/${env('MS_TENANT_ID')}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('MS_CLIENT_ID'),
      client_secret: env('MS_CLIENT_SECRET'),
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new ErrorGraph(`No se pudo autenticar con Microsoft: ${json.error_description ?? res.status}`, res.status);
  }
  cacheToken = { valor: json.access_token, vence: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return cacheToken.valor;
}

/**
 * Llama a Graph. `ruta` es relativa a `/v1.0` (o una URL absoluta). Reintenta una vez si Microsoft
 * pide esperar (429/503). Devuelve el JSON, o `null` si la respuesta no tiene cuerpo.
 */
export async function graph<T = unknown>(
  ruta: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<T> {
  const url = ruta.startsWith('http') ? ruta : `${GRAPH}${ruta}`;
  const esBinario = init.body instanceof Uint8Array || init.body instanceof ArrayBuffer;

  for (let intento = 0; ; intento += 1) {
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${await token()}`,
        ...(init.body !== undefined && !esBinario ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      body:
        init.body === undefined
          ? undefined
          : esBinario
            ? (init.body as BodyInit)
            : JSON.stringify(init.body),
    });

    if ((res.status === 429 || res.status === 503) && intento === 0) {
      const espera = Math.min(Number(res.headers.get('Retry-After') ?? 2), 10) * 1000;
      await new Promise((r) => setTimeout(r, espera));
      continue;
    }

    const texto = await res.text();
    if (!res.ok) {
      let mensaje = texto;
      try {
        mensaje = (JSON.parse(texto) as { error?: { message?: string } }).error?.message ?? texto;
      } catch {
        /* no era JSON */
      }
      throw new ErrorGraph(mensaje || `Error ${res.status} de Microsoft Graph`, res.status);
    }
    return (texto ? JSON.parse(texto) : null) as T;
  }
}
