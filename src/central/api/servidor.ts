import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import type { ControlAutomatico } from '../control/controlAutomatico.js';
import { ErrorRegla } from '../control/controlAutomatico.js';
import { ErrorControl, type ServicioControl } from '../control/servicioControl.js';
import type { MonitorNodos } from '../disponibilidad/monitorNodos.js';
import type { BusEventos } from '../eventos.js';
import type { MetricasIngesta } from '../ingesta/servicioIngesta.js';
import type { CanalCorreoSimulado } from '../notificaciones/canales.js';
import { ErrorConsumidor, type ServicioNotificaciones } from '../notificaciones/servicioNotificaciones.js';
import type { Catalogo, Repositorios } from '../persistencia/repositorios.js';
import { ErrorAlerta, type MotorReglas } from '../reglas/motorReglas.js';
import { ErrorValidacionUmbral, evaluarEstado, type ServicioUmbrales } from '../umbrales/servicioUmbrales.js';
import type { GestorSesiones } from './sesiones.js';

export interface DependenciasApi {
  repos: Repositorios;
  umbrales: ServicioUmbrales;
  motor: MotorReglas;
  control: ServicioControl;
  automatico: ControlAutomatico;
  notificaciones: ServicioNotificaciones;
  correo: CanalCorreoSimulado;
  monitor: MonitorNodos;
  catalogo: Catalogo;
  eventos: BusEventos;
  metricas: () => MetricasIngesta;
  brokerConectado: () => boolean;
  dirPanel?: string; // carpeta con el panel compilado (se sirve como estático)
  sesiones: GestorSesiones;
}

const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

type Ctx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: string[];
  /** Operador autenticado (rutas protegidas). */
  operador: string | null;
  ip: string;
  /** Resumen de la acción para la bitácora de auditoría. */
  detalle?: string;
};
type Manejador = (c: Ctx) => Promise<void>;
interface Ruta {
  metodo: string;
  patron: RegExp;
  protegida: boolean;
  auditar?: boolean;
  manejador: Manejador;
}

class ErrorPeticion extends Error {
  constructor(
    message: string,
    readonly codigo: number,
  ) {
    super(message);
  }
}

/**
 * API REST + WebSocket del servicio central. El panel consulta el estado inicial
 * por REST y recibe las actualizaciones en vivo por WebSocket (decisión D8).
 * Las operaciones que modifican el sistema (PUT/POST) exigen la clave del operador
 * cuando está configurada (C8).
 */
export class ServidorApi {
  readonly http: Server;
  private wss: WebSocketServer;
  private rutas: Ruta[] = [];

  constructor(private readonly d: DependenciasApi) {
    this.http = createServer((req, res) => {
      this.atender(req, res).catch((e) => {
        if (e instanceof ErrorPeticion) return json(res, e.codigo, { error: e.message });
        console.error('[api] error:', e);
        json(res, 500, { error: 'Error interno' });
      });
    });
    this.wss = new WebSocketServer({ server: this.http, path: '/ws' });
    const ev = d.eventos;
    ev.escuchar('lectura.persistida', (l) => this.difundir({ tipo: 'lectura', datos: l }));
    ev.escuchar('umbral.actualizado', (u) => this.difundir({ tipo: 'umbral', datos: u }));
    ev.escuchar('actuador.actualizado', (a) => this.difundir({ tipo: 'actuador', datos: a }));
    ev.escuchar('comando.registrado', (c) => this.difundir({ tipo: 'comando', datos: c }));
    ev.escuchar('nodo.disponibilidad', (n) => this.difundir({ tipo: 'nodo', datos: n }));
    ev.escuchar('parada.cambiada', (p) => this.difundir({ tipo: 'parada', datos: p }));
    ev.escuchar('notificacion.registrada', (n) => this.difundir({ tipo: 'notificacion', datos: n }));
    // Las alertas llegan al panel a través del canal WebSocket del servicio de notificaciones (HU-06).
    this.definirRutas();
  }

  escuchar(puerto: number, host = '0.0.0.0'): Promise<number> {
    return new Promise((ok) => {
      this.http.listen(puerto, host, () => {
        const dir = this.http.address();
        ok(typeof dir === 'object' && dir ? dir.port : puerto);
      });
    });
  }

  async cerrar(): Promise<void> {
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>((ok) => this.wss.close(() => ok()));
    await new Promise<void>((ok) => this.http.close(() => ok()));
  }

