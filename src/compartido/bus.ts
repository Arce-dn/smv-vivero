/**
 * Puerto de mensajería. El servicio central y el simulador dependen de esta
 * interfaz, no de una librería concreta: en producción se usa MQTT (Mosquitto)
 * y en las pruebas un bus en memoria con la misma semántica de tópicos.
 */
export type ManejadorMensaje = (topico: string, payload: string) => void | Promise<void>;

export interface BusMensajes {
  publicar(topico: string, payload: string, qos?: 0 | 1, retener?: boolean): Promise<void>;
  suscribir(patron: string, manejador: ManejadorMensaje): Promise<void>;
  estaConectado(): boolean;
  cerrar(): Promise<void>;
}

/** Coincidencia de tópicos con comodines MQTT (+ un nivel, # varios niveles). */
export function coincideTopico(patron: string, topico: string): boolean {
  const p = patron.split('/');
  const t = topico.split('/');
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '#') return true;
    if (i >= t.length) return false;
    if (p[i] !== '+' && p[i] !== t[i]) return false;
  }
  return p.length === t.length;
}

export class ErrorDesconectado extends Error {
  constructor() {
    super('Bus desconectado');
  }
}

/** Bus en memoria (broker de prueba). Permite simular caídas de enlace. */
export class BusMemoria implements BusMensajes {
  private suscripciones: { patron: string; manejador: ManejadorMensaje }[] = [];
  private conectado = true;
  private retenidos = new Map<string, string>();
  public readonly publicados: { topico: string; payload: string; qos: number; retener: boolean }[] = [];

  async publicar(topico: string, payload: string, qos: 0 | 1 = 1, retener = false): Promise<void> {
    if (!this.conectado) throw new ErrorDesconectado();
    this.publicados.push({ topico, payload, qos, retener });
    if (retener) this.retenidos.set(topico, payload);
    for (const s of [...this.suscripciones]) {
      if (coincideTopico(s.patron, topico)) await s.manejador(topico, payload);
    }
  }

  /** Igual que MQTT: al suscribirse se entregan los mensajes retenidos que coinciden. */
  async suscribir(patron: string, manejador: ManejadorMensaje): Promise<void> {
    this.suscripciones.push({ patron, manejador });
    for (const [topico, payload] of this.retenidos) {
      if (coincideTopico(patron, topico)) await manejador(topico, payload);
    }
  }

  /** Simula la última voluntad (LWT) que el broker publica cuando un cliente cae. */
  async simularUltimaVoluntad(topico: string, payload: string): Promise<void> {
    const previo = this.conectado;
    this.conectado = true;
    await this.publicar(topico, payload, 1, true);
    this.conectado = previo;
  }

  estaConectado(): boolean {
    return this.conectado;
  }

  /** Simula la caída o el restablecimiento del enlace de red. */
  establecerConexion(conectado: boolean): void {
    this.conectado = conectado;
  }

  async cerrar(): Promise<void> {
    this.suscripciones = [];
  }
}
