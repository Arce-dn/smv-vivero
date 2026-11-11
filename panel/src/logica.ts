/**
 * Lógica pura del panel (sin React ni DOM) para poder probarla con TDD.
 */
export type Estado = 'normal' | 'bajo' | 'alto' | 'sin_umbral';

export interface LecturaPanel {
  zona: string;
  variable: string;
  dispositivo: string;
  valor: number;
  unidad: string;
  seq: number;
  tsDispositivo: string;
  estado: Estado;
}

export interface UmbralPanel {
  zona: string;
  variable: string;
  minimo: number;
  maximo: number;
  actualizado: string;
}

export interface EstadoPanel {
  lecturas: Record<string, LecturaPanel>; // clave "zona/variable"
  umbrales: Record<string, UmbralPanel>;
}

export type MensajeWs =
  | { tipo: 'lectura'; datos: LecturaPanel }
  | { tipo: 'umbral'; datos: UmbralPanel };

export const clave = (zona: string, variable: string) => `${zona}/${variable}`;

export function evaluarEstado(valor: number, u: UmbralPanel | undefined): Estado {
  if (!u) return 'sin_umbral';
  if (valor < u.minimo) return 'bajo';
  if (valor > u.maximo) return 'alto';
  return 'normal';
}

export function estadoInicial(lecturas: LecturaPanel[], umbrales: UmbralPanel[]): EstadoPanel {
  const e: EstadoPanel = { lecturas: {}, umbrales: {} };
  for (const u of umbrales) e.umbrales[clave(u.zona, u.variable)] = u;
  for (const l of lecturas) e.lecturas[clave(l.zona, l.variable)] = l;
  return e;
}

/** Aplica un mensaje recibido por WebSocket al estado del panel (función pura). */
export function aplicarMensaje(estado: EstadoPanel, m: MensajeWs): EstadoPanel {
  if (m.tipo === 'lectura') {
    const k = clave(m.datos.zona, m.datos.variable);
    const previa = estado.lecturas[k];
    // Las lecturas tardías (almacenar y reenviar) no reemplazan a una más reciente.
    if (previa && previa.tsDispositivo > m.datos.tsDispositivo) return estado;
    return { ...estado, lecturas: { ...estado.lecturas, [k]: m.datos } };
  }
  const k = clave(m.datos.zona, m.datos.variable);
  const umbrales = { ...estado.umbrales, [k]: m.datos };
  const l = estado.lecturas[k];
  const lecturas = l
    ? { ...estado.lecturas, [k]: { ...l, estado: evaluarEstado(l.valor, m.datos) } }
    : estado.lecturas;
  return { lecturas, umbrales };
}

/** Validación del formulario de umbrales en el cliente (el servidor vuelve a validar). */
export function validarUmbral(minimo: string, maximo: string): string | null {
  if (minimo.trim() === '' || maximo.trim() === '') return 'Ingrese el mínimo y el máximo.';
  const a = Number(minimo);
  const b = Number(maximo);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'El mínimo y el máximo deben ser números.';
  if (a >= b) return 'El mínimo debe ser menor que el máximo.';
  return null;
}

export function haceCuanto(iso: string, ahora: Date = new Date()): string {
  const s = Math.max(0, Math.round((ahora.getTime() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `hace ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `hace ${m} min`;
  return `hace ${Math.floor(m / 60)} h`;
}

export const ETIQUETA_ESTADO: Record<Estado, string> = {
  normal: 'Normal',
  bajo: 'Bajo',
  alto: 'Alto',
  sin_umbral: 'Sin umbral',
};
