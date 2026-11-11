import type { BusMensajes } from '../compartido/bus.js';
import {
  QOS_LECTURAS,
  topicoLectura,
  type DefinicionVariable,
  type MensajeLectura,
} from '../compartido/contrato.js';
import { GeneradorLecturas } from './generador.js';

const ABREVIATURAS: Record<string, string> = {
  temperatura: 'temp',
  humedad: 'hum',
  humedad_suelo: 'suelo',
};

export function idDispositivo(zona: string, variable: string): string {
  return `${zona}-${ABREVIATURAS[variable] ?? variable}`;
}

interface Pendiente {
  topico: string;
  mensaje: MensajeLectura;
}

/**
 * Nodo de campo simulado de una zona. Publica una lectura por variable en cada
 * ciclo, con número de secuencia creciente por dispositivo. Si el enlace cae,
 * conserva las lecturas en un búfer local y las reenvía en orden al reconectar
 * (almacenar y reenviar, decisión D9 / ASR-3).
 */
export class NodoSimulado {
  private secuencias = new Map<string, number>();
  private bufer: Pendiente[] = [];

  constructor(
    public readonly zona: string,
    private readonly variables: DefinicionVariable[],
    private readonly bus: BusMensajes,
    public readonly generador: GeneradorLecturas = new GeneradorLecturas(variables),
    private readonly reloj: () => Date = () => new Date(),
    private readonly capacidadBufer = 10_000,
  ) {}

  /** Ejecuta un ciclo de muestreo: genera y publica una lectura por variable. */
  async ciclo(): Promise<MensajeLectura[]> {
    const generadas: MensajeLectura[] = [];
    for (const v of this.variables) {
      const id = idDispositivo(this.zona, v.codigo);
      const seq = (this.secuencias.get(id) ?? 0) + 1;
      this.secuencias.set(id, seq);
      const mensaje: MensajeLectura = {
        id,
        valor: this.generador.siguiente(v.codigo),
        unidad: v.unidad,
        ts: this.reloj().toISOString(),
        seq,
      };
      generadas.push(mensaje);
      this.encolar({ topico: topicoLectura(this.zona, v.codigo), mensaje });
    }
    await this.vaciarBufer();
    return generadas;
  }

  /** Lecturas retenidas localmente a la espera de conexión. */
  get pendientes(): number {
    return this.bufer.length;
  }

  private encolar(p: Pendiente): void {
    if (this.bufer.length >= this.capacidadBufer) this.bufer.shift(); // descarta la más antigua
    this.bufer.push(p);
  }

  /** Reenvía en orden las lecturas pendientes; se detiene si el enlace cae. */
  async vaciarBufer(): Promise<void> {
    while (this.bufer.length > 0) {
      if (!this.bus.estaConectado()) return;
      const p = this.bufer[0];
      try {
        await this.bus.publicar(p.topico, JSON.stringify(p.mensaje), QOS_LECTURAS);
        this.bufer.shift();
      } catch {
        return; // se reintenta en el siguiente ciclo o al reconectar
      }
    }
  }
}
