/**
 * Punto de entrada del servicio central.
 *   MODO=produccion (por defecto): MQTT (Mosquitto) + PostgreSQL.
 *   MODO=demo: todo en un proceso (bus y repositorios en memoria + simulador con
 *              actuadores), útil para demostraciones sin Docker.
 */
import { resolve } from 'node:path';
import { BusMemoria } from '../compartido/bus.js';
import {
  idNodo,
  TIPOS_ACTUADOR,
  topicoDisponibilidad,
  VARIABLES_POR_DEFECTO,
  ZONAS_POR_DEFECTO,
} from '../compartido/contrato.js';
import { NodoSimulado } from '../simulador/nodo.js';
import { crearAplicacion } from './aplicacion.js';
import { crearRepositoriosMemoria } from './persistencia/datosIniciales.js';
import { CatalogoMemoria } from './persistencia/repositorios.js';

const modo = process.env.MODO ?? 'produccion';
const puerto = Number(process.env.PUERTO ?? 3000);
const dirPanel = resolve(process.env.DIR_PANEL ?? 'panel/dist');
const dirBuzon = process.env.DIR_BUZON ? resolve(process.env.DIR_BUZON) : undefined;
const tokenOperador = process.env.TOKEN_OPERADOR || undefined;

async function principal(): Promise<void> {
  if (modo === 'demo') {
    const bus = new BusMemoria();
    const catalogo = new CatalogoMemoria(ZONAS_POR_DEFECTO, VARIABLES_POR_DEFECTO);
    const app = await crearAplicacion({
      bus,
      catalogo,
      repos: await crearRepositoriosMemoria({ umbrales: true, webhook: process.env.WEBHOOK_URL }),
      dirPanel,
      dirBuzon,
      tokenOperador,
    });
    const intervalo = Number(process.env.INTERVALO_MS ?? 2000);
    const nodos: NodoSimulado[] = [];
    for (const z of ZONAS_POR_DEFECTO) {
      await bus.publicar(topicoDisponibilidad(idNodo(z)), 'online', 1, true);
      const n = await new NodoSimulado(z, VARIABLES_POR_DEFECTO, bus).conActuadores(TIPOS_ACTUADOR);
      n.factorEfecto = intervalo / 5000;
      nodos.push(n);
    }
    setInterval(() => nodos.forEach((n) => void n.ciclo()), intervalo);
    const p = await app.api.escuchar(puerto);
    console.log(`[smv] modo demo en http://localhost:${p}`);
    return;
  }

  const { BusMqtt } = await import('../adaptadores/busMqtt.js');
  const pg = await import('../adaptadores/repositoriosPg.js');
  const pool = await conReintentos('PostgreSQL', () =>
    pg.crearPool(process.env.DATABASE_URL ?? 'postgres://smv:smv@localhost:5432/smv'),
  );
  if (process.env.APLICAR_ESQUEMA !== '0') {
    await pg.aplicarEsquema(pool, resolve(process.env.RUTA_ESQUEMA ?? 'infra/db/init.sql'));
    console.log('[smv] esquema de base de datos verificado');
  }
  const bus = await conReintentos('MQTT', () =>
    BusMqtt.conectar(process.env.MQTT_URL ?? 'mqtt://localhost:1883', {
      clientId: process.env.MQTT_CLIENT_ID ?? 'servicio-central',
      username: process.env.MQTT_USUARIO,
      password: process.env.MQTT_CLAVE,
      sesionPersistente: true,
    }),
  );
  const app = await crearAplicacion({
    bus,
    catalogo: await pg.cargarCatalogoPg(pool),
    repos: pg.crearRepositoriosPg(pool),
    dirPanel,
    dirBuzon,
    tokenOperador,
  });
  const p = await app.api.escuchar(puerto);
  console.log(`[smv] servicio central escuchando en :${p}${tokenOperador ? ' (clave de operador activa)' : ''}`);

  const terminar = async () => {
    app.detener();
    await app.api.cerrar();
    await bus.cerrar();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', terminar);
  process.on('SIGINT', terminar);
}

async function conReintentos<T>(nombre: string, fn: () => Promise<T>, intentos = 30): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= intentos) throw e;
      console.warn(`[smv] ${nombre} no disponible (intento ${i}); reintentando…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

principal().catch((e) => {
  console.error(e);
  process.exit(1);
});
