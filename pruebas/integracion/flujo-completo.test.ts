/**
 * Prueba de integración con la infraestructura real (se ejecuta en CI con
 * contenedores de servicio): simulador → Mosquitto → ingesta → PostgreSQL → API,
 * y en Release 2: reglas → alertas → notificaciones y control de actuadores por MQTT.
 * Variables requeridas: DATABASE_URL y MQTT_URL. Sin ellas la prueba se omite.
 * Si el broker exige usuarios (ACL), MQTT_USUARIO/MQTT_CLAVE y MQTT_CLAVE_NODOS.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { createServer, type Server } from 'node:http';
import { idNodo, topicoDisponibilidad, VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { crearAplicacion, type Aplicacion } from '../../src/central/aplicacion.js';

const DATABASE_URL = process.env.DATABASE_URL;
const MQTT_URL = process.env.MQTT_URL;
const omitir = !DATABASE_URL || !MQTT_URL ? 'requiere DATABASE_URL y MQTT_URL' : false;

const esperar = async (cond: () => Promise<boolean>, ms = 5000) => {
  const inicio = Date.now();
  while (Date.now() - inicio < ms) {
    if (await cond()) return Date.now() - inicio;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`condición no cumplida en ${ms} ms`);
};

describe('Integración: Mosquitto + PostgreSQL', { skip: omitir }, () => {
  let app: Aplicacion;
  let base: string;
  let cerrar: () => Promise<void>;
  let busNodo: import('../../src/adaptadores/busMqtt.js').BusMqtt;
  let nodoB: NodoSimulado;
  let webhook: Server;
  const recibidosWebhook: { evento: string; alerta: { id: number; zona: string } }[] = [];

  const pedir = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const r = await fetch(base + ruta, {
      method: metodo,
      headers: { 'Content-Type': 'application/json' },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    return { status: r.status, cuerpo: await r.json() };
  };

  before(async () => {
    const { BusMqtt } = await import('../../src/adaptadores/busMqtt.js');
    const pg = await import('../../src/adaptadores/repositoriosPg.js');
    const pool = await pg.crearPool(DATABASE_URL!);
    await pg.aplicarEsquema(pool, resolve('infra/db/init.sql'));
    await pool.query(`DELETE FROM notificacion; DELETE FROM comando WHERE zona = 'B';
                      UPDATE alerta SET estado = 'resuelta' WHERE zona = 'B';`);
    await pool.query("DELETE FROM lectura WHERE dispositivo LIKE 'B-%' AND NOT EXISTS (SELECT 1 FROM alerta a WHERE a.lectura_dispositivo = lectura.dispositivo)");
    await pool.query("UPDATE actuador SET modo = 'automatico', estado = 'OFF', ultimo_cambio = NULL, ultimo_apagado = NULL WHERE zona = 'B'");
    await pool.query("INSERT INTO parametro (clave, valor) VALUES ('parada_emergencia','false') ON CONFLICT (clave) DO UPDATE SET valor = 'false'");

    // Consumidor webhook de prueba (sistema externo, HU-06).
    webhook = createServer((req, res) => {
      let c = '';
      req.on('data', (d) => (c += d));
      req.on('end', () => {
        recibidosWebhook.push(JSON.parse(c));
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((ok) => webhook.listen(0, '127.0.0.1', () => ok()));
    const puertoWebhook = (webhook.address() as { port: number }).port;
    await pool.query(
      `INSERT INTO consumidor (id, nombre, canal, destino) VALUES ('ci-webhook','CI','webhook',$1)
       ON CONFLICT (id) DO UPDATE SET destino = EXCLUDED.destino, activo = true`,
      [`http://127.0.0.1:${puertoWebhook}/alertas`],
    );
    await pool.query("UPDATE consumidor SET activo = false WHERE id = 'sistema-externo'");

    const busCentral = await BusMqtt.conectar(MQTT_URL!, {
      clientId: `ci-central-${Date.now()}`,
      username: process.env.MQTT_USUARIO,
      password: process.env.MQTT_CLAVE,
    });
    busNodo = await BusMqtt.conectar(MQTT_URL!, {
      clientId: `ci-nodo-${Date.now()}`,
      username: process.env.MQTT_CLAVE_NODOS ? idNodo('B') : undefined,
      password: process.env.MQTT_CLAVE_NODOS,
    });
    // Limpia los estados retenidos de ejecuciones anteriores (mensaje retenido vacío).
    for (const t of ['vivero/B/riego/estado', 'vivero/B/ventilacion/estado']) await busNodo.publicar(t, '', 1, true);
    app = await crearAplicacion({
      bus: busCentral,
      catalogo: await pg.cargarCatalogoPg(pool),
      repos: pg.crearRepositoriosPg(pool),
      opcionesNotificacion: { esperaBaseMs: 50 },
    });
    base = `http://127.0.0.1:${await app.api.escuchar(0, '127.0.0.1')}`;
    nodoB = await new NodoSimulado('B', VARIABLES_POR_DEFECTO, busNodo).conActuadores(['riego', 'ventilacion']);
    cerrar = async () => {
      nodoB.actuadores.forEach((a) => a.detener());
      app.detener();
      await app.api.cerrar();
      await busCentral.cerrar();
      await busNodo.cerrar();
      await pool.query("DELETE FROM notificacion WHERE consumidor = 'ci-webhook'; DELETE FROM consumidor WHERE id = 'ci-webhook'");
      await pool.query("UPDATE consumidor SET activo = true WHERE id = 'sistema-externo'");
      await pool.end();
      await new Promise<void>((ok) => webhook.close(() => ok()));
    };
  });
  after(() => cerrar?.());

  it('HU-01/HU-02: las lecturas publicadas por MQTT quedan persistidas en PostgreSQL', async () => {
    const antes = (await pedir('GET', '/api/lecturas?zona=B&variable=humedad&limite=1000')).cuerpo.length;
    await nodoB.ciclo();
    await nodoB.ciclo();
    await esperar(async () => (await pedir('GET', '/api/lecturas?zona=B&variable=humedad&limite=1000')).cuerpo.length === antes + 2);
  });

  it('HU-02: un duplicado reenviado por MQTT no se guarda dos veces (restricción UNIQUE)', async () => {
    const m = JSON.stringify({ id: 'B-hum', valor: 50, unidad: '%', ts: '2026-10-30T12:00:00.000Z', seq: 9999 });
    await busNodo.publicar('vivero/B/humedad/lectura', m);
    await busNodo.publicar('vivero/B/humedad/lectura', m);
    await new Promise((r) => setTimeout(r, 500));
    const filas = (await pedir('GET', '/api/lecturas?zona=B&variable=humedad&limite=1000')).cuerpo as { seq: number }[];
    assert.equal(filas.filter((f) => f.seq === 9999).length, 1);
  });

  it('HU-04: el umbral (con histéresis) se guarda en PostgreSQL y se valida', async () => {
    const ok = await pedir('PUT', '/api/umbrales/B/humedad_suelo', { minimo: 25, maximo: 65, histeresis: 2 });
    assert.equal(ok.status, 200);
    const mal = await pedir('PUT', '/api/umbrales/B/humedad_suelo', { minimo: 70, maximo: 40 });
    assert.equal(mal.status, 422);
    const lista = (await pedir('GET', '/api/umbrales')).cuerpo as { zona: string; variable: string; histeresis: number }[];
    assert.equal(lista.find((u) => u.zona === 'B' && u.variable === 'humedad_suelo')?.histeresis, 2);
  });

  it('HU-05/06/07 (ASR-1): suelo seco → alerta persistida, notificada por webhook y riego confirmado por MQTT en ≤ 5 s', async () => {
    const inicio = Date.now();
    nodoB.generador.fijar('humedad_suelo', 12);
    await nodoB.ciclo();
    await esperar(async () => recibidosWebhook.some((r) => r.evento === 'creada' && r.alerta.zona === 'B'), 5000);
    await esperar(async () => {
      const a = (await pedir('GET', '/api/actuadores')).cuerpo as { id: string; estado: string }[];
      return a.find((x) => x.id === 'B-riego')?.estado === 'ON';
    }, 5000);
    assert.ok(Date.now() - inicio <= 5000, `tomó ${Date.now() - inicio} ms`);
    const comandos = (await pedir('GET', '/api/comandos?actuador=B-riego&limite=5')).cuerpo as { origen: string; estado: string; alertaId: number }[];
    assert.equal(comandos[0].origen, 'automatico');
    assert.equal(comandos[0].estado, 'confirmado');
    assert.ok(comandos[0].alertaId > 0);
    const notif = (await pedir('GET', '/api/notificaciones?limite=20')).cuerpo as { consumidor: string; estado: string }[];
    assert.ok(notif.some((n) => n.consumidor === 'ci-webhook' && n.estado === 'entregada'));
    assert.ok(notif.some((n) => n.consumidor === 'encargado' && n.estado === 'entregada'));
  });

  it('HU-08 (ASR-4): en modo manual se rechaza y registra la orden automática; la manual sí se ejecuta', async () => {
    await pedir('PUT', '/api/actuadores/B-ventilacion/modo', { modo: 'manual' });
    nodoB.generador.fijar('temperatura', 38);
    await nodoB.ciclo();
    await esperar(async () => {
      const c = (await pedir('GET', '/api/comandos?actuador=B-ventilacion&limite=5')).cuerpo as { estado: string; origen: string }[];
      return c.some((x) => x.origen === 'automatico' && x.estado === 'rechazado');
    });
    const manual = await pedir('POST', '/api/actuadores/B-ventilacion/comando', { accion: 'ON', duracion_s: 30 });
    assert.equal(manual.status, 202);
    await esperar(async () => (await pedir('GET', `/api/comandos?actuador=B-ventilacion&limite=1`)).cuerpo[0].estado === 'confirmado');
    const excedida = await pedir('POST', '/api/actuadores/B-riego/comando', { accion: 'ON', duracion_s: 5000 });
    assert.equal(excedida.status, 409); // B-riego está en automático y además excede la duración
  });

  it('Parada de emergencia: apaga los actuadores encendidos y bloquea encendidos', async () => {
    const r = await pedir('POST', '/api/parada', { activa: true });
    assert.equal(r.status, 200);
    await esperar(async () => {
      const a = (await pedir('GET', '/api/actuadores')).cuerpo as { zona: string; estado: string }[];
      return a.filter((x) => x.zona === 'B').every((x) => x.estado !== 'ON');
    });
    const bloqueada = await pedir('POST', '/api/actuadores/B-ventilacion/comando', { accion: 'ON', duracion_s: 30 });
    assert.equal(bloqueada.status, 409);
    assert.match(bloqueada.cuerpo.motivo, /Parada de emergencia/);
    await pedir('POST', '/api/parada', { activa: false });
    await pedir('PUT', '/api/actuadores/B-ventilacion/modo', { modo: 'automatico' });
  });

  it('ASR-3: la última voluntad (offline) de un nodo genera una alerta que se resuelve al volver online', async () => {
    await busNodo.publicar(topicoDisponibilidad(idNodo('B')), 'offline', 1, true);
    await esperar(async () => {
      const a = (await pedir('GET', '/api/alertas?estado=abiertas')).cuerpo as { tipo: string; zona: string }[];
      return a.some((x) => x.tipo === 'nodo_desconectado' && x.zona === 'B');
    });
    await busNodo.publicar(topicoDisponibilidad(idNodo('B')), 'online', 1, true);
    await esperar(async () => {
      const a = (await pedir('GET', '/api/alertas?estado=abiertas')).cuerpo as { tipo: string; zona: string }[];
      return !a.some((x) => x.tipo === 'nodo_desconectado' && x.zona === 'B');
    });
  });

  it('C8 (ACL del broker): un nodo no puede publicar lecturas de otra zona ni conectarse sin credenciales', { skip: !process.env.MQTT_CLAVE_NODOS && 'broker sin ACL' }, async () => {
    const m = JSON.stringify({ id: 'A-hum', valor: 50, unidad: '%', ts: new Date().toISOString(), seq: 777777 });
    await busNodo.publicar('vivero/A/humedad/lectura', m); // nodo-B intenta suplantar a la zona A
    await new Promise((r) => setTimeout(r, 500));
    const filas = (await pedir('GET', '/api/lecturas?zona=A&variable=humedad&limite=1000')).cuerpo as { seq: number }[];
    assert.equal(filas.filter((f) => f.seq === 777777).length, 0);
    const mqtt = await import('mqtt');
    const anonimo = mqtt.connect(MQTT_URL!, { reconnectPeriod: 0, connectTimeout: 3000 });
    const rechazo = await new Promise<string>((ok) => {
      anonimo.once('connect', () => ok('conectado'));
      anonimo.once('error', (e) => ok(e.message));
    });
    anonimo.end(true);
    assert.match(rechazo, /Not authorized|Bad username|unauthorized/i);
  });

  it('ASR-7/C6: con el servicio detenido, el broker retiene las lecturas (sesión persistente) y se entregan al volver', async () => {
    const { BusMqtt } = await import('../../src/adaptadores/busMqtt.js');
    const id = `ci-sesion-${Date.now()}`;
    const opciones = { clientId: id, username: process.env.MQTT_USUARIO, password: process.env.MQTT_CLAVE, sesionPersistente: true };
    const primero = await BusMqtt.conectar(MQTT_URL!, opciones);
    await primero.suscribir('vivero/+/+/lectura', () => undefined);
    await primero.cerrar(); // el "servicio" se detiene
    const m = JSON.stringify({ id: 'B-hum', valor: 51, unidad: '%', ts: new Date().toISOString(), seq: 424242 });
    await busNodo.publicar('vivero/B/humedad/lectura', m, 1);
    const segundo = await BusMqtt.conectar(MQTT_URL!, opciones); // vuelve a arrancar
    await new Promise((r) => setTimeout(r, 300)); // los módulos se suscriben después de conectar
    const recibidos: string[] = [];
    await segundo.suscribir('vivero/+/+/lectura', (_t, p) => void recibidos.push(p));
    await esperar(async () => recibidos.some((p) => p.includes('424242')), 3000);
    await segundo.cerrar();
  });
});
