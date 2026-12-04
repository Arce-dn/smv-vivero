import type { BusMensajes } from '../../compartido/bus.js';
import { parsearTopicoDisponibilidad, TOPICO_SUSCRIPCION_DISPONIBILIDAD } from '../../compartido/contrato.js';
import type { BusEventos, DisponibilidadNodo } from '../eventos.js';
import type { MotorReglas } from '../reglas/motorReglas.js';

/**
 * Supervisión de la disponibilidad de los nodos (mensaje de última voluntad, LWT).
 * Cuando el broker publica "offline" en nombre de un nodo caído se genera una alerta
 * crítica; al volver "online" la alerta se resuelve (ASR-3, ASR-7).
 */
export class MonitorNodos {
  private nodos = new Map<string, DisponibilidadNodo>();
  private alertaPorNodo = new Map<string, number>();

  constructor(
    private readonly bus: BusMensajes,
    private readonly motor: MotorReglas,
    private readonly eventos: BusEventos,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async iniciar(): Promise<void> {
    for (const a of await this.motor.abiertasTodas()) {
      if (a.tipo === 'nodo_desconectado') this.alertaPorNodo.set(a.regla.replace('disponibilidad:', ''), a.id);
    }
    await this.bus.suscribir(TOPICO_SUSCRIPCION_DISPONIBILIDAD, (t, p) => this.procesar(t, p));
  }

  listar(): DisponibilidadNodo[] {
    return [...this.nodos.values()].sort((a, b) => a.nodo.localeCompare(b.nodo));
  }

  async procesar(topico: string, payload: string): Promise<void> {
    const nodo = parsearTopicoDisponibilidad(topico);
    const estado = payload.trim().toLowerCase();
    if (!nodo || (estado !== 'online' && estado !== 'offline')) return;
    const zona = nodo.startsWith('nodo-') ? nodo.slice(5) : null;
    const d: DisponibilidadNodo = { nodo, zona, estado, ts: this.reloj().toISOString() };
    const anterior = this.nodos.get(nodo);
    this.nodos.set(nodo, d);
    if (anterior?.estado !== estado) this.eventos.emitir('nodo.disponibilidad', d);

    const abierta = this.alertaPorNodo.get(nodo);
    if (estado === 'offline' && abierta === undefined) {
      const a = await this.motor.crear({
        zona: zona ?? '-',
        variable: null,
        tipo: 'nodo_desconectado',
        severidad: 'critica',
        mensaje: `El nodo ${nodo} se desconectó del broker; sus lecturas se retienen localmente.`,
        valor: null,
        regla: `disponibilidad:${nodo}`,
        lectura: null,
        estado: 'activa',
        tsCreacion: d.ts,
        tsReconocida: null,
        reconocidaPor: null,
        tsResolucion: null,
      });
      this.alertaPorNodo.set(nodo, a.id);
    } else if (estado === 'online' && abierta !== undefined) {
      this.alertaPorNodo.delete(nodo);
      await this.motor.resolverPorId(abierta);
    }
  }
}
