import { randomUUID } from 'node:crypto';
import type { BusMensajes } from '../../compartido/bus.js';
import {
  idActuador,
  parsearTopicoActuador,
  topicoComando,
  TOPICO_SUSCRIPCION_ESTADOS,
  type AccionActuador,
  type MensajeComando,
} from '../../compartido/contrato.js';
import type { BusEventos } from '../eventos.js';
import type {
  Actuador,
  Comando,
  ModoActuador,
  OrigenComando,
  RepositorioActuadores,
  RepositorioComandos,
  RepositorioParametros,
} from '../persistencia/repositorios.js';

export class ErrorControl extends Error {
  constructor(
    message: string,
    readonly codigo: 404 | 422,
  ) {
    super(message);
  }
}

export type ResultadoInterlock = { ok: true } | { ok: false; motivo: string };

export interface ContextoInterlock {
  paradaActiva: boolean;
  ordenEnCurso: boolean;
  activacionesUltimaHora: number;
  ahora: Date;
}

/**
 * Interlocks de seguridad de actuación (ASR-4, decisión D6). Función pura:
 *  1. Apagar (OFF) siempre está permitido: es el estado seguro.
 *  2. Con la parada de emergencia activa no se permite encender.
 *  3. En modo manual se bloquean las órdenes automáticas; en modo automático,
 *     las manuales (el operador primero toma el control).
 *  4. La duración es obligatoria, positiva y no puede exceder la duración máxima.
 *  5. No se enciende un actuador ya encendido o con una orden en curso.
 *  6. Espera mínima desde el último apagado (evita ciclos cortos).
 *  7. Máximo de activaciones por hora.
 */
export function verificarInterlocks(
  a: Actuador,
  accion: AccionActuador,
  duracionS: number | null,
  origen: OrigenComando,
  ctx: ContextoInterlock,
): ResultadoInterlock {
  if (accion === 'OFF') return { ok: true };
  if (ctx.paradaActiva) return { ok: false, motivo: 'Parada de emergencia activa: solo se permite apagar.' };
  if (origen === 'automatico' && a.modo === 'manual') {
    return { ok: false, motivo: 'El actuador está en modo manual: se bloquean las órdenes automáticas.' };
  }
  if (origen === 'manual' && a.modo === 'automatico') {
    return { ok: false, motivo: 'El actuador está en modo automático: cámbielo a manual para accionarlo.' };
  }
  if (duracionS === null || !Number.isFinite(duracionS) || duracionS <= 0 || !Number.isInteger(duracionS)) {
    return { ok: false, motivo: 'La duración debe ser un número entero de segundos mayor que 0.' };
  }
  if (duracionS > a.duracionMaxS) {
    return { ok: false, motivo: `La duración (${duracionS} s) excede el máximo permitido (${a.duracionMaxS} s).` };
  }
  if (a.estado === 'ON') return { ok: false, motivo: 'El actuador ya está encendido.' };
  if (ctx.ordenEnCurso) return { ok: false, motivo: 'Hay una orden de encendido en curso sin confirmar.' };
  if (a.ultimoApagado) {
    const transcurrido = (ctx.ahora.getTime() - Date.parse(a.ultimoApagado)) / 1000;
    if (transcurrido < a.esperaMinS) {
      return {
        ok: false,
        motivo: `Debe esperar ${Math.ceil(a.esperaMinS - transcurrido)} s más desde el último apagado (espera mínima de ${a.esperaMinS} s).`,
      };
    }
  }
  if (ctx.activacionesUltimaHora >= a.maxActivacionesHora) {
    return { ok: false, motivo: `Se alcanzó el máximo de ${a.maxActivacionesHora} activaciones por hora.` };
  }
  return { ok: true };
}

export interface SolicitudComando {
  actuador: string;
  accion: unknown;
  duracionS?: unknown;
  origen: OrigenComando;
  alertaId?: number | null;
  observacion?: string;
  operador?: string | null;
}

const CLAVE_PARADA = 'parada_emergencia';

/**
 * Control de actuadores (HU-07, HU-08). Toda orden —automática, manual o de
 * emergencia— pasa por los interlocks, se registra con su origen y resultado y,
 * si se acepta, se publica por MQTT. El nodo confirma con un mensaje de estado.
 * Además, un temporizador de vigilancia apaga el actuador si el nodo no lo hace
 * al cumplirse la duración (defensa en profundidad junto con el tope local del nodo).
 */
export class ServicioControl {
  private paradaActiva = false;
  private colas = new Map<string, Promise<unknown>>();
  private temporizadores = new Set<NodeJS.Timeout>();
  /** Orden ON enviada y aún sin confirmar, por actuador. */
  private enCurso = new Map<string, string>();

