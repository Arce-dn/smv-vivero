/**
 * HU-05 — Como operador, quiero que se genere una alerta cuando una lectura salga
 * de los umbrales.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clienteWs, esperarQue, levantarEntorno, mensaje } from '../apoyo.js';

describe('HU-05 Generación de alertas por umbral', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let seq = 0;
  const publicar = async (valor: number, ts = new Date().toISOString()) => {
    await e.bus.publicar('vivero/A/temperatura/lectura', mensaje('A-temp', valor, ++seq, '°C', ts));
    await e.calma();
  };
  const abiertas = async () =>
    (await e.get('/api/alertas?estado=abiertas')).cuerpo.filter((a: { regla: string }) => a.regla === 'umbral:A/temperatura');

  before(async () => {
    e = await levantarEntorno({ umbrales: true });
    // Esta historia verifica solo alertas: se desactiva la regla de ventilación para no mezclar con HU-07.
    await e.put('/api/reglas-accion/A-calor', { activa: false });
  });
  after(() => e.cerrar());

  it('CA-05.1 una lectura fuera de umbral genera una alerta con zona, variable, valor, severidad y mensaje', async () => {
    await publicar(33.5);
    const [a] = await abiertas();
    assert.equal(a.zona, 'A');
    assert.equal(a.variable, 'temperatura');
    assert.equal(a.tipo, 'alto');
    assert.equal(a.valor, 33.5);
    assert.equal(a.severidad, 'critica');
    assert.equal(a.estado, 'activa');
    assert.match(a.mensaje, /Temperatura = 33.5 °C, por encima del máximo \(30 °C\)/);
  });

  it('CA-05.2 la alerta referencia la regla y la lectura que la originó', async () => {
    const [a] = await abiertas();
    assert.equal(a.regla, 'umbral:A/temperatura');
    assert.equal(a.lectura.dispositivo, 'A-temp');
    assert.equal(a.lectura.seq, 1);
  });

  it('CA-05.3 mientras la variable siga fuera o dentro de la banda de histéresis no se repite la alerta', async () => {
    for (const v of [34, 30.2, 29.8, 31]) await publicar(v);
    assert.equal((await abiertas()).length, 1);
    assert.equal((await e.get('/api/alertas')).cuerpo.length, 1);
  });

  it('CA-05.4 la alerta se resuelve sola cuando la variable vuelve dentro de la banda (mín + h, máx − h)', async () => {
    await publicar(29.0);
    assert.equal((await abiertas()).length, 0);
    const [historica] = (await e.get('/api/alertas')).cuerpo;
    assert.equal(historica.estado, 'resuelta');
    assert.ok(historica.tsResolucion);
  });

  it('CA-05.5 el operador reconoce una alerta activa desde el panel; queda abierta hasta resolverse', async () => {
    await publicar(15);
    const [a] = await abiertas();
    assert.equal(a.tipo, 'bajo');
    const ws = await clienteWs(e.puerto);
    const r = await e.post(`/api/alertas/${a.id}/reconocer`);
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.estado, 'reconocida');
    await ws.esperar((m) => m.tipo === 'alerta' && m.datos.estado === 'reconocida');
    assert.equal((await e.post(`/api/alertas/${a.id}/reconocer`)).status, 409);
    assert.equal((await e.post('/api/alertas/9999/reconocer')).status, 404);
    assert.equal((await abiertas())[0].estado, 'reconocida');
    ws.cerrar();
  });

  it('CA-05.6 (ASR-1) la alerta llega al panel en ≤ 5 s desde la publicación del sensor', async () => {
    await publicar(24); // normaliza
    const ws = await clienteWs(e.puerto);
    const inicio = Date.now();
    await e.bus.publicar('vivero/A/temperatura/lectura', mensaje('A-temp', 36, ++seq, '°C'));
    const { mensaje: m } = await ws.esperar((x) => x.tipo === 'alerta' && x.datos.valor === 36, 5000);
    assert.equal(m.datos.estado, 'activa');
    assert.ok(Date.now() - inicio <= 5000);
    ws.cerrar();
  });

  it('CA-05.7 sin umbral configurado o con lecturas tardías no se generan alertas', async () => {
    const antes = (await e.get('/api/alertas')).cuerpo.length;
    await e.bus.publicar(
      'vivero/A/humedad/lectura',
      mensaje('A-hum', 99, 1, '%', new Date(Date.now() - 3600_000).toISOString()), // tardía (store & forward)
    );
    await e.calma();
    assert.equal((await e.get('/api/alertas')).cuerpo.length, antes);
    await esperarQue(async () => (await e.lecturas.contar()) > 0);
  });
});
