import type { Lectura } from '../../compartido/contrato.js';
import type { RepositorioLecturas } from '../persistencia/repositorios.js';

/**
 * Receptor idempotente (mecanismo de la arquitectura para ASR-2).
 * MQTT con QoS 1 garantiza entrega "al menos una vez", por lo que pueden llegar
 * duplicados. Cada lectura se identifica por (dispositivo, seq, ts_dispositivo):
 * una reentrega QoS 1 es una copia exacta (mismo seq y ts), mientras que un nodo
 * reiniciado vuelve a seq = 1 pero con otro ts, y sus lecturas no se pierden.
 *  1) una caché acotada de claves recientes descarta duplicados sin ir a la BD;
 *  2) la restricción UNIQUE(dispositivo, seq, ts_dispositivo) de la BD es la garantía final.
 */
export class ReceptorIdempotente {
  private recientes = new Set<string>();

  constructor(
    private readonly repositorio: RepositorioLecturas,
    private readonly capacidadCache = 50_000,
  ) {}

  /** Devuelve true si la lectura es nueva y quedó persistida; false si era duplicada. */
  async recibir(lectura: Lectura): Promise<boolean> {
    const clave = `${lectura.dispositivo}#${lectura.seq}#${lectura.tsDispositivo}`;
    if (this.recientes.has(clave)) return false;
    const insertada = await this.repositorio.guardar(lectura);
    this.recordar(clave);
    return insertada;
  }

  private recordar(clave: string): void {
    this.recientes.add(clave);
    if (this.recientes.size > this.capacidadCache) {
      const masAntigua = this.recientes.values().next().value as string;
      this.recientes.delete(masAntigua);
    }
  }
}
