import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Alerta, CanalNombre } from '../persistencia/repositorios.js';

/** Contenido que se entrega a cada consumidor (formato consistente para todos los canales, S3). */
export interface AvisoAlerta {
  evento: 'creada' | 'resuelta';
  alerta: Alerta;
}

/**
 * Puerto de salida de notificaciones (patrón Adaptador, ASR-6). Agregar un canal
 * nuevo consiste en implementar esta interfaz y registrarla al ensamblar la
 * aplicación; el emisor de alertas no cambia.
 */
export interface CanalNotificacion {
  readonly nombre: CanalNombre | string;
  entregar(aviso: AvisoAlerta, destino: string): Promise<void>;
}

/** Canal del panel: difunde la alerta a todos los navegadores conectados por WebSocket. */
export class CanalWebSocket implements CanalNotificacion {
  readonly nombre = 'websocket';
  constructor(private readonly difundir: (mensaje: unknown) => void) {}

  async entregar(aviso: AvisoAlerta): Promise<void> {
    this.difundir({ tipo: 'alerta', datos: aviso.alerta, evento: aviso.evento });
  }
}

/** Canal webhook: HTTP POST con el aviso en JSON y tiempo límite. */
export class CanalWebhook implements CanalNotificacion {
  readonly nombre = 'webhook';
  constructor(
    private readonly tiempoLimiteMs = 3000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async entregar(aviso: AvisoAlerta, destino: string): Promise<void> {
    const r = await this.fetchFn(destino, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SMV-Vivero/2.0' },
      body: JSON.stringify({ origen: 'smv', ...aviso }),
      signal: AbortSignal.timeout(this.tiempoLimiteMs),
    });
    if (!r.ok) throw new Error(`el webhook respondió ${r.status}`);
  }
}

export interface CorreoSimulado {
  id: number;
  para: string;
  asunto: string;
  cuerpo: string;
  fecha: string;
  evento: 'creada' | 'resuelta';
  severidad: 'advertencia' | 'critica';
  zona: string;
  alertaId: number;
}

/**
 * Canal de correo simulado (alcance del prototipo): en lugar de un servidor SMTP,
 * escribe cada mensaje en un buzón (archivo JSONL) y lo conserva en memoria para
 * que pueda consultarse desde la API y leerse en la sección Buzón del panel.
 * Al arrancar recupera los últimos mensajes del archivo.
 */
export class CanalCorreoSimulado implements CanalNotificacion {
  readonly nombre = 'correo';
  readonly enviados: CorreoSimulado[] = [];
  private siguienteId = 1;
  private static readonly MAXIMO = 500;

  constructor(private readonly dirBuzon?: string) {}

  /** Carga los mensajes guardados en el buzón (si existe). */
  async cargar(): Promise<void> {
    if (!this.dirBuzon) return;
    let texto = '';
    try {
      texto = await readFile(join(this.dirBuzon, 'buzon.jsonl'), 'utf8');
    } catch {
      return;
    }
    for (const linea of texto.split('\n').slice(-CanalCorreoSimulado.MAXIMO)) {
      if (!linea.trim()) continue;
      try {
        const c = JSON.parse(linea) as Partial<CorreoSimulado>;
        this.enviados.push({
          id: this.siguienteId++,
          para: String(c.para ?? ''),
          asunto: String(c.asunto ?? ''),
          cuerpo: String(c.cuerpo ?? ''),
          fecha: String(c.fecha ?? ''),
          evento: c.evento === 'resuelta' ? 'resuelta' : 'creada',
          severidad: c.severidad === 'critica' ? 'critica' : 'advertencia',
          zona: String(c.zona ?? ''),
          alertaId: Number(c.alertaId ?? 0),
        });
      } catch {
        /* línea dañada: se ignora */
      }
    }
  }

  async entregar(aviso: AvisoAlerta, destino: string): Promise<void> {
    const a = aviso.alerta;
    const creada = aviso.evento === 'creada';
    const lineas = [
      'Estimado(a) encargado(a):',
      '',
      creada
        ? `El Sistema de Monitoreo y Control de Vivero detectó una condición que requiere su atención en la zona ${a.zona}.`
        : `La condición reportada en la zona ${a.zona} volvió a la normalidad.`,
      '',
      `Detalle: ${a.mensaje}`,
      `Severidad: ${a.severidad === 'critica' ? 'Crítica' : 'Advertencia'}`,
      `Estado de la alerta: ${a.estado}`,
      `Regla: ${a.regla}`,
      `Detectada: ${a.tsCreacion}`,
      ...(a.tsResolucion ? [`Resuelta: ${a.tsResolucion}`] : []),
      '',
      creada
        ? 'Puede revisar y reconocer la alerta en el panel de operación.'
        : 'No se requiere ninguna acción.',
      '',
      '— SMV · mensaje automático, no responder.',
    ];
    const correo: CorreoSimulado = {
      id: this.siguienteId++,
      para: destino,
      asunto: creada
        ? `[SMV][${a.severidad === 'critica' ? 'CRITICA' : 'ADVERTENCIA'}] Alerta en zona ${a.zona}`
        : `[SMV] Alerta resuelta en zona ${a.zona}`,
      cuerpo: lineas.join('\n'),
      fecha: new Date().toISOString(),
      evento: aviso.evento,
      severidad: a.severidad,
      zona: a.zona,
      alertaId: a.id,
    };
    if (this.dirBuzon) {
      await mkdir(this.dirBuzon, { recursive: true });
      await appendFile(join(this.dirBuzon, 'buzon.jsonl'), JSON.stringify(correo) + '\n', 'utf8');
    }
    this.enviados.push(correo);
    if (this.enviados.length > CanalCorreoSimulado.MAXIMO) this.enviados.shift();
  }
}
