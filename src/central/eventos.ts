import { EventEmitter } from 'node:events';
import type { Lectura } from '../compartido/contrato.js';
import type { Actuador, Alerta, Comando, Notificacion, Umbral } from './persistencia/repositorios.js';

export type EstadoVariable = 'normal' | 'bajo' | 'alto' | 'sin_umbral';

export interface LecturaEvaluada extends Lectura {
  estado: EstadoVariable;
}

export interface DisponibilidadNodo {
  nodo: string;
  zona: string | null;
  estado: 'online' | 'offline';
  ts: string;
}

export interface MapaEventos {
  'lectura.persistida': [LecturaEvaluada];
  'lectura.descartada': [{ topico: string; motivo: string }];
  'umbral.actualizado': [Umbral];
  'alerta.creada': [Alerta];
  'alerta.actualizada': [Alerta]; // reconocida o resuelta
  'notificacion.registrada': [Notificacion];
  'comando.registrado': [Comando];
  'actuador.actualizado': [Actuador];
  'nodo.disponibilidad': [DisponibilidadNodo];
  'parada.cambiada': [{ activa: boolean; ts: string }];
}

/**
 * Bus de eventos interno del monolito modular (decisión D3). Los módulos se
 * comunican por eventos, de modo que el panel, el motor de reglas, las
 * notificaciones y el control automático se suscriben sin modificar a los demás.
 * Los suscriptores pueden ser asíncronos: sus errores se registran y no se propagan
 * (un consumidor que falla no interrumpe la ingesta, ASR-7).
 */
export class BusEventos {
  private emisor = new EventEmitter();
  private pendientes = new Set<Promise<unknown>>();

  constructor() {
    this.emisor.setMaxListeners(50);
  }

  emitir<K extends keyof MapaEventos>(evento: K, ...args: MapaEventos[K]): void {
    this.emisor.emit(evento, ...args);
  }

  escuchar<K extends keyof MapaEventos>(
    evento: K,
    fn: (...args: MapaEventos[K]) => unknown,
  ): () => void {
    const envoltura = (...a: unknown[]) => {
      try {
        const r = fn(...(a as MapaEventos[K]));
        if (r instanceof Promise) {
          const p = r.catch((e) =>
            console.error(`[eventos] error en suscriptor de ${String(evento)}:`, e),
          );
          this.pendientes.add(p);
          void p.finally(() => this.pendientes.delete(p));
        }
      } catch (e) {
        console.error(`[eventos] error en suscriptor de ${String(evento)}:`, e);
      }
    };
    this.emisor.on(evento, envoltura);
    return () => this.emisor.off(evento, envoltura);
  }

  /** Espera a que terminen los suscriptores asíncronos en curso (útil en pruebas). */
  async enCalma(): Promise<void> {
    while (this.pendientes.size > 0) await Promise.allSettled([...this.pendientes]);
  }
}
