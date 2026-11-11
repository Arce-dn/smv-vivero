import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import type { BusEventos } from '../eventos.js';
import type { Catalogo, RepositorioLecturas } from '../persistencia/repositorios.js';
import { ErrorValidacionUmbral, evaluarEstado, type ServicioUmbrales } from '../umbrales/servicioUmbrales.js';
import type { MetricasIngesta } from '../ingesta/servicioIngesta.js';

export interface DependenciasApi {
  lecturas: RepositorioLecturas;
  umbrales: ServicioUmbrales;
  catalogo: Catalogo;
  eventos: BusEventos;
  metricas: () => MetricasIngesta;
  brokerConectado: () => boolean;
  dirPanel?: string; // carpeta con el panel compilado (se sirve como estático)
}

const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/**
 * API REST + WebSocket del servicio central. El panel consulta el estado inicial
 * por REST y recibe las actualizaciones en vivo por WebSocket (decisión D8).
 */
export class ServidorApi {
  readonly http: Server;
  private wss: WebSocketServer;

  constructor(private readonly d: DependenciasApi) {
    this.http = createServer((req, res) => {
      this.atender(req, res).catch((e) => {
        console.error('[api] error:', e);
        json(res, 500, { error: 'Error interno' });
      });
    });
    this.wss = new WebSocketServer({ server: this.http, path: '/ws' });
    d.eventos.escuchar('lectura.persistida', (l) => this.difundir({ tipo: 'lectura', datos: l }));
    d.eventos.escuchar('umbral.actualizado', (u) => this.difundir({ tipo: 'umbral', datos: u }));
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

  private difundir(mensaje: unknown): void {
    const texto = JSON.stringify(mensaje);
    for (const c of this.wss.clients) {
      if (c.readyState === WebSocket.OPEN) c.send(texto);
    }
  }

  private async atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ruta = url.pathname;

    if (req.method === 'GET' && ruta === '/api/salud') {
      return json(res, 200, {
        estado: 'ok',
        broker: this.d.brokerConectado() ? 'conectado' : 'desconectado',
        lecturasAlmacenadas: await this.d.lecturas.contar(),
        ingesta: this.d.metricas(),
      });
    }

    if (req.method === 'GET' && ruta === '/api/catalogo') {
      return json(res, 200, { zonas: this.d.catalogo.zonas(), variables: this.d.catalogo.variables() });
    }

    if (req.method === 'GET' && ruta === '/api/estado') {
      const umbrales = await this.d.umbrales.listar();
      const ultimas = await this.d.lecturas.ultimas();
      const lecturas = ultimas.map((l) => ({
        ...l,
        estado: evaluarEstado(
          l.valor,
          umbrales.find((u) => u.zona === l.zona && u.variable === l.variable),
        ),
      }));
      return json(res, 200, { lecturas, umbrales });
    }

    if (req.method === 'GET' && ruta === '/api/lecturas') {
      const zona = url.searchParams.get('zona');
      const variable = url.searchParams.get('variable');
      const limite = Math.min(Math.max(Number(url.searchParams.get('limite') ?? 50) || 50, 1), 1000);
      if (!zona || !variable) return json(res, 400, { error: 'Parámetros zona y variable son obligatorios.' });
      return json(res, 200, await this.d.lecturas.historial(zona, variable, limite));
    }

    if (req.method === 'GET' && ruta === '/api/umbrales') {
      return json(res, 200, await this.d.umbrales.listar());
    }

    const m = ruta.match(/^\/api\/umbrales\/([^/]+)\/([^/]+)$/);
    if (req.method === 'PUT' && m) {
      let cuerpo: Record<string, unknown>;
      try {
        cuerpo = JSON.parse(await leerCuerpo(req));
      } catch {
        return json(res, 400, { error: 'El cuerpo debe ser JSON.' });
      }
      try {
        const u = await this.d.umbrales.configurar({
          zona: decodeURIComponent(m[1]),
          variable: decodeURIComponent(m[2]),
          minimo: cuerpo.minimo,
          maximo: cuerpo.maximo,
        });
        return json(res, 200, u);
      } catch (e) {
        if (e instanceof ErrorValidacionUmbral) return json(res, 422, { error: e.message });
        throw e;
      }
    }

    if (ruta.startsWith('/api/')) return json(res, 404, { error: 'Recurso no encontrado' });
    return this.servirEstatico(ruta, res);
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

function json(res: ServerResponse, codigo: number, cuerpo: unknown): void {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(cuerpo));
}

function leerCuerpo(req: IncomingMessage): Promise<string> {
  return new Promise((ok, mal) => {
    let datos = '';
    req.on('data', (c) => {
      datos += c;
      if (datos.length > 64 * 1024) {
        mal(new Error('cuerpo demasiado grande'));
        req.destroy();
      }
    });
    req.on('end', () => ok(datos));
    req.on('error', mal);
  });
}
