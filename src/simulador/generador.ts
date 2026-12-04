import type { DefinicionVariable } from '../compartido/contrato.js';

/** Generador pseudoaleatorio determinista (mulberry32) para pruebas reproducibles. */
export function crearAleatorio(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Valores iniciales y variación típica por variable, realistas para un vivero. */
/** La deriva modela tendencias físicas: el suelo pierde humedad por evaporación. */
const PERFILES: Record<string, { base: number; paso: number; min: number; max: number; deriva?: number }> = {
  temperatura: { base: 26, paso: 0.4, min: 15, max: 40 },
  humedad: { base: 65, paso: 1.5, min: 30, max: 95 },
  humedad_suelo: { base: 45, paso: 1.0, min: 10, max: 80, deriva: -0.3 },
};

/**
 * Genera una serie de valores por variable mediante un paseo aleatorio acotado,
 * de modo que las lecturas sean continuas y verosímiles.
 */
export class GeneradorLecturas {
  private actual = new Map<string, number>();
  private forzados = new Map<string, number>();
  private empujes = new Map<string, number>();

  constructor(
    private readonly variables: DefinicionVariable[],
    private readonly aleatorio: () => number = Math.random,
  ) {}

  siguiente(variable: string): number {
    const forzado = this.forzados.get(variable);
    if (forzado !== undefined) {
      this.forzados.delete(variable);
      this.actual.set(variable, forzado);
      return forzado;
    }
    const def = this.variables.find((v) => v.codigo === variable);
    const perfil = PERFILES[variable] ?? {
      base: def ? (def.min + def.max) / 2 : 0,
      paso: def ? (def.max - def.min) / 100 : 1,
      min: def?.min ?? -Infinity,
      max: def?.max ?? Infinity,
    };
    const previo = this.actual.get(variable) ?? perfil.base;
    const empuje = this.empujes.get(variable) ?? 0;
    this.empujes.delete(variable);
    const delta = (this.aleatorio() * 2 - 1) * perfil.paso + (perfil.deriva ?? 0) + empuje;
    const nuevo = Math.min(perfil.max, Math.max(perfil.min, previo + delta));
    this.actual.set(variable, nuevo);
    return Math.round(nuevo * 10) / 10;
  }

  /** Efecto de un actuador sobre la variable en el próximo ciclo (p. ej., el riego sube la humedad del suelo). */
  empujar(variable: string, delta: number): void {
    this.empujes.set(variable, (this.empujes.get(variable) ?? 0) + delta);
  }

  /** Fuerza el próximo valor de una variable (demostraciones y pruebas: lectura fuera de umbral). */
  fijar(variable: string, valor: number): void {
    this.forzados.set(variable, valor);
  }
}