  get clientesConectados(): number {
    return this.wss.clients.size;
  }

  difundir(mensaje: unknown): void {
    const texto = JSON.stringify(mensaje);
    for (const c of this.wss.clients) {
      if (c.readyState === WebSocket.OPEN) c.send(texto);
    }
  }

  private ruta(metodo: string, patron: string, manejador: Manejador): void {
    const re = new RegExp('^' + patron.replace(/:[a-z]+/g, '([^/]+)') + '$');
    // Escrituras y la bitácora de auditoría exigen sesión de operador; las escrituras se auditan.
    const protegida = metodo !== 'GET' || patron === '/api/auditoria';
    this.rutas.push({ metodo, patron: re, protegida, auditar: metodo !== 'GET', manejador });
  }

  private definirRutas(): void {
    const d = this.d;
    const r = (metodo: string, patron: string, m: Manejador) => this.ruta(metodo, patron, m);

    r('GET', '/api/salud', async ({ res }) =>
      json(res, 200, {
        estado: 'ok',
        version: '2.0.0',
        broker: d.brokerConectado() ? 'conectado' : 'desconectado',
        lecturasAlmacenadas: await d.repos.lecturas.contar(),
        alertasAbiertas: (await d.motor.abiertasTodas()).length,
        paradaEmergencia: d.control.parada,
        ingesta: d.metricas(),
      }),
    );

    // Sesión del operador (C8): iniciar con nombre + clave, consultar y cerrar.
    r('GET', '/api/sesion', async ({ req, res }) => {
      const v = d.sesiones.validar(bearer(req));
      json(res, 200, {
        requiereClave: d.sesiones.requiereClave,
        sesion: v?.sesion ? { nombre: v.sesion.nombre, inicio: v.sesion.inicio, expira: v.sesion.expira } : null,
      });
    });
    this.rutas.push({
      metodo: 'POST',
      patron: /^\/api\/sesion$/,
      protegida: false,
      auditar: true,
      manejador: async (c) => {
        const cuerpo = await leerJson(c.req);
        const r = d.sesiones.iniciar(cuerpo.nombre, cuerpo.clave, c.ip);
        c.operador = typeof cuerpo.nombre === 'string' ? cuerpo.nombre.trim().slice(0, 40) || null : null;
        if (!r.ok) {
          c.detalle = `Inicio de sesión rechazado: ${r.error}`;
          if (r.reintentarEnS) c.res.setHeader('Retry-After', String(r.reintentarEnS));
          return json(c.res, r.codigo, { error: r.error });
        }
        c.detalle = 'Inicio de sesión';
        json(c.res, 200, { token: r.sesion.token, nombre: r.sesion.nombre, inicio: r.sesion.inicio, expira: r.sesion.expira });
      },
    });
    r('DELETE', '/api/sesion', async (c) => {
      d.sesiones.cerrar(bearer(c.req));
      c.detalle = 'Cierre de sesión';
      json(c.res, 200, { ok: true });
    });
    r('GET', '/api/auditoria', async ({ res, url }) => json(res, 200, await d.repos.auditoria.listar(limite(url, 100))));

    r('GET', '/api/catalogo', async ({ res }) =>
      json(res, 200, { zonas: d.catalogo.zonas(), variables: d.catalogo.variables() }),
    );

    r('GET', '/api/estado', async ({ res }) => {
      const umbrales = await d.umbrales.listar();
      const ultimas = await d.repos.lecturas.ultimas();
      const lecturas = ultimas.map((l) => ({
        ...l,
        estado: evaluarEstado(
          l.valor,
          umbrales.find((u) => u.zona === l.zona && u.variable === l.variable),
        ),
      }));
      json(res, 200, {
        lecturas,
        umbrales,
        alertas: await d.motor.abiertasTodas(),
        actuadores: await d.control.listar(),
        nodos: d.monitor.listar(),
        paradaEmergencia: d.control.parada,
      });
    });

    r('GET', '/api/lecturas', async ({ res, url }) => {
      const zona = url.searchParams.get('zona');
      const variable = url.searchParams.get('variable');
      if (!zona || !variable) throw new ErrorPeticion('Parámetros zona y variable son obligatorios.', 400);
      json(res, 200, await d.repos.lecturas.historial(zona, variable, limite(url)));
    });

    r('GET', '/api/umbrales', async ({ res }) => json(res, 200, await d.umbrales.listar()));
    r('PUT', '/api/umbrales/:zona/:variable', async (c) => {
      const { req, res, params } = c;
      const cuerpo = await leerJson(req);
      c.detalle = `${params[0]}/${params[1]}: ${String(cuerpo.minimo)}–${String(cuerpo.maximo)}${cuerpo.histeresis !== undefined ? ` (h ${String(cuerpo.histeresis)})` : ''}`;
      json(
        res,
        200,
        await d.umbrales.configurar({
          zona: params[0],
          variable: params[1],
          minimo: cuerpo.minimo,
          maximo: cuerpo.maximo,
          histeresis: cuerpo.histeresis,
        }),
      );
    });

    // HU-05: alertas
    r('GET', '/api/alertas', async ({ res, url }) => {
      const estado = url.searchParams.get('estado');
      json(res, 200, estado === 'abiertas' ? await d.motor.abiertasTodas() : await d.motor.listar(limite(url)));
    });
    r('POST', '/api/alertas/:id/reconocer', async (c) => {
      const id = Number(c.params[0]);
      if (!Number.isInteger(id)) throw new ErrorPeticion('Identificador de alerta inválido.', 400);
      c.detalle = `Alerta ${id}`;
      json(c.res, 200, await d.motor.reconocer(id, c.operador));
    });

    // HU-06: consumidores y registro de notificaciones
    r('GET', '/api/consumidores', async ({ res }) => json(res, 200, await d.notificaciones.listarConsumidores()));
    r('POST', '/api/consumidores', async ({ req, res }) =>
      json(res, 201, await d.notificaciones.guardarConsumidor(await leerJson(req))),
    );
    r('PUT', '/api/consumidores/:id', async ({ req, res, params }) =>
      json(res, 200, await d.notificaciones.guardarConsumidor({ ...(await leerJson(req)), id: params[0] })),
    );
    r('GET', '/api/notificaciones', async ({ res, url }) =>
      json(res, 200, await d.notificaciones.listarNotificaciones(limite(url))),
    );
    r('GET', '/api/buzon', async ({ res }) => json(res, 200, [...d.correo.enviados].reverse()));

    // HU-07 / HU-08: actuadores, comandos, reglas de acción y parada de emergencia
    r('GET', '/api/actuadores', async ({ res }) => json(res, 200, await d.control.listar()));
    r('PUT', '/api/actuadores/:id/modo', async (c) => {
      const { modo } = await leerJson(c.req);
      c.detalle = `${c.params[0]} → ${String(modo)}`;
      json(c.res, 200, await d.control.cambiarModo(c.params[0], modo));
    });
    r('POST', '/api/actuadores/:id/comando', async (ctx) => {
      const cuerpo = await leerJson(ctx.req);
      const c = await d.control.ordenar({
        actuador: ctx.params[0],
        accion: cuerpo.accion,
        duracionS: cuerpo.duracion_s ?? cuerpo.duracionS,
        origen: 'manual',
        operador: ctx.operador,
      });
      ctx.detalle = `${c.actuador} ${c.accion}${c.duracionS ? ` ${c.duracionS} s` : ''} → ${c.estado}${c.motivo && c.estado === 'rechazado' ? ` (${c.motivo})` : ''}`;
      json(ctx.res, c.estado === 'rechazado' ? 409 : 202, c);
    });
    r('GET', '/api/comandos', async ({ res, url }) =>
      json(res, 200, await d.control.listarComandos(limite(url), url.searchParams.get('actuador') ?? undefined)),
    );
    r('GET', '/api/reglas-accion', async ({ res }) => json(res, 200, await d.automatico.listar()));
    r('PUT', '/api/reglas-accion/:id', async ({ req, res, params }) =>
      json(res, 200, await d.automatico.actualizar(params[0], await leerJson(req))),
    );
    r('GET', '/api/parada', async ({ res }) => json(res, 200, { activa: d.control.parada }));
    r('POST', '/api/parada', async (c) => {
      const { activa } = await leerJson(c.req);
      if (typeof activa !== 'boolean') throw new ErrorPeticion('"activa" debe ser verdadero o falso.', 422);
      const comandos = await d.control.establecerParada(activa, c.operador);
      c.detalle = activa ? `Parada de emergencia activada (${comandos.length} actuador(es) apagado(s))` : 'Parada de emergencia liberada';
      json(c.res, 200, { activa, comandos });
    });
    r('GET', '/api/nodos', async ({ res }) => json(res, 200, d.monitor.listar()));
  }

