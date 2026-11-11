import type { DefinicionVariable, Lectura } from '../../compartido/contrato.js';

export interface Umbral {
  zona: string;
  variable: string;
  minimo: number;
  maximo: number;
  actualizado: string;
}

export interface RepositorioLecturas {
  /** Inserta la lectura; devuelve false si (dispositivo, seq, tsDispositivo) ya existía. */
  guardar(lectura: Lectura): Promise<boolean>;
  /** Historial de una zona y variable, del más reciente al más antiguo. */
  historial(zona: string, variable: string, limite: number): Promise<Lectura[]>;
  /** Última lectura de cada combinación zona–variable. */
  ultimas(): Promise<Lectura[]>;
  contar(): Promise<number>;
}

export interface RepositorioUmbrales {
  listar(): Promise<Umbral[]>;
  obtener(zona: string, variable: string): Promise<Umbral | undefined>;
  guardar(umbral: Umbral): Promise<void>;
}

export interface Catalogo {
  zonas(): string[];
  variables(): DefinicionVariable[];
}

const clave = (l: { dispositivo: string; seq: number; tsDispositivo: string }) =>
  `${l.dispositivo}#${l.seq}#${l.tsDispositivo}`;

/** Implementación en memoria (pruebas y modo demostración). */
export class RepositorioLecturasMemoria implements RepositorioLecturas {
  private filas: Lectura[] = [];
  private claves = new Set<string>();

  async guardar(lectura: Lectura): Promise<boolean> {
    const k = clave(lectura);
    if (this.claves.has(k)) return false; // equivalente a UNIQUE(dispositivo, seq, ts_dispositivo)
    this.claves.add(k);
    this.filas.push({ ...lectura });
    return true;
  }

  async historial(zona: string, variable: string, limite: number): Promise<Lectura[]> {
    return this.filas
      .filter((l) => l.zona === zona && l.variable === variable)
      .sort((a, b) => b.tsDispositivo.localeCompare(a.tsDispositivo) || b.seq - a.seq)
      .slice(0, limite);
  }

  async ultimas(): Promise<Lectura[]> {
    const mapa = new Map<string, Lectura>();
    for (const l of this.filas) {
      const k = `${l.zona}/${l.variable}`;
      const previa = mapa.get(k);
      if (!previa || l.tsDispositivo >= previa.tsDispositivo) mapa.set(k, l);
    }
    return [...mapa.values()];
  }

  async contar(): Promise<number> {
    return this.filas.length;
  }
}

export class RepositorioUmbralesMemoria implements RepositorioUmbrales {
  private umbrales = new Map<string, Umbral>();

  async listar(): Promise<Umbral[]> {
    return [...this.umbrales.values()].sort(
      (a, b) => a.zona.localeCompare(b.zona) || a.variable.localeCompare(b.variable),
    );
  }

  async obtener(zona: string, variable: string): Promise<Umbral | undefined> {
    return this.umbrales.get(`${zona}/${variable}`);
  }

  async guardar(umbral: Umbral): Promise<void> {
    this.umbrales.set(`${umbral.zona}/${umbral.variable}`, { ...umbral });
  }
}

export class CatalogoMemoria implements Catalogo {
  constructor(
    private readonly _zonas: string[],
    private readonly _variables: DefinicionVariable[],
  ) {}
  zonas(): string[] {
    return this._zonas;
  }
  variables(): DefinicionVariable[] {
    return this._variables;
  }
}
