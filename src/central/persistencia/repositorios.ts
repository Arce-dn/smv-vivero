import type {
  AccionActuador,
  DefinicionVariable,
  Lectura,
  TipoActuador,
} from '../../compartido/contrato.js';

/* ------------------------------------------------------------------ */
/* Entidades del dominio (Vista de información, VP3)                   */
/* ------------------------------------------------------------------ */

export interface Umbral {
  zona: string;
  variable: string;
  minimo: number;
  maximo: number;
  /** Banda de histéresis: la alerta se rearma solo cuando el valor vuelve a [min+h, max−h]. */
  histeresis: number;
  actualizado: string;
}

export type TipoAlerta = 'alto' | 'bajo' | 'nodo_desconectado';
export type SeveridadAlerta = 'advertencia' | 'critica';
export type EstadoAlerta = 'activa' | 'reconocida' | 'resuelta';

/** Referencia a la lectura que originó una alerta (clave de idempotencia). */
export interface RefLectura {
  dispositivo: string;
  seq: number;
  tsDispositivo: string;
}

export interface Alerta {
  id: number;
  zona: string;
  variable: string | null;
  tipo: TipoAlerta;
  severidad: SeveridadAlerta;
  mensaje: string;
  valor: number | null;
  /** Regla que la originó, p. ej. "umbral:A/temperatura" o "disponibilidad:nodo-A". */
  regla: string;
  lectura: RefLectura | null;
  estado: EstadoAlerta;
  tsCreacion: string;
  tsReconocida: string | null;
  /** Operador que reconoció la alerta (auditoría). */
  reconocidaPor: string | null;
  tsResolucion: string | null;
}

export type NuevaAlerta = Omit<Alerta, 'id'>;

export type ModoActuador = 'automatico' | 'manual';
export type EstadoActuador = 'ON' | 'OFF' | 'desconocido';

export interface Actuador {
  id: string; // p. ej. "A-riego"
  zona: string;
  tipo: TipoActuador;
  nombre: string;
  modo: ModoActuador;
  estado: EstadoActuador;
  /** Interlocks configurables por actuador (ASR-4). */
  duracionMaxS: number;
  esperaMinS: number;
  maxActivacionesHora: number;
  ultimoCambio: string | null;
  /** Último paso de ON a OFF (base de la espera mínima entre activaciones). */
  ultimoApagado: string | null;
}

export type OrigenComando = 'automatico' | 'manual' | 'emergencia';
export type EstadoComando = 'rechazado' | 'enviado' | 'confirmado' | 'sin_confirmar' | 'fallido';

export interface Comando {
  cmdId: string;
  actuador: string;
  zona: string;
  accion: AccionActuador;
  duracionS: number | null;
  origen: OrigenComando;
  estado: EstadoComando;
  motivo: string | null;
  alertaId: number | null;
  /** Operador que emitió la orden (manual o de emergencia); null si es automática. */
  operador: string | null;
  tsEmision: string;
  tsConfirmacion: string | null;
}

/** Regla declarativa de acción (decisión D5): condición de alerta → orden a un actuador. */
export interface ReglaAccion {
  id: string;
  zona: string;
  variable: string;
  condicion: 'alto' | 'bajo';
  actuador: string;
  duracionS: number;
  /** Si es verdadero, al normalizarse la variable se apaga el actuador; si no, cumple su duración. */
  apagarAlNormalizar: boolean;
  activa: boolean;
}

export type CanalNombre = 'websocket' | 'webhook' | 'correo';

export interface Consumidor {
  id: string;
  nombre: string;
  canal: CanalNombre;
  destino: string;
  activo: boolean;
}

export interface Notificacion {
  id?: number;
  alertaId: number;
  consumidor: string;
  canal: CanalNombre;
  destino: string;
  evento: 'creada' | 'resuelta';
  estado: 'entregada' | 'fallida';
  intentos: number;
  detalle: string | null;
  ts: string;
}

/* ------------------------------------------------------------------ */
/* Puertos de persistencia (un repositorio por entidad, regla 8.2)     */
/* ------------------------------------------------------------------ */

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

export interface RepositorioAlertas {
  crear(a: NuevaAlerta): Promise<Alerta>;
  actualizar(a: Alerta): Promise<void>;
  obtener(id: number): Promise<Alerta | undefined>;
  /** Alertas no resueltas (activas o reconocidas). */
  abiertas(): Promise<Alerta[]>;
  listar(limite: number): Promise<Alerta[]>;
}

