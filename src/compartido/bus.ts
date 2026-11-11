/**
 * Puerto de mensajería. El servicio central y el simulador dependen de esta
 * interfaz, no de una librería concreta: en producción se usa MQTT (Mosquitto)
 * y en las pruebas un bus en memoria con la misma semántica de tópicos.
 */
export type ManejadorMensaje = (topico: string, payload: string) => void | Promise<void>;

export interface BusMensajes {
  publicar(topico: string, payload: string, qos?: 0 | 1): Promise<void>;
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
  public readonly publicados: { topico: string; payload: string; qos: number }[] = [];

  async publicar(topico: string, payload: string, qos: 0 | 1 = 1): Promise<void> {
    if (!this.conectado) throw new ErrorDesconectado();
    this.publicados.push({ topico, payload, qos });
    for (const s of this.suscripciones) {
      if (coincideTopico(s.patron, topico)) await s.manejador(topico, payload);
    }
  }

  async suscribir(patron: string, manejador: ManejadorMensaje): Promise<void> {
    this.suscripciones.push({ patron, manejador });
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
