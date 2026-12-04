/**
 * HU-06 — Como consumidor de alertas, quiero recibirlas por varios canales
 * (panel y un canal adicional).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { idNodo, topicoDisponibilidad } from '../../src/compartido/contrato.js';
import { clienteWs, esperarQue, levantarEntorno, mensaje } from '../apoyo.js';

describe('HU-06 Notificación multicanal', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let servidorWebhook: Server;
  let urlWebhook: string;
  const webhook: { evento: string; alerta: { id: number; mensaje: string } }[] = [];
  let falloWebhook = false;

  before(async () => {
    servidorWebhook = createServer((req, res) => {
      let c = '';
      req.on('data', (d) => (c += d));
      req.on('end', () => {
        if (falloWebhook) return res.writeHead(503).end();
        webhook.push(JSON.parse(c));
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((ok) => servidorWebhook.listen(0, '127.0.0.1', () => ok()));
    urlWebhook = `http://127.0.0.1:${(servidorWebhook.address() as { port: number }).port}/alertas`;
    e = await levantarEntorno({ umbrales: true, webhook: urlWebhook });
    await e.put('/api/reglas-accion/A-calor', { activa: false });
  });
  after(async () => {
    await e.cerrar();
    await new Promise<void>((ok) => servidorWebhook.close(() => ok()));
  });

  it('CA-06.1 una alerta se entrega a la vez al panel (WebSocket), por correo y por webhook', async () => {
    const ws = await clienteWs(e.puerto);
    await e.bus.publicar('vivero/A/temperatura/lectura', mensaje('A-temp', 33, 1, '°C'));
    await e.calma();
    await ws.esperar((m) => m.tipo === 'alerta' && m.datos.zona === 'A');
    assert.equal(webhook.length, 1);
    assert.equal(webhook[0].evento, 'creada');
    const buzon = (await e.get('/api/buzon')).cuerpo;
    assert.equal(buzon[0].para, 'encargado@vivero.local');
    assert.match(buzon[0].asunto, /Alerta en zona A/);
    ws.cerrar();
  });

  it('CA-06.2 todos los canales reciben el mismo contenido (formato consistente)', async () => {
    const [a] = (await e.get('/api/alertas?estado=abiertas')).cuerpo;
    assert.equal(webhook[0].alerta.id, a.id);
    assert.equal(webhook[0].alerta.mensaje, a.mensaje);
    assert.ok((await e.get('/api/buzon')).cuerpo[0].cuerpo.includes(a.mensaje));
  });

  it('CA-06.3 cada entrega queda registrada con consumidor, canal y resultado', async () => {
    const n = (await e.get('/api/notificaciones')).cuerpo as { consumidor: string; canal: string; estado: string }[];
    assert.deepEqual(
      n.map((x) => `${x.consumidor}:${x.canal}:${x.estado}`).sort(),
      ['encargado:correo:entregada', 'panel:websocket:entregada', 'sistema-externo:webhook:entregada'],
    );
  });

  it('CA-06.4 si un canal falla se reintenta y se registra el fallo sin afectar a los demás', async () => {
    falloWebhook = true;
    await e.bus.publicar('vivero/B/temperatura/lectura', mensaje('B-temp', 36, 1, '°C'));
    await e.calma();
    const n = (await e.get('/api/notificaciones')).cuerpo as { consumidor: string; estado: string; intentos: number }[];
    const ext = n.find((x) => x.consumidor === 'sistema-externo')!;
    assert.equal(ext.estado, 'fallida');
    assert.equal(ext.intentos, 3);
    assert.ok(n.slice(0, 3).some((x) => x.consumidor === 'encargado' && x.estado === 'entregada'));
    falloWebhook = false;
  });

  it('CA-06.5 también se notifica cuando la alerta se resuelve', async () => {
    await e.bus.publicar('vivero/A/temperatura/lectura', mensaje('A-temp', 25, 2, '°C'));
    await e.calma();
    assert.ok(webhook.some((w) => w.evento === 'resuelta'));
  });

  it('CA-06.6 un consumidor puede darse de alta o desactivarse sin reiniciar el sistema', async () => {
    const alta = await e.post('/api/consumidores', { id: 'tecnico', nombre: 'Técnico', canal: 'correo', destino: 'tecnico@vivero.local' });
    assert.equal(alta.status, 201);
    await e.put('/api/consumidores/sistema-externo', { activo: false });
    const previos = webhook.length;
    await e.bus.publicar('vivero/C/temperatura/lectura', mensaje('C-temp', 40, 1, '°C'));
    await e.calma();
    assert.equal(webhook.length, previos);
    assert.ok((await e.get('/api/buzon')).cuerpo.some((c: { para: string }) => c.para === 'tecnico@vivero.local'));
    assert.equal((await e.post('/api/consumidores', { id: 'x', canal: 'webhook', destino: 'no-url' })).status, 422);
  });

  it('CA-06.7 (ASR-3) la desconexión de un nodo (última voluntad) se notifica como alerta crítica', async () => {
    await e.bus.simularUltimaVoluntad(topicoDisponibilidad(idNodo('C')), 'offline');
    await e.calma();
    const abiertas = (await e.get('/api/alertas?estado=abiertas')).cuerpo as { tipo: string; zona: string; severidad: string }[];
    const caida = abiertas.find((a) => a.tipo === 'nodo_desconectado');
    assert.equal(caida?.zona, 'C');
    assert.equal(caida?.severidad, 'critica');
    assert.ok((await e.get('/api/buzon')).cuerpo.some((c: { asunto: string }) => /CRITICA/.test(c.asunto)));
    await e.bus.publicar(topicoDisponibilidad(idNodo('C')), 'online', 1, true);
    await e.calma();
    await esperarQue(async () =>
      !(await e.get('/api/alertas?estado=abiertas')).cuerpo.some((a: { tipo: string }) => a.tipo === 'nodo_desconectado'),
    );
    assert.equal((await e.get('/api/nodos')).cuerpo.find((n: { nodo: string }) => n.nodo === 'nodo-C').estado, 'online');
  });
});
