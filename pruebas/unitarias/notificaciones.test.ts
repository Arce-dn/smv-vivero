import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BusEventos } from '../../src/central/eventos.js';
import {
  CanalCorreoSimulado,
  CanalWebhook,
  type AvisoAlerta,
  type CanalNotificacion,
} from '../../src/central/notificaciones/canales.js';
import { ServicioNotificaciones } from '../../src/central/notificaciones/servicioNotificaciones.js';
import {
  RepositorioConsumidoresMemoria,
  RepositorioNotificacionesMemoria,
  type Alerta,
  type Consumidor,
} from '../../src/central/persistencia/repositorios.js';

const alerta: Alerta = {
  id: 7,
  zona: 'A',
  variable: 'temperatura',
  tipo: 'alto',
  severidad: 'critica',
  mensaje: 'Zona A: temperatura = 33 °C, por encima del máximo (30 °C).',
  valor: 33,
  regla: 'umbral:A/temperatura',
  lectura: null,
  estado: 'activa',
  tsCreacion: '2026-11-16T10:00:00.000Z',
  tsReconocida: null,
        reconocidaPor: null,
  tsResolucion: null,
};

class CanalPrueba implements CanalNotificacion {
  recibidos: { aviso: AvisoAlerta; destino: string }[] = [];
  fallosPendientes = 0;
  constructor(readonly nombre: string) {}
  async entregar(aviso: AvisoAlerta, destino: string) {
    if (this.fallosPendientes > 0) {
      this.fallosPendientes--;
      throw new Error('canal caído');
    }
    this.recibidos.push({ aviso, destino });
  }
}

function crear(consumidores: Consumidor[], canales: CanalNotificacion[]) {
  const eventos = new BusEventos();
  const registro = new RepositorioNotificacionesMemoria();
  const s = new ServicioNotificaciones(
    new RepositorioConsumidoresMemoria(consumidores),
    registro,
    eventos,
    canales,
    () => new Date('2026-11-16T10:00:01Z'),
    3,
    1,
  );
  s.iniciar();
  return { s, eventos, registro };
}

const C = (id: string, canal: Consumidor['canal'], destino: string, activo = true): Consumidor => ({
  id,
  nombre: id,
  canal,
  destino,
  activo,
});

