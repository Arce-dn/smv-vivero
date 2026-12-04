/** Utilidades compartidas por las pruebas de aceptación. */
import { BusMemoria } from '../src/compartido/bus.js';
import { VARIABLES_POR_DEFECTO, ZONAS_POR_DEFECTO } from '../src/compartido/contrato.js';
import { crearAplicacion, type ConfiguracionApp } from '../src/central/aplicacion.js';
import { crearRepositoriosMemoria } from '../src/central/persistencia/datosIniciales.js';
import { CatalogoMemoria } from '../src/central/persistencia/repositorios.js';

export interface OpcionesEntorno {
  dirPanel?: string;
  /** Siembra los umbrales iniciales (A, B, C). Por defecto no, como en las pruebas de Release 1. */
  umbrales?: boolean;
  webhook?: string;
  tokenOperador?: string;
  extra?: Partial<ConfiguracionApp>;
}

export async function levantarEntorno(opciones: OpcionesEntorno = {}) {
  const bus = new BusMemoria();
  const repos = await crearRepositoriosMemoria({ umbrales: opciones.umbrales, webhook: opciones.webhook });
  const catalogo = new CatalogoMemoria(ZONAS_POR_DEFECTO, VARIABLES_POR_DEFECTO);
  const app = await crearAplicacion({
    bus,
    repos,
    catalogo,
    dirPanel: opciones.dirPanel,
    tokenOperador: opciones.tokenOperador,
    opcionesNotificacion: { esperaBaseMs: 10 },
    ...opciones.extra,
  });
  const puerto = await app.api.escuchar(0, '127.0.0.1');
  const base = `http://127.0.0.1:${puerto}`;
  const pedir = async (metodo: string, ruta: string, cuerpo?: unknown, token?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(base + ruta, {
      method: metodo,
      headers,
      body: cuerpo === undefined ? undefined : typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo),
    });
    return { status: r.status, cuerpo: await r.json() };
  };
  return {
    bus,
    repos,
    lecturas: repos.lecturas,
    app,
    base,
    puerto,
    pedir,
    get: (ruta: string) => pedir('GET', ruta),
    put: (ruta: string, cuerpo: unknown, token?: string) => pedir('PUT', ruta, cuerpo, token),
    post: (ruta: string, cuerpo: unknown = {}, token?: string) => pedir('POST', ruta, cuerpo, token),
    /** Espera a que terminen los procesos asíncronos disparados por eventos. */
    calma: () => app.eventos.enCalma(),
    cerrar: async () => {
      app.detener();
      await app.api.cerrar();
    },
  };
}

/** Espera activa hasta que se cumpla una condición (pruebas asíncronas). */
export async function esperarQue(cond: () => boolean | Promise<boolean>, ms = 2000): Promise<number> {
  const inicio = Date.now();
  while (Date.now() - inicio < ms) {
    if (await cond()) return Date.now() - inicio;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`condición no cumplida en ${ms} ms`);
}

/** Cliente WebSocket de prueba que acumula los mensajes recibidos. */
export async function clienteWs(puerto: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${puerto}/ws`);
  const mensajes: { tipo: string; datos: Record<string, unknown> }[] = [];
  ws.addEventListener('message', (e) => mensajes.push(JSON.parse(String(e.data))));
  await new Promise<void>((ok, mal) => {
    ws.addEventListener('open', () => ok());
    ws.addEventListener('error', () => mal(new Error('No se pudo abrir el WebSocket')));
  });
  return {
    mensajes,
    esperar: async (pred: (m: { tipo: string; datos: Record<string, unknown> }) => boolean, ms = 2000) => {
      const inicio = Date.now();
      while (Date.now() - inicio < ms) {
        const m = mensajes.find(pred);
        if (m) return { mensaje: m, ms: Date.now() - inicio };
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`No llegó el mensaje esperado en ${ms} ms`);
    },
    cerrar: () => ws.close(),
  };
}

export function mensaje(id: string, valor: number, seq: number, unidad = '%', ts = new Date().toISOString()) {
  return JSON.stringify({ id, valor, unidad, ts, seq });
}
