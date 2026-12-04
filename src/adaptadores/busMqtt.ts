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
  /**
   * Mensajes que el broker entrega antes de que exista un manejador para ellos: con sesión
   * persistente, los QoS 1 encolados mientras el servicio estaba caído llegan apenas se
   * conecta, antes de que los módulos se suscriban. Se guardan y se entregan al suscribirse.
   */
  private sinManejador: { topico: string; payload: string }[] = [];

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
      const texto = payload.toString('utf8');
      let entregado = false;
      for (const h of bus.manejadores) {
        if (coincideTopico(h.patron, topico)) {
          entregado = true;
          Promise.resolve(h.manejador(topico, texto)).catch((e) => console.error('[mqtt] error en manejador:', e));
        }
      }
      if (!entregado) {
        bus.sinManejador.push({ topico, payload: texto });
        if (bus.sinManejador.length > 50_000) bus.sinManejador.shift();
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

  async suscribir(patron: string, manejador: ManejadorMensaje): Promise<void> {
    this.manejadores.push({ patron, manejador });
    const previos = this.sinManejador.filter((m) => coincideTopico(patron, m.topico));
    this.sinManejador = this.sinManejador.filter((m) => !coincideTopico(patron, m.topico));
    for (const m of previos) {
      await Promise.resolve(manejador(m.topico, m.payload)).catch((e) => console.error('[mqtt] error en manejador:', e));
    }
    await new Promise<void>((ok, mal) =>
      this.cliente.subscribe(patron, { qos: 1 }, (e?: Error | null) => (e ? mal(e) : ok())),
    );
  }

  /** Ejecuta fn cada vez que el cliente se reconecta (p. ej., para volver a anunciar "online"). */
  alReconectar(fn: () => unknown): void {
    // Se registra después de la conexión inicial: cada 'connect' posterior es una reconexión.
    this.cliente.on('connect', () => {
      Promise.resolve(fn()).catch((e) => console.error('[mqtt] error al reconectar:', e));
    });
  }

  estaConectado(): boolean {
    return this.cliente.connected;
  }

  cerrar(): Promise<void> {
    return new Promise((ok) => this.cliente.end(false, {}, () => ok()));
  }
}
