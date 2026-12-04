import type { BusEventos, EstadoVariable } from '../eventos.js';
import type { Catalogo, RepositorioUmbrales, Umbral } from '../persistencia/repositorios.js';

export class ErrorValidacionUmbral extends Error {}

export interface SolicitudUmbral {
  zona: unknown;
  variable: unknown;
  minimo: unknown;
  maximo: unknown;
  histeresis?: unknown;
}

/** Clasifica un valor respecto al umbral configurado (usado por el panel, HU-03/HU-04). */
export function evaluarEstado(valor: number, umbral: Umbral | undefined): EstadoVariable {
  if (!umbral) return 'sin_umbral';
  if (valor < umbral.minimo) return 'bajo';
  if (valor > umbral.maximo) return 'alto';
  return 'normal';
}

/**
 * Configuración de umbrales por zona y variable (HU-04). Reglas declarativas, decisión D5.
 * En Release 2 cada umbral incluye su banda de histéresis (HU-05).
 */
export class ServicioUmbrales {
  constructor(
    private readonly repositorio: RepositorioUmbrales,
    private readonly catalogo: Catalogo,
    private readonly eventos: BusEventos,
    private readonly reloj: () => Date = () => new Date(),
  ) {}

  /** Nombre legible de una variable del catálogo (para los mensajes de alerta). */
  nombreVariable(codigo: string): string {
    return this.catalogo.variables().find((v) => v.codigo === codigo)?.nombre ?? codigo;
  }

  listar(): Promise<Umbral[]> {
    return this.repositorio.listar();
  }

  obtener(zona: string, variable: string): Promise<Umbral | undefined> {
    return this.repositorio.obtener(zona, variable);
  }

  async configurar(s: SolicitudUmbral): Promise<Umbral> {
    if (typeof s.zona !== 'string' || !this.catalogo.zonas().includes(s.zona)) {
      throw new ErrorValidacionUmbral('La zona indicada no existe.');
    }
    const def = this.catalogo.variables().find((v) => v.codigo === s.variable);
    if (!def) throw new ErrorValidacionUmbral('La variable indicada no existe.');
    const minimo = aNumero(s.minimo);
    const maximo = aNumero(s.maximo);
    if (minimo === null || maximo === null) {
      throw new ErrorValidacionUmbral('El mínimo y el máximo deben ser números.');
    }
    if (minimo >= maximo) {
      throw new ErrorValidacionUmbral('El mínimo debe ser menor que el máximo.');
    }
    if (minimo < def.min || maximo > def.max) {
      throw new ErrorValidacionUmbral(
        `Los valores deben estar entre ${def.min} y ${def.max} ${def.unidad}.`,
      );
    }
    let histeresis: number;
    if (s.histeresis === undefined || s.histeresis === null || s.histeresis === '') {
      const previo = await this.repositorio.obtener(s.zona, def.codigo);
      histeresis = previo?.histeresis ?? Math.round((maximo - minimo) * 0.05 * 10) / 10;
    } else {
      const h = aNumero(s.histeresis);
      if (h === null) throw new ErrorValidacionUmbral('La histéresis debe ser un número.');
      histeresis = h;
    }
    if (histeresis < 0 || histeresis * 2 >= maximo - minimo) {
      throw new ErrorValidacionUmbral(
        'La histéresis debe ser mayor o igual que 0 y menor que la mitad de la banda (máximo − mínimo).',
      );
    }
    const umbral: Umbral = {
      zona: s.zona,
      variable: def.codigo,
      minimo,
      maximo,
      histeresis,
      actualizado: this.reloj().toISOString(),
    };
    await this.repositorio.guardar(umbral);
    this.eventos.emitir('umbral.actualizado', umbral);
    return umbral;
  }
}

function aNumero(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}
