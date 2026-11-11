import { TOPICO_SUSCRIPCION_LECTURAS } from '../../compartido/contrato.js';
import type { BusMensajes } from '../../compartido/bus.js';
import type { BusEventos } from '../eventos.js';
import { evaluarEstado, type ServicioUmbrales } from '../umbrales/servicioUmbrales.js';
import type { ReceptorIdempotente } from './receptorIdempotente.js';
import type { ValidadorLecturas } from './validador.js';

export interface MetricasIngesta {
  recibidas: number;
  persistidas: number;
  duplicadas: number;
  descartadas: number;
}

/**
 * Pipeline de ingesta (estilo tuberías y filtros):
 *   MQTT → [validar/normalizar] → [receptor idempotente + persistir] → [evaluar estado] → evento
 * Cada filtro es una clase independiente y probada por separado (TDD).
 */
export class ServicioIngesta {
  readonly metricas: MetricasIngesta = { recibidas: 0, persistidas: 0, duplicadas: 0, descartadas: 0 };

  constructor(
    private readonly bus: BusMensajes,
    private readonly validador: ValidadorLecturas,
    private readonly receptor: ReceptorIdempotente,
    private readonly umbrales: ServicioUmbrales,
    private readonly eventos: BusEventos,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  async iniciar(): Promise<void> {
    await this.bus.suscribir(TOPICO_SUSCRIPCION_LECTURAS, (t, p) => this.procesar(t, p));
  }

  /** Procesa un mensaje. Nunca lanza excepción: un mensaje malo no detiene la ingesta. */
  async procesar(topico: string, payload: string): Promise<void> {
    this.metricas.recibidas++;
    try {
      const r = this.validador.validar(topico, payload, this.reloj());
      if (!r.ok) {
        this.metricas.descartadas++;
        console.warn(`[ingesta] mensaje descartado (${topico}): ${r.motivo}`);
        this.eventos.emitir('lectura.descartada', { topico, motivo: r.motivo });
        return;
      }
      const nueva = await this.receptor.recibir(r.lectura);
      if (!nueva) {
        this.metricas.duplicadas++;
        return;
      }
      this.metricas.persistidas++;
      const umbral = await this.umbrales.obtener(r.lectura.zona, r.lectura.variable);
      this.eventos.emitir('lectura.persistida', {
        ...r.lectura,
        estado: evaluarEstado(r.lectura.valor, umbral),
      });
    } catch (e) {
      this.metricas.descartadas++;
      console.error('[ingesta] error al procesar mensaje:', e);
    }
  }
}