describe('Notificación multicanal (HU-06)', () => {
  it('entrega la alerta a todos los consumidores activos, cada uno por su canal', async () => {
    const ws = new CanalPrueba('websocket');
    const correo = new CanalPrueba('correo');
    const { eventos, registro } = crear(
      [C('panel', 'websocket', '*'), C('jefe', 'correo', 'jefe@vivero.local'), C('apagado', 'correo', 'x@y.z', false)],
      [ws, correo],
    );
    eventos.emitir('alerta.creada', alerta);
    await eventos.enCalma();
    assert.equal(ws.recibidos.length, 1);
    assert.equal(correo.recibidos.length, 1);
    assert.equal(correo.recibidos[0].destino, 'jefe@vivero.local');
    assert.equal(registro.filas.length, 2); // el consumidor inactivo no recibe
    assert.ok(registro.filas.every((n) => n.estado === 'entregada' && n.alertaId === 7));
  });

  it('un canal que falla se reintenta y no impide la entrega por los demás', async () => {
    const ws = new CanalPrueba('websocket');
    const hook = new CanalPrueba('webhook');
    hook.fallosPendientes = 5;
    const { s, registro } = crear([C('panel', 'websocket', '*'), C('ext', 'webhook', 'http://x')], [ws, hook]);
    const r = await s.notificar({ evento: 'creada', alerta });
    assert.equal(ws.recibidos.length, 1);
    const fallida = r.find((n) => n.consumidor === 'ext')!;
    assert.equal(fallida.estado, 'fallida');
    assert.equal(fallida.intentos, 3);
    assert.match(fallida.detalle!, /canal caído/);
    assert.equal(registro.filas.length, 2);
  });

  it('un fallo transitorio se recupera con el reintento', async () => {
    const hook = new CanalPrueba('webhook');
    hook.fallosPendientes = 1;
    const { s } = crear([C('ext', 'webhook', 'http://x')], [hook]);
    const [n] = await s.notificar({ evento: 'creada', alerta });
    assert.equal(n.estado, 'entregada');
    assert.equal(n.intentos, 2);
  });

  it('ASR-6: se agrega un canal nuevo registrando un adaptador, sin modificar el emisor', async () => {
    const sms = new CanalPrueba('sms');
    const { s, eventos } = crear([C('guardia', 'sms' as Consumidor['canal'], '+50370000000')], []);
    s.registrarCanal(sms);
    eventos.emitir('alerta.creada', alerta);
    await eventos.enCalma();
    assert.equal(sms.recibidos.length, 1);
  });

  it('notifica también la resolución; el reconocimiento solo se refleja en el panel', async () => {
    const ws = new CanalPrueba('websocket');
    const correo = new CanalPrueba('correo');
    const { eventos } = crear([C('panel', 'websocket', '*'), C('jefe', 'correo', 'a@b.c')], [ws, correo]);
    eventos.emitir('alerta.actualizada', { ...alerta, estado: 'reconocida' });
    eventos.emitir('alerta.actualizada', { ...alerta, estado: 'resuelta' });
    await eventos.enCalma();
    assert.equal(ws.recibidos.length, 2);
    assert.equal(correo.recibidos.length, 1);
    assert.equal(correo.recibidos[0].aviso.evento, 'resuelta');
  });

  it('valida los datos de un consumidor nuevo', async () => {
    const { s } = crear([], []);
    await assert.rejects(s.guardarConsumidor({ id: 'X Y', canal: 'correo', destino: 'a@b.c' }), /id/);
    await assert.rejects(s.guardarConsumidor({ id: 'ok', canal: 'fax', destino: '1' }), /Canal/);
    await assert.rejects(s.guardarConsumidor({ id: 'ok', canal: 'webhook', destino: 'ftp://x' }), /URL/);
    await assert.rejects(s.guardarConsumidor({ id: 'ok', canal: 'correo', destino: 'sin-arroba' }), /dirección/);
    const c = await s.guardarConsumidor({ id: 'ok', nombre: 'Ok', canal: 'correo', destino: 'a@b.c' });
    assert.equal(c.activo, true);
    const off = await s.guardarConsumidor({ id: 'ok', activo: false });
    assert.equal(off.destino, 'a@b.c');
    assert.equal(off.activo, false);
  });
});

describe('Adaptadores de canal', () => {
  it('correo simulado: escribe el mensaje en el buzón con asunto según severidad', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'smv-buzon-'));
    const canal = new CanalCorreoSimulado(dir);
    await canal.entregar({ evento: 'creada', alerta }, 'jefe@vivero.local');
    const linea = JSON.parse((await readFile(join(dir, 'buzon.jsonl'), 'utf8')).trim());
    assert.equal(linea.para, 'jefe@vivero.local');
    assert.match(linea.asunto, /\[CRITICA\] Alerta en zona A/);
    assert.equal(canal.enviados.length, 1);
  });

  it('webhook: hace POST JSON y falla si el destino responde con error', async () => {
    const llamadas: { url: string; cuerpo: unknown }[] = [];
    let estado = 204;
    const fetchFalso = (async (url: string, init: RequestInit) => {
      llamadas.push({ url, cuerpo: JSON.parse(String(init.body)) });
      return new Response(null, { status: estado });
    }) as unknown as typeof fetch;
    const canal = new CanalWebhook(1000, fetchFalso);
    await canal.entregar({ evento: 'creada', alerta }, 'http://ext/alertas');
    assert.equal((llamadas[0].cuerpo as { alerta: Alerta }).alerta.id, 7);
    estado = 500;
    await assert.rejects(canal.entregar({ evento: 'creada', alerta }, 'http://ext/alertas'), /500/);
  });
});
