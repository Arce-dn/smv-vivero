/**
 * Simulador de dispositivos de campo (decisión D7). Cada zona es un nodo que
 * publica por MQTT con el mismo contrato que un ESP32 real.
 * Variables de entorno: MQTT_URL, ZONAS (p. ej. "A,B,C"), INTERVALO_MS.
 */
import { BusMqtt } from '../adaptadores/busMqtt.js';
import { VARIABLES_POR_DEFECTO } from '../compartido/contrato.js';
import { NodoSimulado } from './nodo.js';

const url = process.env.MQTT_URL ?? 'mqtt://localhost:1883';
const zonas = (process.env.ZONAS ?? 'A,B,C').split(',').map((z) => z.trim()).filter(Boolean);
const intervalo = Number(process.env.INTERVALO_MS ?? 5000);

async function principal(): Promise<void> {
  for (const zona of zonas) {
    const bus = await BusMqtt.conectar(url, {
      clientId: `simulador-${zona}`,
      username: process.env.MQTT_USUARIO,
      password: process.env.MQTT_CLAVE,
      will: { topic: `vivero/nodo-${zona}/disponibilidad`, payload: 'offline' },
    });
    await bus.publicar(`vivero/nodo-${zona}/disponibilidad`, 'online', 1, true);
    const nodo = new NodoSimulado(zona, VARIABLES_POR_DEFECTO, bus);
    setInterval(async () => {
      await nodo.ciclo();
      if (nodo.pendientes > 0) console.warn(`[simulador ${zona}] ${nodo.pendientes} lecturas en búfer local`);
    }, intervalo);
    console.log(`[simulador] nodo zona ${zona} publicando cada ${intervalo} ms en ${url}`);
  }
}

principal().catch((e) => {
  console.error(e);
  process.exit(1);
});