  private async atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ruta = url.pathname;
    if (!ruta.startsWith('/api/')) return this.servirEstatico(ruta, res);

    const candidatas = this.rutas.filter((r) => r.patron.test(ruta));
    const r = candidatas.find((x) => x.metodo === req.method);
    if (!r) {
      if (candidatas.length) return json(res, 405, { error: 'Método no permitido' });
      return json(res, 404, { error: 'Recurso no encontrado' });
    }
    const ip = req.socket.remoteAddress ?? '?';
    const params = (ruta.match(r.patron) ?? []).slice(1).map((p) => decodeURIComponent(p));
    const ctx: Ctx = { req, res, url, params, operador: null, ip };
    if (r.protegida) {
      const v = this.d.sesiones.validar(bearer(req));
      if (!v) {
        json(res, 401, { error: 'Se requiere iniciar sesión como operador (o la sesión venció).' });
        if (r.auditar) await this.auditar(ctx, r, 'Sin sesión válida');
        return;
      }
      ctx.operador = v.nombre;
    }
    try {
      await r.manejador(ctx);
    } catch (e) {
      if (e instanceof ErrorValidacionUmbral || e instanceof ErrorConsumidor) json(res, 422, { error: e.message });
      else if (e instanceof ErrorControl || e instanceof ErrorAlerta || e instanceof ErrorRegla) json(res, e.codigo, { error: e.message });
      else if (e instanceof ErrorPeticion) json(res, e.codigo, { error: e.message });
      else {
        console.error('[api] error:', e);
        json(res, 500, { error: 'Error interno' });
      }
      if (!ctx.detalle) ctx.detalle = (e as Error).message;
    }
    if (r.auditar) await this.auditar(ctx, r);
  }

  private async auditar(c: Ctx, r: Ruta, detalle?: string): Promise<void> {
    try {
      await this.d.repos.auditoria.registrar({
        ts: new Date().toISOString(),
        operador: c.operador,
        ip: c.ip,
        accion: `${r.metodo} ${c.url.pathname}`,
        resultado: c.res.statusCode,
        detalle: detalle ?? c.detalle ?? null,
      });
    } catch (e) {
      console.error('[api] no se pudo registrar la auditoría:', e);
    }
  }

  private async servirEstatico(ruta: string, res: ServerResponse): Promise<void> {
    if (!this.d.dirPanel) return json(res, 404, { error: 'Panel no disponible' });
    const relativa = normalize(ruta === '/' ? '/index.html' : ruta).replace(/^(\.\.[/\\])+/, '');
    let archivo = join(this.d.dirPanel, relativa);
    if (!archivo.startsWith(this.d.dirPanel)) return json(res, 403, { error: 'Prohibido' });
    try {
      if (!(await stat(archivo)).isFile()) throw new Error();
    } catch {
      archivo = join(this.d.dirPanel, 'index.html');
    }
    try {
      const contenido = await readFile(archivo);
      res.writeHead(200, { 'Content-Type': TIPOS[extname(archivo)] ?? 'application/octet-stream' });
      res.end(contenido);
    } catch {
      json(res, 404, { error: 'Panel no compilado (ejecute npm run build:panel)' });
    }
  }
}

function limite(url: URL, porDefecto = 50): number {
  return Math.min(Math.max(Number(url.searchParams.get('limite') ?? porDefecto) || porDefecto, 1), 1000);
}

function json(res: ServerResponse, codigo: number, cuerpo: unknown): void {
  if (res.headersSent) return;
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(cuerpo));
}

async function leerJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const texto = await new Promise<string>((ok, mal) => {
    let datos = '';
    req.on('data', (c) => {
      datos += c;
      if (datos.length > 64 * 1024) {
        mal(new ErrorPeticion('Cuerpo demasiado grande.', 413));
        req.destroy();
      }
    });
    req.on('end', () => ok(datos));
    req.on('error', mal);
  });
  try {
    const v = JSON.parse(texto || '{}');
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new ErrorPeticion('El cuerpo debe ser JSON.', 400);
  }
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
}
