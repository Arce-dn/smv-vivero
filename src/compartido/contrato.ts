/**
 * Contrato de mensajes MQTT del SMV (Vista de información y mensajería, VP3).
 * Tópico de lecturas: vivero/{zona}/{variable}/lectura   (QoS 1)
 */

export const QOS_LECTURAS = 1 as const;
export const TOPICO_SUSCRIPCION_LECTURAS = 'vivero/+/+/lectura';

/** Mensaje que publica un nodo (real o simulado). */
export interface MensajeLectura {
  id: string; // identificador del dispositivo, p. ej. "A-hum"
  valor: number;
  unidad: string;
  ts: string; // marca de tiempo del dispositivo (ISO-8601)
  seq: number; // número de secuencia creciente por dispositivo
}

/** Lectura ya validada y normalizada dentro del servicio central. */
export interface Lectura {
  zona: string;
  variable: string;
  dispositivo: string;
  valor: number;
  unidad: string;
  seq: number;
  tsDispositivo: string;
  tsRecepcion: string;
}

/** Catálogo de variables: agregar una variable nueva es solo configuración (ASR-5). */
export interface DefinicionVariable {
  codigo: string;
  nombre: string;
  unidad: string; // unidad canónica
  min: number; // rango físico plausible
  max: number;
}

export const VARIABLES_POR_DEFECTO: DefinicionVariable[] = [
  { codigo: 'temperatura', nombre: 'Temperatura', unidad: '°C', min: -10, max: 60 },
  { codigo: 'humedad', nombre: 'Humedad relativa', unidad: '%', min: 0, max: 100 },
  { codigo: 'humedad_suelo', nombre: 'Humedad del suelo', unidad: '%', min: 0, max: 100 },
];

export const ZONAS_POR_DEFECTO = ['A', 'B', 'C'];

export function topicoLectura(zona: string, variable: string): string {
  return `vivero/${zona}/${variable}/lectura`;
}

/** Extrae zona y variable de un tópico; devuelve null si no cumple el contrato. */
export function parsearTopico(topico: string): { zona: string; variable: string } | null {
  const partes = topico.split('/');
  if (partes.length !== 4 || partes[0] !== 'vivero' || partes[3] !== 'lectura') return null;
  if (!partes[1] || !partes[2]) return null;
  return { zona: partes[1], variable: partes[2] };
}
