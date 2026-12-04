import type {
  ActuadorPanel,
  AlertaPanel,
  ComandoPanel,
  DatosIniciales,
  LecturaPanel,
  MensajeWs,
  UmbralPanel,
} from './logica';

export interface Catalogo {
  zonas: string[];
  variables: { codigo: string; nombre: string; unidad: string; min: number; max: number }[];
}

export interface SesionOperador {
  token: string;
  nombre: string;
  inicio: string;
  expira: string;
}

export interface Salud {
  estado: string;
  version: string;
  broker: 'conectado' | 'desconectado';
  lecturasAlmacenadas: number;
  alertasAbiertas: number;
  paradaEmergencia: boolean;
  ingesta: { recibidas: number; persistidas: number; duplicadas: number; descartadas: number };
}

export interface Correo {
  id: number;
  para: string;
  asunto: string;
  cuerpo: string;
  fecha: string;
  evento: 'creada' | 'resuelta';
  severidad: 'advertencia' | 'critica';
  zona: string;
  alertaId: number;
}

export interface NotificacionPanel {
  id: number;
  alertaId: number;
  consumidor: string;
  canal: string;
  destino: string;
  evento: 'creada' | 'resuelta';
  estado: 'entregada' | 'fallida';
  intentos: number;
  detalle: string | null;
  ts: string;
}

export interface ConsumidorPanel {
  id: string;
  nombre: string;
  canal: 'websocket' | 'webhook' | 'correo';
  destino: string;
  activo: boolean;
}

export interface ReglaPanel {
  id: string;
  zona: string;
  variable: string;
  condicion: 'alto' | 'bajo';
  actuador: string;
  duracionS: number;
  apagarAlNormalizar: boolean;
  activa: boolean;
}

export interface EntradaAuditoria {
  id: number;
  ts: string;
  operador: string | null;
  ip: string;
  accion: string;
  resultado: number;
  detalle: string | null;
}

const CLAVE_SESION = 'smv.sesionOperador';

/** La sesión (token con vencimiento) vive solo mientras la pestaña está abierta; la clave nunca se guarda. */
export function sesionGuardada(): SesionOperador | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(CLAVE_SESION) ?? 'null') as SesionOperador | null;
    if (s && Date.parse(s.expira) > Date.now()) return s;
  } catch {
    /* sin almacenamiento */
  }
  return null;
}

function guardarSesion(s: SesionOperador | null): void {
  try {
    if (s) sessionStorage.setItem(CLAVE_SESION, JSON.stringify(s));
    else sessionStorage.removeItem(CLAVE_SESION);
  } catch {
    /* sin almacenamiento */
  }
}

export class ErrorApi extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly cuerpo: unknown,
  ) {
    super(message);
  }
}

/** Avisos de sesión vencida o rechazada (los escucha la aplicación para pedir la clave de nuevo). */
const oyentes401 = new Set<() => void>();
export function alRechazarSesion(fn: () => void): () => void {
  oyentes401.add(fn);
  return () => oyentes401.delete(fn);
}

async function pedir<T>(url: string, init?: RequestInit, sinSesion = false): Promise<T> {
  const headers: Record<string, string> = { ...(init?.headers as Record<string, string>) };
  const s = sesionGuardada();
  if (s && !sinSesion) headers.Authorization = `Bearer ${s.token}`;
  const r = await fetch(url, { ...init, headers });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && !sinSesion) {
      guardarSesion(null);
      oyentes401.forEach((f) => f());
    }
    const c = cuerpo as { error?: string; motivo?: string };
    throw new ErrorApi(c.error ?? c.motivo ?? `Error ${r.status}`, r.status, cuerpo);
  }
  return cuerpo as T;
}

const enviar = <T>(metodo: string, url: string, cuerpo: unknown, sinSesion = false) =>
  pedir<T>(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) }, sinSesion);

export const api = {
  catalogo: () => pedir<Catalogo>('/api/catalogo'),
  salud: () => pedir<Salud>('/api/salud'),
  sesion: () => pedir<{ requiereClave: boolean; sesion: Omit<SesionOperador, 'token'> | null }>('/api/sesion'),
  async iniciarSesion(nombre: string, clave: string): Promise<SesionOperador> {
    const s = await enviar<SesionOperador>('POST', '/api/sesion', { nombre, clave }, true);
    guardarSesion(s);
    return s;
  },
  async cerrarSesion(): Promise<void> {
    try {
      await pedir('/api/sesion', { method: 'DELETE' });
    } finally {
      guardarSesion(null);
    }
  },
  estado: () => pedir<DatosIniciales>('/api/estado'),
  comandos: (limite = 30) => pedir<ComandoPanel[]>(`/api/comandos?limite=${limite}`),
  alertas: (abiertas: boolean, limite = 100) =>
    pedir<AlertaPanel[]>(abiertas ? '/api/alertas?estado=abiertas' : `/api/alertas?limite=${limite}`),
  historial: (zona: string, variable: string, limite = 10) =>
    pedir<LecturaPanel[]>(
      `/api/lecturas?zona=${encodeURIComponent(zona)}&variable=${encodeURIComponent(variable)}&limite=${limite}`,
    ),
  guardarUmbral: (zona: string, variable: string, minimo: number, maximo: number, histeresis?: number) =>
    enviar<UmbralPanel>('PUT', `/api/umbrales/${encodeURIComponent(zona)}/${encodeURIComponent(variable)}`, {
      minimo,
      maximo,
      histeresis,
    }),
  reconocerAlerta: (id: number) => enviar<AlertaPanel>('POST', `/api/alertas/${id}/reconocer`, {}),
  cambiarModo: (id: string, modo: 'automatico' | 'manual') =>
    enviar<ActuadorPanel>('PUT', `/api/actuadores/${encodeURIComponent(id)}/modo`, { modo }),
  ordenar: (id: string, accion: 'ON' | 'OFF', duracion_s?: number) =>
    enviar<ComandoPanel>('POST', `/api/actuadores/${encodeURIComponent(id)}/comando`, { accion, duracion_s }),
  parada: (activa: boolean) => enviar<{ activa: boolean }>('POST', '/api/parada', { activa }),
  reglas: () => pedir<ReglaPanel[]>('/api/reglas-accion'),
  actualizarRegla: (id: string, datos: Partial<Pick<ReglaPanel, 'activa' | 'duracionS'>>) =>
    enviar<ReglaPanel>('PUT', `/api/reglas-accion/${encodeURIComponent(id)}`, datos),
  buzon: () => pedir<Correo[]>('/api/buzon'),
  notificaciones: (limite = 100) => pedir<NotificacionPanel[]>(`/api/notificaciones?limite=${limite}`),
  consumidores: () => pedir<ConsumidorPanel[]>('/api/consumidores'),
  actualizarConsumidor: (id: string, datos: Partial<ConsumidorPanel>) =>
    enviar<ConsumidorPanel>('PUT', `/api/consumidores/${encodeURIComponent(id)}`, datos),
  auditoria: (limite = 200) => pedir<EntradaAuditoria[]>(`/api/auditoria?limite=${limite}`),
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
