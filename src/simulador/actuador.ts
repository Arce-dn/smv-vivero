import type { BusMensajes } from '../compartido/bus.js';
import {
  topicoComando,
  topicoEstado,
  type AccionActuador,
  type MensajeEstado,
  type TipoActuador,
} from '../compartido/contrato.js';

/** Efecto físico simulado de cada actuador por ciclo nominal de 5 s. */
export const EFECTOS: Record<TipoActuador, Record<string, number>> = {
  riego: { humedad_suelo: +1.2, humedad: +0.3 },
  ventilacion: { temperatura: -0.6, humedad: -0.4 },
};

export type Programador = (ms: number, fn: () => void) => () => void;

const programadorReal: Programador = (ms, fn) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/**
 * Actuador simulado de un nodo de campo (riego o ventilación). Recibe órdenes por
 * MQTT, aplica un tope local de duración (interlock del nodo, decisión D6),
 * publica su estado (retenido) con el cmd_id de la orden y se apaga solo al
 * cumplirse la duración.
 */
export class ActuadorSimulado {
  estado: AccionActuador = 'OFF';
  private cancelar: (() => void) | null = null;
  readonly recibidos: { cmd_id: string; accion: string; duracion_s: number | null }[] = [];

  constructor(
    readonly zona: string,
    readonly tipo: TipoActuador,
    private readonly bus: BusMensajes,
    private readonly topeLocalS = 900,
    private readonly programar: Programador = programadorReal,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async iniciar(): Promise<void> {
    await this.bus.suscribir(topicoComando(this.zona, this.tipo), (_t, p) => this.alRecibir(p));
    await this.publicarEstado(null);
  }

  private async alRecibir(payload: string): Promise<void> {
    let m: { cmd_id?: unknown; accion?: unknown; duracion_s?: unknown };
    try {
      m = JSON.parse(payload);
    } catch {
      return;
    }
    if (typeof m.cmd_id !== 'string' || (m.accion !== 'ON' && m.accion !== 'OFF')) return;
    const duracion = typeof m.duracion_s === 'number' && m.duracion_s > 0 ? m.duracion_s : null;
    this.recibidos.push({ cmd_id: m.cmd_id, accion: m.accion, duracion_s: duracion });
    this.cancelar?.();
    this.cancelar = null;
    if (m.accion === 'ON') {
      // Tope local: aunque la orden pida más, el nodo no supera su máximo.
      const efectiva = Math.min(duracion ?? this.topeLocalS, this.topeLocalS);
      this.estado = 'ON';
      const cmd = m.cmd_id;
      this.cancelar = this.programar(efectiva * 1000, () => {
        this.estado = 'OFF';
        this.cancelar = null;
        void this.publicarEstado(cmd).catch(() => undefined);
      });
    } else {
      this.estado = 'OFF';
    }
    await this.publicarEstado(m.cmd_id);
  }

  private async publicarEstado(cmdId: string | null): Promise<void> {
    const m: MensajeEstado = { cmd_id: cmdId, estado: this.estado, ts: this.reloj().toISOString() };
    if (this.bus.estaConectado()) {
      await this.bus.publicar(topicoEstado(this.zona, this.tipo), JSON.stringify(m), 1, true);
    }
  }

  detener(): void {
    this.cancelar?.();
    this.cancelar = null;
  }
}
