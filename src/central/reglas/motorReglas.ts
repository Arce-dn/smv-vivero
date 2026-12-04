import type { Lectura } from '../../compartido/contrato.js';
import type { BusEventos } from '../eventos.js';
import type {
  Alerta,
  NuevaAlerta,
  RepositorioAlertas,
  SeveridadAlerta,
  TipoAlerta,
  Umbral,
} from '../persistencia/repositorios.js';
import type { ServicioUmbrales } from '../umbrales/servicioUmbrales.js';

export type Decision =
  | { accion: 'crear'; tipo: 'alto' | 'bajo' }
  | { accion: 'resolver' }
  | { accion: 'cambiar'; tipo: 'alto' | 'bajo' } // salto directo de un extremo al otro
  | { accion: 'ninguna' };

/**
 * Regla de umbral con histéresis (función pura, probada con TDD).
 *  - Sin alerta abierta: se crea una alerta al salir de [mínimo, máximo].
 *  - Con alerta abierta: solo se resuelve (y se rearma la regla) cuando el valor
 *    vuelve a la banda interior [mínimo + h, máximo − h]; así un valor que oscila
 *    alrededor del umbral no genera alertas intermitentes.
 */
export function decidirAlerta(valor: number, u: Umbral, abierta: 'alto' | 'bajo' | null): Decision {
  const fuera = valor > u.maximo ? 'alto' : valor < u.minimo ? 'bajo' : null;
  if (!abierta) return fuera ? { accion: 'crear', tipo: fuera } : { accion: 'ninguna' };
  if (fuera && fuera !== abierta) return { accion: 'cambiar', tipo: fuera };
  const h = Math.max(0, u.histeresis);
  if (valor >= u.minimo + h && valor <= u.maximo - h) return { accion: 'resolver' };
  return { accion: 'ninguna' };
}

/** Crítica si el exceso supera el 10 % del ancho de la banda configurada. */
export function severidad(valor: number, u: Umbral, tipo: 'alto' | 'bajo'): SeveridadAlerta {
  const exceso = tipo === 'alto' ? valor - u.maximo : u.minimo - valor;
  return exceso >= 0.1 * (u.maximo - u.minimo) ? 'critica' : 'advertencia';
}

export class ErrorAlerta extends Error {
  constructor(
    message: string,
    readonly codigo: 404 | 409,
  ) {
    super(message);
  }
}

/**
 * Motor de reglas y alertas (HU-05). Escucha las lecturas persistidas, evalúa las
 * reglas declarativas de umbral (decisión D5) y emite eventos de alerta que
 * consumen las notificaciones (HU-06) y el control automático (HU-07).
 * El motor no conoce los canales ni los actuadores (desacople por eventos).
 */
export class MotorReglas {
  /** Alerta abierta por regla "zona/variable". */
  private abiertas = new Map<string, Alerta>();
  private ultimoTs = new Map<string, string>();
  private cola: Promise<unknown> = Promise.resolve();
  private desuscribir: (() => void) | null = null;

  constructor(
    private readonly umbrales: ServicioUmbrales,
    private readonly alertas: RepositorioAlertas,
    private readonly eventos: BusEventos,
    private readonly reloj: () => Date = () => new Date(),
    /** Solo se evalúan lecturas recientes: las tardías (store & forward) se guardan pero no alertan. */
    private readonly ventanaRecienteS = 120,
  ) {}

  async iniciar(): Promise<void> {
    for (const a of await this.alertas.abiertas()) {
      if ((a.tipo === 'alto' || a.tipo === 'bajo') && a.variable) this.abiertas.set(`${a.zona}/${a.variable}`, a);
    }
    this.desuscribir = this.eventos.escuchar('lectura.persistida', (l) => this.encolar(() => this.evaluar(l)));
  }

  detener(): void {
    this.desuscribir?.();
  }

  /** Alerta abierta (activa o reconocida) de una zona y variable, si existe. */
  alertaAbierta(zona: string, variable: string): Alerta | undefined {
    return this.abiertas.get(`${zona}/${variable}`);
  }

