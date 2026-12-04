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
  histeresis?: number;
  actualizado: string;
}

export interface AlertaPanel {
  id: number;
  zona: string;
  variable: string | null;
  tipo: 'alto' | 'bajo' | 'nodo_desconectado';
  severidad: 'advertencia' | 'critica';
  mensaje: string;
  valor: number | null;
  regla: string;
  estado: 'activa' | 'reconocida' | 'resuelta';
  tsCreacion: string;
  tsReconocida: string | null;
  reconocidaPor?: string | null;
  tsResolucion: string | null;
}

export interface ActuadorPanel {
  id: string;
  zona: string;
  tipo: 'riego' | 'ventilacion';
  nombre: string;
  modo: 'automatico' | 'manual';
  estado: 'ON' | 'OFF' | 'desconocido';
  duracionMaxS: number;
  esperaMinS: number;
  maxActivacionesHora: number;
  ultimoCambio: string | null;
  ultimoApagado?: string | null;
}

export interface ComandoPanel {
  cmdId: string;
  actuador: string;
  accion: 'ON' | 'OFF';
  duracionS: number | null;
  origen: 'automatico' | 'manual' | 'emergencia';
  estado: 'rechazado' | 'enviado' | 'confirmado' | 'sin_confirmar' | 'fallido';
  motivo: string | null;
  operador?: string | null;
  tsEmision: string;
}

export interface NodoPanel {
  nodo: string;
  zona: string | null;
  estado: 'online' | 'offline';
  ts: string;
}

export interface EstadoPanel {
  lecturas: Record<string, LecturaPanel>; // clave "zona/variable"
  umbrales: Record<string, UmbralPanel>;
  alertas: Record<number, AlertaPanel>; // solo abiertas (activas o reconocidas)
  actuadores: Record<string, ActuadorPanel>;
  comandos: ComandoPanel[]; // más reciente primero
  nodos: Record<string, NodoPanel>;
  parada: boolean;
}

export type MensajeWs =
  | { tipo: 'lectura'; datos: LecturaPanel }
  | { tipo: 'umbral'; datos: UmbralPanel }
  | { tipo: 'alerta'; datos: AlertaPanel; evento?: string }
  | { tipo: 'actuador'; datos: ActuadorPanel }
  | { tipo: 'comando'; datos: ComandoPanel }
  | { tipo: 'nodo'; datos: NodoPanel }
  | { tipo: 'parada'; datos: { activa: boolean } }
  | { tipo: 'notificacion'; datos: unknown };

export const clave = (zona: string, variable: string) => `${zona}/${variable}`;

export const MAX_COMANDOS = 30;

export function estadoVacio(): EstadoPanel {
  return { lecturas: {}, umbrales: {}, alertas: {}, actuadores: {}, comandos: [], nodos: {}, parada: false };
}

export function evaluarEstado(valor: number, u: UmbralPanel | undefined): Estado {
  if (!u) return 'sin_umbral';
  if (valor < u.minimo) return 'bajo';
  if (valor > u.maximo) return 'alto';
  return 'normal';
}

export interface DatosIniciales {
  lecturas: LecturaPanel[];
  umbrales: UmbralPanel[];
  alertas?: AlertaPanel[];
  actuadores?: ActuadorPanel[];
  comandos?: ComandoPanel[];
  nodos?: NodoPanel[];
  paradaEmergencia?: boolean;
}

export function estadoInicial(d: DatosIniciales): EstadoPanel {
  const e = estadoVacio();
  for (const u of d.umbrales) e.umbrales[clave(u.zona, u.variable)] = u;
  for (const l of d.lecturas) e.lecturas[clave(l.zona, l.variable)] = l;
  for (const a of d.alertas ?? []) if (a.estado !== 'resuelta') e.alertas[a.id] = a;
  for (const a of d.actuadores ?? []) e.actuadores[a.id] = a;
  for (const n of d.nodos ?? []) e.nodos[n.nodo] = n;
  e.comandos = (d.comandos ?? []).slice(0, MAX_COMANDOS);
  e.parada = d.paradaEmergencia ?? false;
  return e;
}

/** Aplica un mensaje recibido por WebSocket al estado del panel (función pura). */
export function aplicarMensaje(estado: EstadoPanel, m: MensajeWs): EstadoPanel {
  switch (m.tipo) {
    case 'lectura': {
      const k = clave(m.datos.zona, m.datos.variable);
      const previa = estado.lecturas[k];
      // Las lecturas tardías (almacenar y reenviar) no reemplazan a una más reciente.
      if (previa && previa.tsDispositivo > m.datos.tsDispositivo) return estado;
      return { ...estado, lecturas: { ...estado.lecturas, [k]: m.datos } };
    }
    case 'umbral': {
      const k = clave(m.datos.zona, m.datos.variable);
      const umbrales = { ...estado.umbrales, [k]: m.datos };
      const l = estado.lecturas[k];
      const lecturas = l
        ? { ...estado.lecturas, [k]: { ...l, estado: evaluarEstado(l.valor, m.datos) } }
        : estado.lecturas;
      return { ...estado, lecturas, umbrales };
    }
    case 'alerta': {
      const alertas = { ...estado.alertas };
      if (m.datos.estado === 'resuelta') delete alertas[m.datos.id];
      else alertas[m.datos.id] = m.datos;
      return { ...estado, alertas };
    }
    case 'actuador':
      return { ...estado, actuadores: { ...estado.actuadores, [m.datos.id]: m.datos } };
    case 'comando': {
      const resto = estado.comandos.filter((c) => c.cmdId !== m.datos.cmdId);
      const existia = resto.length !== estado.comandos.length;
      const comandos = existia
        ? estado.comandos.map((c) => (c.cmdId === m.datos.cmdId ? m.datos : c))
        : [m.datos, ...estado.comandos].slice(0, MAX_COMANDOS);
      return { ...estado, comandos };
    }
    case 'nodo':
      return { ...estado, nodos: { ...estado.nodos, [m.datos.nodo]: m.datos } };
    case 'parada':
      return { ...estado, parada: m.datos.activa };
    default:
      return estado;
  }
}

