/** Utilidades compartidas por las pruebas de aceptación. */
import { BusMemoria } from '../src/compartido/bus.js';
import { VARIABLES_POR_DEFECTO, ZONAS_POR_DEFECTO } from '../src/compartido/contrato.js';
import { crearAplicacion } from '../src/central/aplicacion.js';
import {
  CatalogoMemoria,
  RepositorioLecturasMemoria,
  RepositorioUmbralesMemoria,
} from '../src/central/persistencia/repositorios.js';

export async function levantarEntorno(opciones: { dirPanel?: string } = {}) {
  const bus = new BusMemoria();
  const lecturas = new RepositorioLecturasMemoria();
  const umbrales = new RepositorioUmbralesMemoria();
  const catalogo = new CatalogoMemoria(ZONAS_POR_DEFECTO, VARIABLES_POR_DEFECTO);
  const app = await crearAplicacion({ bus, lecturas, umbrales, catalogo, dirPanel: opciones.dirPanel });
  const puerto = await app.api.escuchar(0, '127.0.0.1');
  const base = `http://127.0.0.1:${puerto}`;
  return {
    bus,
    lecturas,
    app,
    base,
    puerto,
    get: async (ruta: string) => {
      const r = await fetch(base + ruta);
      return { status: r.status, cuerpo: await r.json() };
    },
    put: async (ruta: string, cuerpo: unknown) => {
      const r = await fetch(base + ruta, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo),
      });
      return { status: r.status, cuerpo: await r.json() };
    },
    cerrar: () => app.api.cerrar(),
  };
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