  /** Serializa las evaluaciones para conservar el orden de llegada de las lecturas. */
  private encolar<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.cola.then(fn, fn);
    this.cola = r.catch(() => undefined);
    return r;
  }

  async evaluar(l: Lectura): Promise<Alerta | null> {
    const clave = `${l.zona}/${l.variable}`;
    const previo = this.ultimoTs.get(clave);
    if (previo && l.tsDispositivo < previo) return null; // lectura tardía: no reescribe el estado
    const edadS = (this.reloj().getTime() - Date.parse(l.tsDispositivo)) / 1000;
    if (edadS > this.ventanaRecienteS) return null;
    this.ultimoTs.set(clave, l.tsDispositivo);

    const umbral = await this.umbrales.obtener(l.zona, l.variable);
    if (!umbral) return null;
    const abierta = this.abiertas.get(clave);
    const d = decidirAlerta(l.valor, umbral, (abierta?.tipo as 'alto' | 'bajo' | undefined) ?? null);

    if (d.accion === 'ninguna') return null;
    if (d.accion === 'resolver' || d.accion === 'cambiar') {
      if (abierta) await this.resolver(abierta, clave);
      if (d.accion === 'resolver') return null;
    }
    return this.crearDeUmbral(l, umbral, d.tipo);
  }

  private async crearDeUmbral(l: Lectura, u: Umbral, tipo: 'alto' | 'bajo'): Promise<Alerta> {
    const limite = tipo === 'alto' ? u.maximo : u.minimo;
    const texto = tipo === 'alto' ? 'por encima del máximo' : 'por debajo del mínimo';
    const alerta = await this.crear({
      zona: l.zona,
      variable: l.variable,
      tipo,
      severidad: severidad(l.valor, u, tipo),
      mensaje: `Zona ${l.zona}: ${this.umbrales.nombreVariable(l.variable)} = ${l.valor} ${l.unidad}, ${texto} (${limite} ${l.unidad}).`,
      valor: l.valor,
      regla: `umbral:${l.zona}/${l.variable}`,
      lectura: { dispositivo: l.dispositivo, seq: l.seq, tsDispositivo: l.tsDispositivo },
      estado: 'activa',
      tsCreacion: this.reloj().toISOString(),
      tsReconocida: null,
        reconocidaPor: null,
      tsResolucion: null,
    });
    this.abiertas.set(`${l.zona}/${l.variable}`, alerta);
    return alerta;
  }

  /** Crea y publica una alerta (también la usan otras reglas, p. ej. disponibilidad de nodos). */
  async crear(nueva: NuevaAlerta): Promise<Alerta> {
    const alerta = await this.alertas.crear(nueva);
    this.eventos.emitir('alerta.creada', alerta);
    return alerta;
  }

  private async resolver(abierta: Alerta, clave?: string): Promise<void> {
    const actual = (await this.alertas.obtener(abierta.id)) ?? abierta;
    const resuelta: Alerta = { ...actual, estado: 'resuelta', tsResolucion: this.reloj().toISOString() };
    await this.alertas.actualizar(resuelta);
    if (clave) this.abiertas.delete(clave);
    this.eventos.emitir('alerta.actualizada', resuelta);
  }

  /** Resuelve una alerta por su id (usado por reglas no basadas en umbral). */
  async resolverPorId(id: number): Promise<void> {
    const a = await this.alertas.obtener(id);
    if (a && a.estado !== 'resuelta') await this.resolver(a);
  }

  /** El operador reconoce (acusa recibo de) una alerta activa. */
  async reconocer(id: number, operador: string | null = null): Promise<Alerta> {
    return this.encolar(async () => {
      const a = await this.alertas.obtener(id);
      if (!a) throw new ErrorAlerta('La alerta no existe.', 404);
      if (a.estado !== 'activa') throw new ErrorAlerta(`La alerta ya está ${a.estado}.`, 409);
      const reconocida: Alerta = {
        ...a,
        estado: 'reconocida',
        tsReconocida: this.reloj().toISOString(),
        reconocidaPor: operador,
      };
      await this.alertas.actualizar(reconocida);
      if (reconocida.variable) {
        const clave = `${reconocida.zona}/${reconocida.variable}`;
        if (this.abiertas.get(clave)?.id === id) this.abiertas.set(clave, reconocida);
      }
      this.eventos.emitir('alerta.actualizada', reconocida);
      return reconocida;
    });
  }

  listar(limite: number): Promise<Alerta[]> {
    return this.alertas.listar(limite);
  }

  abiertasTodas(): Promise<Alerta[]> {
    return this.alertas.abiertas();
  }
}

export type { TipoAlerta };
