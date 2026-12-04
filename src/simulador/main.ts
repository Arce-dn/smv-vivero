/**
 * Simulador de dispositivos de campo (decisión D7). Cada zona es un nodo que
 * publica lecturas y obedece órdenes de riego y ventilación por MQTT, con el
 * mismo contrato que un ESP32 real. Publica su disponibilidad (online) y deja
 * registrada su última voluntad (offline) en el broker.
 * Variables de entorno: MQTT_URL, ZONAS (p. ej. "A,B,C"), INTERVALO_MS,
 * MQTT_USUARIO_PREFIJO / MQTT_CLAVE_NODOS (credenciales por nodo).
 */
import { BusMqtt } from '../adaptadores/busMqtt.js';
import {
  idNodo,
  TIPOS_ACTUADOR,
  topicoDisponibilidad,
  VARIABLES_POR_DEFECTO,
} from '../compartido/contrato.js';
import { NodoSimulado } from './nodo.js';

const url = process.env.MQTT_URL ?? 'mqtt://localhost:1883';
const zonas = (process.env.ZONAS ?? 'A,B,C').split(',').map((z) => z.trim()).filter(Boolean);
const intervalo = Number(process.env.INTERVALO_MS ?? 5000);

async function principal(): Promise<void> {
  for (const zona of zonas) {
    const nodo = idNodo(zona);
    const bus = await BusMqtt.conectar(url, {
      clientId: `simulador-${zona}`,
      username: process.env.MQTT_CLAVE_NODOS ? nodo : undefined,
      password: process.env.MQTT_CLAVE_NODOS,
      sesionPersistente: true,
      will: { topic: topicoDisponibilidad(nodo), payload: 'offline' },
    });
    await bus.publicar(topicoDisponibilidad(nodo), 'online', 1, true);
    bus.alReconectar(() => bus.publicar(topicoDisponibilidad(nodo), 'online', 1, true));
    const n = new NodoSimulado(zona, VARIABLES_POR_DEFECTO, bus);
    await n.conActuadores(TIPOS_ACTUADOR);
    n.factorEfecto = intervalo / 5000;
    setInterval(async () => {
      await n.ciclo();
      if (n.pendientes > 0) console.warn(`[simulador ${zona}] ${n.pendientes} lecturas en búfer local`);
    }, intervalo);
    console.log(`[simulador] nodo ${nodo} publicando cada ${intervalo} ms en ${url}`);
  }
}

principal().catch((e) => {
  console.error(e);
  process.exit(1);
});
