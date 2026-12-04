/**
 * Contrato de mensajes MQTT del SMV (Vista de información y mensajería, VP3).
 *
 *   vivero/{zona}/{variable}/lectura     Nodo → sistema   QoS 1
 *   vivero/{zona}/{actuador}/comando     Sistema → nodo   QoS 1
 *   vivero/{zona}/{actuador}/estado      Nodo → sistema   QoS 1, retenido
 *   vivero/{nodo}/disponibilidad         Nodo → sistema   QoS 1, retenido (última voluntad)
 */

export const QOS_LECTURAS = 1 as const;
export const TOPICO_SUSCRIPCION_LECTURAS = 'vivero/+/+/lectura';
export const TOPICO_SUSCRIPCION_ESTADOS = 'vivero/+/+/estado';
export const TOPICO_SUSCRIPCION_DISPONIBILIDAD = 'vivero/+/disponibilidad';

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

/** Tipos de actuador del prototipo. */
export type TipoActuador = 'riego' | 'ventilacion';
export const TIPOS_ACTUADOR: TipoActuador[] = ['riego', 'ventilacion'];
export type AccionActuador = 'ON' | 'OFF';

/** Orden que el sistema envía a un actuador. */
export interface MensajeComando {
  cmd_id: string;
  accion: AccionActuador;
  duracion_s: number | null; // obligatorio para ON
}

/** Estado que informa el nodo tras ejecutar (o finalizar) una orden. */
export interface MensajeEstado {
  cmd_id: string | null;
  estado: AccionActuador;
  ts: string;
}

export function topicoLectura(zona: string, variable: string): string {
  return `vivero/${zona}/${variable}/lectura`;
}

export function topicoComando(zona: string, actuador: string): string {
  return `vivero/${zona}/${actuador}/comando`;
}

export function topicoEstado(zona: string, actuador: string): string {
  return `vivero/${zona}/${actuador}/estado`;
}

export function topicoDisponibilidad(nodo: string): string {
  return `vivero/${nodo}/disponibilidad`;
}

export function idNodo(zona: string): string {
  return `nodo-${zona}`;
}

export function idActuador(zona: string, tipo: string): string {
  return `${zona}-${tipo}`;
}

/** Extrae zona y variable de un tópico; devuelve null si no cumple el contrato. */
export function parsearTopico(topico: string): { zona: string; variable: string } | null {
  const partes = topico.split('/');
  if (partes.length !== 4 || partes[0] !== 'vivero' || partes[3] !== 'lectura') return null;
  if (!partes[1] || !partes[2]) return null;
  return { zona: partes[1], variable: partes[2] };
}

/** Extrae zona y actuador de un tópico de comando o estado. */
export function parsearTopicoActuador(
  topico: string,
  sufijo: 'comando' | 'estado',
): { zona: string; actuador: string } | null {
  const partes = topico.split('/');
  if (partes.length !== 4 || partes[0] !== 'vivero' || partes[3] !== sufijo) return null;
  if (!partes[1] || !partes[2]) return null;
  return { zona: partes[1], actuador: partes[2] };
}

/** Extrae el identificador de nodo de un tópico de disponibilidad. */
export function parsearTopicoDisponibilidad(topico: string): string | null {
  const partes = topico.split('/');
  if (partes.length !== 3 || partes[0] !== 'vivero' || partes[2] !== 'disponibilidad' || !partes[1]) {
    return null;
  }
  return partes[1];
}