export interface RepositorioActuadores {
  listar(): Promise<Actuador[]>;
  obtener(id: string): Promise<Actuador | undefined>;
  guardar(a: Actuador): Promise<void>;
}

export interface RepositorioComandos {
  guardar(c: Comando): Promise<void>;
  actualizar(c: Comando): Promise<void>;
  obtener(cmdId: string): Promise<Comando | undefined>;
  listar(limite: number, actuador?: string): Promise<Comando[]>;
  /** Órdenes ON aceptadas (enviadas o confirmadas) de un actuador desde una fecha. */
  activacionesDesde(actuador: string, desdeIso: string): Promise<Comando[]>;
}

export interface RepositorioReglasAccion {
  listar(): Promise<ReglaAccion[]>;
  guardar(r: ReglaAccion): Promise<void>;
}

export interface RepositorioConsumidores {
  listar(): Promise<Consumidor[]>;
  guardar(c: Consumidor): Promise<void>;
}

export interface RepositorioNotificaciones {
  registrar(n: Notificacion): Promise<void>;
  listar(limite: number): Promise<Notificacion[]>;
}

/** Registro de auditoría de las acciones del operador y de los intentos de acceso (C8). */
export interface EntradaAuditoria {
  id?: number;
  ts: string;
  operador: string | null;
  ip: string;
  accion: string;
  resultado: number;
  detalle: string | null;
}

export interface RepositorioAuditoria {
  registrar(e: EntradaAuditoria): Promise<void>;
  listar(limite: number): Promise<EntradaAuditoria[]>;
}

/** Parámetros del sistema (p. ej., parada de emergencia), persistentes entre reinicios. */
export interface RepositorioParametros {
  obtener(clave: string): Promise<string | undefined>;
  guardar(clave: string, valor: string): Promise<void>;
}

export interface Catalogo {
  zonas(): string[];
  variables(): DefinicionVariable[];
}

/** Conjunto de repositorios que necesita el servicio central. */
export interface Repositorios {
  lecturas: RepositorioLecturas;
  umbrales: RepositorioUmbrales;
  alertas: RepositorioAlertas;
  actuadores: RepositorioActuadores;
  comandos: RepositorioComandos;
  reglasAccion: RepositorioReglasAccion;
  consumidores: RepositorioConsumidores;
  notificaciones: RepositorioNotificaciones;
  parametros: RepositorioParametros;
  auditoria: RepositorioAuditoria;
}

/* ------------------------------------------------------------------ */
/* Implementaciones en memoria (pruebas y modo demostración)           */
/* ------------------------------------------------------------------ */

const claveLectura = (l: { dispositivo: string; seq: number; tsDispositivo: string }) =>
  `${l.dispositivo}#${l.seq}#${l.tsDispositivo}`;

export class RepositorioLecturasMemoria implements RepositorioLecturas {
  private filas: Lectura[] = [];
  private claves = new Set<string>();

  async guardar(lectura: Lectura): Promise<boolean> {
    const k = claveLectura(lectura);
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
    const u = this.umbrales.get(`${zona}/${variable}`);
    return u ? { ...u } : undefined;
  }

  async guardar(umbral: Umbral): Promise<void> {
    this.umbrales.set(`${umbral.zona}/${umbral.variable}`, { ...umbral });
  }
}

export class RepositorioAlertasMemoria implements RepositorioAlertas {
  private filas: Alerta[] = [];
  private siguienteId = 1;

  async crear(a: NuevaAlerta): Promise<Alerta> {
    const alerta: Alerta = { ...a, id: this.siguienteId++ };
    this.filas.push(alerta);
    return { ...alerta };
  }

  async actualizar(a: Alerta): Promise<void> {
    const i = this.filas.findIndex((f) => f.id === a.id);
    if (i >= 0) this.filas[i] = { ...a };
  }

  async obtener(id: number): Promise<Alerta | undefined> {
    const a = this.filas.find((f) => f.id === id);
    return a ? { ...a } : undefined;
  }

  async abiertas(): Promise<Alerta[]> {
    return this.filas.filter((a) => a.estado !== 'resuelta').map((a) => ({ ...a }));
  }

  async listar(limite: number): Promise<Alerta[]> {
    return [...this.filas].reverse().slice(0, limite).map((a) => ({ ...a }));
  }
}