  constructor(
    private readonly bus: BusMensajes,
    private readonly actuadores: RepositorioActuadores,
    private readonly comandos: RepositorioComandos,
    private readonly parametros: RepositorioParametros,
    private readonly eventos: BusEventos,
    private readonly reloj: () => Date = () => new Date(),
    private readonly opciones: { confirmacionMs?: number; margenVigilanciaS?: number } = {},
  ) {}

  async iniciar(): Promise<void> {
    this.paradaActiva = (await this.parametros.obtener(CLAVE_PARADA)) === 'true';
    await this.bus.suscribir(TOPICO_SUSCRIPCION_ESTADOS, (t, p) => this.procesarEstado(t, p));
  }

  detener(): void {
    for (const t of this.temporizadores) clearTimeout(t);
    this.temporizadores.clear();
  }

  get parada(): boolean {
    return this.paradaActiva;
  }

  listar(): Promise<Actuador[]> {
    return this.actuadores.listar();
  }

  obtener(id: string): Promise<Actuador | undefined> {
    return this.actuadores.obtener(id);
  }

  listarComandos(limite: number, actuador?: string): Promise<Comando[]> {
    return this.comandos.listar(limite, actuador);
  }

  private serie<T>(actuador: string, fn: () => Promise<T>): Promise<T> {
    const previa = this.colas.get(actuador) ?? Promise.resolve();
    const r = previa.then(fn, fn);
    this.colas.set(actuador, r.catch(() => undefined));
    return r;
  }

  private async contexto(a: Actuador): Promise<ContextoInterlock> {
    const ahora = this.reloj();
    const desde = new Date(ahora.getTime() - 3600_000).toISOString();
    return {
      paradaActiva: this.paradaActiva,
      ordenEnCurso: this.enCurso.has(a.id),
      activacionesUltimaHora: (await this.comandos.activacionesDesde(a.id, desde)).length,
      ahora,
    };
  }

  ordenar(s: SolicitudComando): Promise<Comando> {
    return this.serie(s.actuador, async () => (await this.ordenarEnSerie(s, false))!);
  }

  /**
   * Igual que ordenar(), pero si los interlocks no lo permiten no registra un rechazo
   * (lo usa el control automático al reintentar mientras persiste una condición).
   */
  intentar(s: SolicitudComando): Promise<Comando | null> {
    return this.serie(s.actuador, () => this.ordenarEnSerie(s, true));
  }

  private async ordenarEnSerie(s: SolicitudComando, silenciarRechazo: boolean): Promise<Comando | null> {
    const a = await this.actuadores.obtener(s.actuador);
    if (!a) throw new ErrorControl('El actuador no existe.', 404);
    if (s.accion !== 'ON' && s.accion !== 'OFF') throw new ErrorControl('La acción debe ser ON u OFF.', 422);
    const accion = s.accion;
    let duracionS: number | null = null;
    if (accion === 'ON') {
      const n = typeof s.duracionS === 'string' && s.duracionS.trim() !== '' ? Number(s.duracionS) : s.duracionS;
      duracionS = typeof n === 'number' ? n : null;
    }
    const r = verificarInterlocks(a, accion, duracionS, s.origen, await this.contexto(a));
    if (!r.ok && silenciarRechazo) return null;
    const c: Comando = {
      cmdId: randomUUID(),
      actuador: a.id,
      zona: a.zona,
      accion,
      duracionS,
      origen: s.origen,
      estado: r.ok ? 'enviado' : 'rechazado',
      motivo: r.ok ? (s.observacion ?? null) : r.motivo,
      alertaId: s.alertaId ?? null,
      operador: s.operador ?? null,
      tsEmision: this.reloj().toISOString(),
      tsConfirmacion: null,
    };
    if (!r.ok) {
      await this.comandos.guardar(c);
      this.eventos.emitir('comando.registrado', c);
      console.warn(`[control] orden ${accion} a ${a.id} rechazada (${s.origen}): ${r.motivo}`);
      return c;
    }
    // Se registra antes de publicar para que la confirmación del nodo encuentre el comando.
    await this.comandos.guardar(c);
    if (accion === 'ON') this.enCurso.set(a.id, c.cmdId);
    const mensaje: MensajeComando = { cmd_id: c.cmdId, accion, duracion_s: duracionS };
    try {
      await this.bus.publicar(topicoComando(a.zona, a.tipo), JSON.stringify(mensaje), 1);
    } catch (e) {
      if (this.enCurso.get(a.id) === c.cmdId) this.enCurso.delete(a.id);
      const fallido: Comando = { ...c, estado: 'fallido', motivo: `No se pudo publicar: ${(e as Error).message}` };
      await this.comandos.actualizar(fallido);
      this.eventos.emitir('comando.registrado', fallido);
      return fallido;
    }
    const actual = (await this.comandos.obtener(c.cmdId)) ?? c;
    this.eventos.emitir('comando.registrado', actual);
    if (actual.estado === 'enviado') this.vigilarConfirmacion(actual);
    if (accion === 'ON' && duracionS) this.vigilarDuracion(a.id, c.cmdId, duracionS);
    return actual;
  }

