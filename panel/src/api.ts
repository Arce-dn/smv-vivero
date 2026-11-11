import type { LecturaPanel, MensajeWs, UmbralPanel } from './logica';

export interface Catalogo {
  zonas: string[];
  variables: { codigo: string; nombre: string; unidad: string; min: number; max: number }[];
}

async function pedir<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((cuerpo as { error?: string }).error ?? `Error ${r.status}`);
  return cuerpo as T;
}

export const api = {
  catalogo: () => pedir<Catalogo>('/api/catalogo'),
  estado: () => pedir<{ lecturas: LecturaPanel[]; umbrales: UmbralPanel[] }>('/api/estado'),
  historial: (zona: string, variable: string, limite = 10) =>
    pedir<LecturaPanel[]>(
      `/api/lecturas?zona=${encodeURIComponent(zona)}&variable=${encodeURIComponent(variable)}&limite=${limite}`,
    ),
  guardarUmbral: (zona: string, variable: string, minimo: number, maximo: number) =>
    pedir<UmbralPanel>(`/api/umbrales/${encodeURIComponent(zona)}/${encodeURIComponent(variable)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minimo, maximo }),
    }),
};

/** Conexión WebSocket con reconexión automática (CA-03.4). */
export function conectarEnVivo(
  alMensaje: (m: MensajeWs) => void,
  alCambiarConexion: (conectado: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let cerrado = false;
  let espera = 1000;

  const abrir = () => {
    const protocolo = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${protocolo}://${location.host}/ws`);
    ws.onopen = () => {
      espera = 1000;
      alCambiarConexion(true);
    };
    ws.onmessage = (e) => {
      try {
        alMensaje(JSON.parse(e.data as string) as MensajeWs);
      } catch {
        /* mensaje ignorado */
      }
    };
    ws.onclose = () => {
      alCambiarConexion(false);
      if (!cerrado) {
        setTimeout(abrir, espera);
        espera = Math.min(espera * 2, 10_000);
      }
    };
  };
  abrir();
  return () => {
    cerrado = true;
    ws?.close();
  };
}
