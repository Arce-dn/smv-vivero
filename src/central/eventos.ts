import { EventEmitter } from 'node:events';
import type { Lectura } from '../compartido/contrato.js';
import type { Umbral } from './persistencia/repositorios.js';

export type EstadoVariable = 'normal' | 'bajo' | 'alto' | 'sin_umbral';

export interface LecturaEvaluada extends Lectura {
  estado: EstadoVariable;
}

export interface MapaEventos {
  'lectura.persistida': [LecturaEvaluada];
  'lectura.descartada': [{ topico: string; motivo: string }];
  'umbral.actualizado': [Umbral];
}

/**
 * Bus de eventos interno del monolito modular (decisión D3). Los módulos se
 * comunican por eventos, de modo que el panel (WebSocket) o el futuro motor
 * de reglas (HU-05) se suscriben sin modificar la ingesta.
 */
export class BusEventos {
  private emisor = new EventEmitter();

  emitir<K extends keyof MapaEventos>(evento: K, ...args: MapaEventos[K]): void {
    this.emisor.emit(evento, ...args);
  }

  escuchar<K extends keyof MapaEventos>(evento: K, fn: (...args: MapaEventos[K]) => void): () => void {
    const envoltura = (...a: unknown[]) => {
      try {
        fn(...(a as MapaEventos[K]));
      } catch (e) {
        // Un consumidor que falla no debe interrumpir la ingesta (ASR-7).
        console.error(`[eventos] error en suscriptor de ${String(evento)}:`, e);
      }
    };
    this.emisor.on(evento, envoltura);
    return () => this.emisor.off(evento, envoltura);
  }
}