/** Alertas abiertas ordenadas: críticas primero, luego activas antes que reconocidas, más recientes arriba. */
export function alertasOrdenadas(e: EstadoPanel): AlertaPanel[] {
  const peso = (a: AlertaPanel) => (a.severidad === 'critica' ? 0 : 2) + (a.estado === 'activa' ? 0 : 1);
  return Object.values(e.alertas).sort((a, b) => peso(a) - peso(b) || b.tsCreacion.localeCompare(a.tsCreacion));
}

/** Validación del formulario de umbrales en el cliente (el servidor vuelve a validar). */
export function validarUmbral(minimo: string, maximo: string, histeresis = ''): string | null {
  if (minimo.trim() === '' || maximo.trim() === '') return 'Ingrese el mínimo y el máximo.';
  const a = Number(minimo);
  const b = Number(maximo);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'El mínimo y el máximo deben ser números.';
  if (a >= b) return 'El mínimo debe ser menor que el máximo.';
  if (histeresis.trim() !== '') {
    const h = Number(histeresis);
    if (!Number.isFinite(h) || h < 0 || h * 2 >= b - a) {
      return 'La histéresis debe ser ≥ 0 y menor que la mitad de la banda.';
    }
  }
  return null;
}

/** Validación de la duración de una orden manual frente al máximo del actuador. */
export function validarDuracion(texto: string, maximo: number): string | null {
  const d = Number(texto);
  if (texto.trim() === '' || !Number.isInteger(d) || d <= 0) return 'La duración debe ser un entero de segundos mayor que 0.';
  if (d > maximo) return `La duración máxima de este actuador es ${maximo} s.`;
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

export const ETIQUETA_COMANDO: Record<ComandoPanel['estado'], string> = {
  rechazado: 'Rechazado',
  enviado: 'Enviado',
  confirmado: 'Confirmado',
  sin_confirmar: 'Sin confirmar',
  fallido: 'Fallido',
};

export const ETIQUETA_ORIGEN: Record<ComandoPanel['origen'], string> = {
  automatico: 'Automático',
  manual: 'Manual',
  emergencia: 'Emergencia',
};

/** Indicadores del resumen superior del panel. */
export function indicadores(e: EstadoPanel, zonas: string[]) {
  const alertas = Object.values(e.alertas);
  const actuadores = Object.values(e.actuadores);
  return {
    zonasEnLinea: zonas.filter((z) => e.nodos[`nodo-${z}`]?.estado === 'online').length,
    zonas: zonas.length,
    alertasAbiertas: alertas.length,
    alertasCriticas: alertas.filter((a) => a.severidad === 'critica').length,
    sinReconocer: alertas.filter((a) => a.estado === 'activa').length,
    actuadoresEncendidos: actuadores.filter((a) => a.estado === 'ON').length,
    actuadores: actuadores.length,
    enManual: actuadores.filter((a) => a.modo === 'manual').length,
  };
}

/** Fecha y hora local corta: "01/12 22:15:03". */
export function fechaCorta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Tiempo restante legible hasta una fecha: "7 h 52 min", "12 min", "vencida". */
export function tiempoRestante(iso: string, ahora: Date = new Date()): string {
  const s = Math.floor((Date.parse(iso) - ahora.getTime()) / 1000);
  if (s <= 0) return 'vencida';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
}

/** Filtra correos del buzón por texto libre y categoría. */
export function filtrarCorreos<T extends { asunto: string; cuerpo: string; para: string; severidad: string; evento: string }>(
  correos: T[],
  texto: string,
  categoria: 'todos' | 'criticas' | 'resueltas',
): T[] {
  const q = texto.trim().toLowerCase();
  return correos.filter((c) => {
    if (categoria === 'criticas' && !(c.severidad === 'critica' && c.evento === 'creada')) return false;
    if (categoria === 'resueltas' && c.evento !== 'resuelta') return false;
    return !q || `${c.asunto} ${c.cuerpo} ${c.para}`.toLowerCase().includes(q);
  });
}

export const NOMBRE_ACTUADOR: Record<'riego' | 'ventilacion', string> = { riego: 'Riego', ventilacion: 'Ventilación' };
