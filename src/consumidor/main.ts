/**
 * Consumidor de alertas de ejemplo (canal webhook, HU-06). Representa a un sistema
 * externo que recibe las alertas del SMV por HTTP POST. Expone lo recibido en
 * GET / para comprobar la entrega multicanal durante la demostración.
 * Variables de entorno: PUERTO (por defecto 4000).
 */
import { createServer } from 'node:http';

const puerto = Number(process.env.PUERTO ?? 4000);
const recibidas: unknown[] = [];

createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/alertas') {
    let cuerpo = '';
    req.on('data', (c) => (cuerpo += c));
    req.on('end', () => {
      try {
        const aviso = JSON.parse(cuerpo);
        recibidas.unshift({ recibido: new Date().toISOString(), ...aviso });
        if (recibidas.length > 100) recibidas.pop();
        console.log(`[consumidor-webhook] alerta ${aviso.evento}: ${aviso.alerta?.mensaje}`);
        res.writeHead(204).end();
      } catch {
        res.writeHead(400).end();
      }
    });
    return;
  }
  if (req.method === 'GET' && (req.url === '/' || req.url === '/alertas')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(recibidas, null, 2));
    return;
  }
  res.writeHead(404).end();
}).listen(puerto, () => console.log(`[consumidor-webhook] escuchando en :${puerto}`));
