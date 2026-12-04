import type { BusEventos, LecturaEvaluada } from '../eventos.js';
import type { Alerta, ReglaAccion, RepositorioReglasAccion } from '../persistencia/repositorios.js';
import type { MotorReglas } from '../reglas/motorReglas.js';
import type { ServicioControl } from './servicioControl.js';

export class ErrorRegla extends Error {
  constructor(
    message: string,
    readonly codigo: 404 | 422,
  ) {
    super(message);
  }
}

/**
 * Control automático (HU-07). Traduce alertas en órdenes según las reglas de
 * acción declarativas (p. ej., "humedad del suelo baja en A → riego A 120 s").
 *  - Al crearse una alerta se ordena encender el actuador asociado.
 *  - Mientras la alerta siga abierta, si el actuador quedó apagado (terminó su
 *    duración) se vuelve a encender cuando los interlocks lo permiten.
 *  - Al resolverse la alerta se apaga el actuador si la regla lo indica
 *    (ventilación); el riego, en cambio, completa su dosis (duración).
 * Toda orden pasa por ServicioControl, que aplica los interlocks y la registra.
 */
export class ControlAutomatico {
  constructor(
    private readonly reglas: RepositorioReglasAccion,
    private readonly control: ServicioControl,
    private readonly motor: MotorReglas,
    private readonly eventos: BusEventos,
  ) {}

  iniciar(): void {
    this.eventos.escuchar('alerta.creada', (a) => this.alCrearse(a));
    this.eventos.escuchar('alerta.actualizada', (a) => (a.estado === 'resuelta' ? this.alResolverse(a) : undefined));
    this.eventos.escuchar('lectura.persistida', (l) => this.alLeer(l));
  }

  private async reglasPara(zona: string, variable: string | null, condicion: string): Promise<ReglaAccion[]> {
    if (!variable) return [];
    return (await this.reglas.listar()).filter(
      (r) => r.activa && r.zona === zona && r.variable === variable && r.condicion === condicion,
    );
  }

  private async alCrearse(a: Alerta): Promise<void> {
    if (a.tipo !== 'alto' && a.tipo !== 'bajo') return;
    for (const r of await this.reglasPara(a.zona, a.variable, a.tipo)) {
      await this.control.ordenar({
        actuador: r.actuador,
        accion: 'ON',
        duracionS: r.duracionS,
        origen: 'automatico',
        alertaId: a.id,
        observacion: `Regla ${r.id}`,
      });
    }
  }

  private async alResolverse(a: Alerta): Promise<void> {
    if (a.tipo !== 'alto' && a.tipo !== 'bajo') return;
    for (const r of await this.reglasPara(a.zona, a.variable, a.tipo)) {
      if (!r.apagarAlNormalizar) continue;
      const act = await this.control.obtener(r.actuador);
      if (act?.estado === 'ON' && act.modo === 'automatico') {
        await this.control.ordenar({
          actuador: r.actuador,
          accion: 'OFF',
          origen: 'automatico',
          alertaId: a.id,
          observacion: `Regla ${r.id}: variable normalizada`,
        });
      }
    }
  }

  private async alLeer(l: LecturaEvaluada): Promise<void> {
    const abierta = this.motor.alertaAbierta(l.zona, l.variable);
    if (!abierta || (abierta.tipo !== 'alto' && abierta.tipo !== 'bajo')) return;
    for (const r of await this.reglasPara(l.zona, l.variable, abierta.tipo)) {
      const act = await this.control.obtener(r.actuador);
      if (!act || act.modo !== 'automatico' || act.estado === 'ON') continue;
      // Solo se reintenta cuando los interlocks lo permiten, para no llenar el registro de rechazos.
      await this.control.intentar({
        actuador: r.actuador,
        accion: 'ON',
        duracionS: r.duracionS,
        origen: 'automatico',
        alertaId: abierta.id,
        observacion: `Regla ${r.id}: la condición persiste`,
      });
    }
  }

  listar(): Promise<ReglaAccion[]> {
    return this.reglas.listar();
  }

  /** Activa/desactiva una regla o ajusta su duración (validada contra el máximo del actuador). */
  async actualizar(id: string, datos: Record<string, unknown>): Promise<ReglaAccion> {
    const r = (await this.reglas.listar()).find((x) => x.id === id);
    if (!r) throw new ErrorRegla('La regla no existe.', 404);
    const nueva = { ...r };
    if (datos.activa !== undefined) {
      if (typeof datos.activa !== 'boolean') throw new ErrorRegla('"activa" debe ser verdadero o falso.', 422);
      nueva.activa = datos.activa;
    }
    if (datos.duracionS !== undefined) {
      const d = Number(datos.duracionS);
      const act = await this.control.obtener(r.actuador);
      if (!Number.isInteger(d) || d <= 0 || (act && d > act.duracionMaxS)) {
        throw new ErrorRegla(`La duración debe ser un entero entre 1 y ${act?.duracionMaxS ?? '∞'} s.`, 422);
      }
      nueva.duracionS = d;
    }
    await this.reglas.guardar(nueva);
    return nueva;
  }
}
