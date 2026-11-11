import type { BusMensajes, ManejadorMensaje } from '../compartido/bus.js';
import { coincideTopico } from '../compartido/bus.js';

/**
 * Adaptador del puerto BusMensajes sobre MQTT (broker Eclipse Mosquitto, decisión D1).
 * Usa la librería "mqtt" (MQTT.js). Sesión persistente (clean=false) para que el
 * broker conserve los mensajes QoS 1 mientras el servicio está desconectado.
 */
export class BusMqtt implements BusMensajes {
  private cliente!: import('mqtt').MqttClient;
  private manejadores: { patron: string; manejador: ManejadorMensaje }[] = [];

  private constructor() {}

  static async conectar(
    url: string,
    opciones: { clientId: string; username?: string; password?: string; sesionPersistente?: boolean; will?: { topic: string; payload: string } },
  ): Promise<BusMqtt> {
    const mqtt = await import('mqtt');
    const bus = new BusMqtt();
    bus.cliente = mqtt.connect(url, {
      clientId: opciones.clientId,
      username: opciones.username,
      password: opciones.password,
      clean: !(opciones.sesionPersistente ?? false),
      reconnectPeriod: 2000,
      will: opciones.will
        ? { topic: opciones.will.topic, payload: Buffer.from(opciones.will.payload), qos: 1, retain: true }
        : undefined,
    });
    bus.cliente.on('message', (topico: string, payload: Buffer) => {
      for (const h of bus.manejadores) {
        if (coincideTopico(h.patron, topico)) {
          Promise.resolve(h.manejador(topico, payload.toString('utf8'))).catch((e) =>
            console.error('[mqtt] error en manejador:', e),
          );
        }
      }
    });
    bus.cliente.on('error', (e: Error) => console.error('[mqtt] error:', e.message));
    await new Promise<void>((ok) => {
      if (bus.cliente.connected) return ok();
      bus.cliente.once('connect', () => ok());
    });
    return bus;
  }

  publicar(topico: string, payload: string, qos: 0 | 1 = 1, retener = false): Promise<void> {
    if (!this.cliente.connected) return Promise.reject(new Error('MQTT desconectado'));
    return new Promise((ok, mal) =>
      this.cliente.publish(topico, payload, { qos, retain: retener }, (e?: Error) => (e ? mal(e) : ok())),
    );
  }

  suscribir(patron: string, manejador: ManejadorMensaje): Promise<void> {
    this.manejadores.push({ patron, manejador });
    return new Promise((ok, mal) =>
      this.cliente.subscribe(patron, { qos: 1 }, (e?: Error | null) => (e ? mal(e) : ok())),
    );
  }

  estaConectado(): boolean {
    return this.cliente.connected;
  }

  cerrar(): Promise<void> {
    return new Promise((ok) => this.cliente.end(false, {}, () => ok()));
  }
}