export class RepositorioActuadoresMemoria implements RepositorioActuadores {
  private mapa = new Map<string, Actuador>();

  constructor(iniciales: Actuador[] = []) {
    for (const a of iniciales) this.mapa.set(a.id, { ...a });
  }

  async listar(): Promise<Actuador[]> {
    return [...this.mapa.values()].map((a) => ({ ...a })).sort((a, b) => a.id.localeCompare(b.id));
  }

  async obtener(id: string): Promise<Actuador | undefined> {
    const a = this.mapa.get(id);
    return a ? { ...a } : undefined;
  }

  async guardar(a: Actuador): Promise<void> {
    this.mapa.set(a.id, { ...a });
  }
}

export class RepositorioComandosMemoria implements RepositorioComandos {
  private filas: Comando[] = [];

  async guardar(c: Comando): Promise<void> {
    this.filas.push({ ...c });
  }

  async actualizar(c: Comando): Promise<void> {
    const i = this.filas.findIndex((f) => f.cmdId === c.cmdId);
    if (i >= 0) this.filas[i] = { ...c };
  }

  async obtener(cmdId: string): Promise<Comando | undefined> {
    const c = this.filas.find((f) => f.cmdId === cmdId);
    return c ? { ...c } : undefined;
  }

  async listar(limite: number, actuador?: string): Promise<Comando[]> {
    return [...this.filas]
      .reverse()
      .filter((c) => !actuador || c.actuador === actuador)
      .slice(0, limite)
      .map((c) => ({ ...c }));
  }

  async activacionesDesde(actuador: string, desdeIso: string): Promise<Comando[]> {
    return this.filas
      .filter(
        (c) =>
          c.actuador === actuador &&
          c.accion === 'ON' &&
          (c.estado === 'enviado' || c.estado === 'confirmado' || c.estado === 'sin_confirmar') &&
          c.tsEmision >= desdeIso,
      )
      .map((c) => ({ ...c }));
  }
}

export class RepositorioReglasAccionMemoria implements RepositorioReglasAccion {
  private mapa = new Map<string, ReglaAccion>();

  constructor(iniciales: ReglaAccion[] = []) {
    for (const r of iniciales) this.mapa.set(r.id, { ...r });
  }

  async listar(): Promise<ReglaAccion[]> {
    return [...this.mapa.values()].map((r) => ({ ...r })).sort((a, b) => a.id.localeCompare(b.id));
  }

  async guardar(r: ReglaAccion): Promise<void> {
    this.mapa.set(r.id, { ...r });
  }
}

export class RepositorioConsumidoresMemoria implements RepositorioConsumidores {
  private mapa = new Map<string, Consumidor>();

  constructor(iniciales: Consumidor[] = []) {
    for (const c of iniciales) this.mapa.set(c.id, { ...c });
  }

  async listar(): Promise<Consumidor[]> {
    return [...this.mapa.values()].map((c) => ({ ...c })).sort((a, b) => a.id.localeCompare(b.id));
  }

  async guardar(c: Consumidor): Promise<void> {
    this.mapa.set(c.id, { ...c });
  }
}

export class RepositorioNotificacionesMemoria implements RepositorioNotificaciones {
  readonly filas: Notificacion[] = [];
  private siguienteId = 1;

  async registrar(n: Notificacion): Promise<void> {
    this.filas.push({ ...n, id: this.siguienteId++ });
  }

  async listar(limite: number): Promise<Notificacion[]> {
    return [...this.filas].reverse().slice(0, limite);
  }
}

export class RepositorioAuditoriaMemoria implements RepositorioAuditoria {
  readonly filas: EntradaAuditoria[] = [];
  private siguienteId = 1;

  async registrar(e: EntradaAuditoria): Promise<void> {
    this.filas.push({ ...e, id: this.siguienteId++ });
    if (this.filas.length > 5000) this.filas.shift();
  }

  async listar(limite: number): Promise<EntradaAuditoria[]> {
    return [...this.filas].reverse().slice(0, limite);
  }
}

export class RepositorioParametrosMemoria implements RepositorioParametros {
  private mapa = new Map<string, string>();

  async obtener(clave: string): Promise<string | undefined> {
    return this.mapa.get(clave);
  }

  async guardar(clave: string, valor: string): Promise<void> {
    this.mapa.set(clave, valor);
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