  private programar(ms: number, fn: () => Promise<void>): void {
    const t = setTimeout(() => {
      this.temporizadores.delete(t);
      fn().catch((e) => console.error('[control] error en temporizador:', e));
    }, ms);
    t.unref?.();
    this.temporizadores.add(t);
  }

  private vigilarConfirmacion(c: Comando): void {
    this.programar(this.opciones.confirmacionMs ?? 10_000, async () => {
      const actual = await this.comandos.obtener(c.cmdId);
      if (actual?.estado !== 'enviado') return;
      const sin: Comando = { ...actual, estado: 'sin_confirmar' };
      await this.comandos.actualizar(sin);
      if (this.enCurso.get(c.actuador) === c.cmdId) this.enCurso.delete(c.actuador);
      this.eventos.emitir('comando.registrado', sin);
    });
  }

  /** Vigilancia de duración: si el actuador sigue encendido por esta orden tras la duración + margen, se apaga. */
  private vigilarDuracion(actuador: string, cmdId: string, duracionS: number): void {
    const margen = this.opciones.margenVigilanciaS ?? 5;
    this.programar((duracionS + margen) * 1000, async () => {
      const a = await this.actuadores.obtener(actuador);
      const ultimos = await this.comandos.listar(1, actuador);
      if (a?.estado === 'ON' && ultimos[0]?.cmdId === cmdId) {
        await this.ordenar({
          actuador,
          accion: 'OFF',
          origen: 'automatico',
          observacion: 'Vigilancia: duración máxima cumplida sin apagado del nodo.',
        });
      }
    });
  }

  /** Mensaje de estado publicado por el nodo: actualiza el actuador y confirma la orden. */
  async procesarEstado(topico: string, payload: string): Promise<void> {
    const t = parsearTopicoActuador(topico, 'estado');
    if (!t) return;
    let m: { cmd_id?: unknown; estado?: unknown; ts?: unknown };
    try {
      m = JSON.parse(payload);
    } catch {
      return;
    }
    if (m.estado !== 'ON' && m.estado !== 'OFF') return;
    const id = idActuador(t.zona, t.actuador);
    await this.serie(`estado:${id}`, async () => {
      const a = await this.actuadores.obtener(id);
      if (!a) return;
      const ts = typeof m.ts === 'string' && !Number.isNaN(Date.parse(m.ts)) ? m.ts : this.reloj().toISOString();
      if (a.estado !== m.estado || !a.ultimoCambio) {
        const nuevo: Actuador = {
          ...a,
          estado: m.estado as Actuador['estado'],
          ultimoCambio: ts,
          ultimoApagado: a.estado === 'ON' && m.estado === 'OFF' ? ts : a.ultimoApagado,
        };
        await this.actuadores.guardar(nuevo);
        this.eventos.emitir('actuador.actualizado', nuevo);
      }
      if (typeof m.cmd_id === 'string') {
        const c = await this.comandos.obtener(m.cmd_id);
        if (c && (c.estado === 'enviado' || c.estado === 'sin_confirmar') && c.accion === m.estado) {
          const confirmado: Comando = { ...c, estado: 'confirmado', tsConfirmacion: this.reloj().toISOString() };
          await this.comandos.actualizar(confirmado);
          this.eventos.emitir('comando.registrado', confirmado);
        }
        if (this.enCurso.get(id) === m.cmd_id) this.enCurso.delete(id);
      }
    });
  }

  /** HU-08: alternar entre control automático y manual. */
  async cambiarModo(id: string, modo: unknown): Promise<Actuador> {
    if (modo !== 'automatico' && modo !== 'manual') {
      throw new ErrorControl('El modo debe ser "automatico" o "manual".', 422);
    }
    return this.serie(id, async () => {
      const a = await this.actuadores.obtener(id);
      if (!a) throw new ErrorControl('El actuador no existe.', 404);
      const nuevo: Actuador = { ...a, modo: modo as ModoActuador };
      await this.actuadores.guardar(nuevo);
      this.eventos.emitir('actuador.actualizado', nuevo);
      return nuevo;
    });
  }

  /** Parada de emergencia: apaga todos los actuadores y bloquea los encendidos hasta liberarla. */
  async establecerParada(activa: boolean, operador: string | null = null): Promise<Comando[]> {
    this.paradaActiva = activa;
    await this.parametros.guardar(CLAVE_PARADA, String(activa));
    this.eventos.emitir('parada.cambiada', { activa, ts: this.reloj().toISOString() });
    if (!activa) return [];
    const resultado: Comando[] = [];
    for (const a of await this.actuadores.listar()) {
      if (a.estado !== 'OFF') {
        resultado.push(await this.ordenar({ actuador: a.id, accion: 'OFF', origen: 'emergencia', operador }));
      }
    }
    return resultado;
  }
}
