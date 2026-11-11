import {
  parsearTopico,
  type DefinicionVariable,
  type Lectura,
} from '../../compartido/contrato.js';

export type ResultadoValidacion =
  | { ok: true; lectura: Lectura }
  | { ok: false; motivo: string };

/** Conversión de unidades alternativas a la unidad canónica de cada variable. */
const CONVERSIONES: Record<string, Record<string, (v: number) => number>> = {
  temperatura: {
    '°C': (v) => v,
    C: (v) => v,
    '°F': (v) => ((v - 32) * 5) / 9,
    F: (v) => ((v - 32) * 5) / 9,
  },
};

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Filtro de validación y normalización del pipeline de ingesta.
 * Verifica tópico, esquema JSON, variable registrada, unidad y rango plausible.
 */
export class ValidadorLecturas {
  constructor(
    private readonly variables: () => DefinicionVariable[],
    private readonly zonas: () => string[],
  ) {}

  validar(topico: string, payload: string, tsRecepcion: Date): ResultadoValidacion {
    const partes = parsearTopico(topico);
    if (!partes) return { ok: false, motivo: `tópico fuera de contrato: ${topico}` };
    if (!this.zonas().includes(partes.zona)) {
      return { ok: false, motivo: `zona no registrada: ${partes.zona}` };
    }
    const def = this.variables().find((v) => v.codigo === partes.variable);
    if (!def) return { ok: false, motivo: `variable no registrada: ${partes.variable}` };

    let m: unknown;
    try {
      m = JSON.parse(payload);
    } catch {
      return { ok: false, motivo: 'payload no es JSON válido' };
    }
    if (typeof m !== 'object' || m === null) return { ok: false, motivo: 'payload no es un objeto' };
    const o = m as Record<string, unknown>;

    if (typeof o.id !== 'string' || o.id.trim() === '') return { ok: false, motivo: 'campo id inválido' };
    if (typeof o.valor !== 'number' || !Number.isFinite(o.valor)) {
      return { ok: false, motivo: 'campo valor inválido' };
    }
    if (typeof o.unidad !== 'string') return { ok: false, motivo: 'campo unidad inválido' };
    if (typeof o.ts !== 'string' || !ISO_8601.test(o.ts) || Number.isNaN(Date.parse(o.ts))) {
      return { ok: false, motivo: 'campo ts inválido (se espera ISO-8601)' };
    }
    if (typeof o.seq !== 'number' || !Number.isInteger(o.seq) || o.seq < 0) {
      return { ok: false, motivo: 'campo seq inválido' };
    }

    let valor = o.valor;
    if (o.unidad !== def.unidad) {
      const conv = CONVERSIONES[def.codigo]?.[o.unidad];
      if (!conv) return { ok: false, motivo: `unidad ${o.unidad} no admitida para ${def.codigo}` };
      valor = Math.round(conv(valor) * 100) / 100;
    }
    if (valor < def.min || valor > def.max) {
      return { ok: false, motivo: `valor ${valor} fuera del rango físico de ${def.codigo}` };
    }

    return {
      ok: true,
      lectura: {
        zona: partes.zona,
        variable: def.codigo,
        dispositivo: o.id,
        valor,
        unidad: def.unidad,
        seq: o.seq,
        tsDispositivo: new Date(o.ts).toISOString(),
        tsRecepcion: tsRecepcion.toISOString(),
      },
    };
  }
}
