import type { BusEventos } from '../eventos.js';
import type {
  Alerta,
  Consumidor,
  Notificacion,
  RepositorioConsumidores,
  RepositorioNotificaciones,
} from '../persistencia/repositorios.js';
import type { AvisoAlerta, CanalNotificacion } from './canales.js';

export class ErrorConsumidor extends Error {}

const CANALES_VALIDOS = ['websocket', 'webhook', 'correo'] as const;

/**
 * Notificación multicanal (HU-06). Se suscribe a los eventos de alerta y entrega
 * cada aviso a todos los consumidores activos, usando el adaptador de su canal.
 * Cada entrega se registra (consumidor, canal, resultado e intentos); un canal que
 * falla se reintenta con espera creciente y no afecta a los demás canales.
 */
export class ServicioNotificaciones {
  private canales = new Map<string, CanalNotificacion>();

  constructor(
    private readonly consumidores: RepositorioConsumidores,
    private readonly registro: RepositorioNotificaciones,
    private readonly eventos: BusEventos,
    canales: CanalNotificacion[],
    private readonly reloj: () => Date = () => new Date(),
    private readonly reintentos = 3,
    private readonly esperaBaseMs = 200,
  ) {
    for (const c of canales) this.registrarCanal(c);
  }

  /** Punto de extensión (ASR-6): registrar un adaptador de canal nuevo. */
  registrarCanal(canal: CanalNotificacion): void {
    this.canales.set(canal.nombre, canal);
  }

  iniciar(): void {
    this.eventos.escuchar('alerta.creada', (a) => this.notificar({ evento: 'creada', alerta: a }));
    this.eventos.escuchar('alerta.actualizada', (a) => {
      if (a.estado === 'resuelta') return this.notificar({ evento: 'resuelta', alerta: a });
      // Un reconocimiento solo se refleja en el panel (no se reenvía por correo/webhook).
      const ws = this.canales.get('websocket');
      return ws?.entregar({ evento: 'creada', alerta: a }, '*');
    });
  }

  async notificar(aviso: AvisoAlerta): Promise<Notificacion[]> {
    const activos = (await this.consumidores.listar()).filter((c) => c.activo);
    return Promise.all(activos.map((c) => this.entregarA(c, aviso)));
  }

  private async entregarA(c: Consumidor, aviso: AvisoAlerta): Promise<Notificacion> {
    const canal = this.canales.get(c.canal);
    let intentos = 0;
    let detalle: string | null = null;
    let estado: Notificacion['estado'] = 'fallida';
    if (!canal) {
      detalle = `canal ${c.canal} no registrado`;
    } else {
      while (intentos < this.reintentos) {
        intentos++;
        try {
          await canal.entregar(aviso, c.destino);
          estado = 'entregada';
          detalle = null;
          break;
        } catch (e) {
          detalle = (e as Error).message;
          if (intentos < this.reintentos) {
            await new Promise((r) => setTimeout(r, this.esperaBaseMs * 2 ** (intentos - 1)));
          }
        }
      }
    }
    const n: Notificacion = {
      alertaId: aviso.alerta.id,
      consumidor: c.id,
      canal: c.canal,
      destino: c.destino,
      evento: aviso.evento,
      estado,
      intentos,
      detalle,
      ts: this.reloj().toISOString(),
    };
    await this.registro.registrar(n);
    this.eventos.emitir('notificacion.registrada', n);
    if (estado === 'fallida') console.warn(`[notificaciones] fallo al notificar a ${c.id}: ${detalle}`);
    return n;
  }

  listarConsumidores(): Promise<Consumidor[]> {
    return this.consumidores.listar();
  }

  /** Alta o modificación de un consumidor de alertas. */
  async guardarConsumidor(datos: Record<string, unknown>): Promise<Consumidor> {
    const id = typeof datos.id === 'string' ? datos.id.trim() : '';
    if (!/^[a-z0-9-]{2,40}$/.test(id)) {
      throw new ErrorConsumidor('El id debe tener 2 a 40 caracteres: minúsculas, dígitos o guiones.');
    }
    const existente = (await this.consumidores.listar()).find((c) => c.id === id);
    const canal = (datos.canal ?? existente?.canal) as Consumidor['canal'];
    if (!CANALES_VALIDOS.includes(canal)) throw new ErrorConsumidor('Canal no válido (websocket, webhook o correo).');
    const destino = String(datos.destino ?? existente?.destino ?? '').trim();
    if (canal === 'webhook' && !/^https?:\/\/\S+$/.test(destino)) {
      throw new ErrorConsumidor('El destino de un webhook debe ser una URL http(s).');
    }
    if (canal === 'correo' && !/^[^@\s]+@[^@\s]+$/.test(destino)) {
      throw new ErrorConsumidor('El destino de un correo debe ser una dirección válida.');
    }
    const c: Consumidor = {
      id,
      nombre: String(datos.nombre ?? existente?.nombre ?? id),
      canal,
      destino: canal === 'websocket' ? '*' : destino,
      activo: typeof datos.activo === 'boolean' ? datos.activo : (existente?.activo ?? true),
    };
    await this.consumidores.guardar(c);
    return c;
  }

  listarNotificaciones(limite: number): Promise<Notificacion[]> {
    return this.registro.listar(limite);
  }
}

export type { Alerta };
