/**
 * HU-03 — Como operador, quiero ver el estado de cada zona en tiempo real en un panel.
 * (Pruebas de aceptación de la API que alimenta el panel; la interfaz se verifica
 *  además con la prueba e2e en navegador, pruebas/e2e/panel.test.ts.)
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clienteWs, levantarEntorno, mensaje } from '../apoyo.js';

describe('HU-03 Panel en tiempo real por zonas', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  before(async () => (e = await levantarEntorno()));
  after(() => e.cerrar());

  it('CA-03.1 el panel obtiene las zonas y variables a mostrar y el último valor de cada una', async () => {
    const cat = await e.get('/api/catalogo');
    assert.deepEqual(cat.cuerpo.zonas, ['A', 'B', 'C']);
    assert.equal(cat.cuerpo.variables.length, 3);

    await e.bus.publicar('vivero/A/humedad/lectura', mensaje('A-hum', 60, 1, '%', '2026-10-30T10:00:00.000Z'));
    await e.bus.publicar('vivero/A/humedad/lectura', mensaje('A-hum', 64, 2, '%', '2026-10-30T10:00:05.000Z'));
    const { cuerpo } = await e.get('/api/estado');
    const a = cuerpo.lecturas.find((l: { zona: string; variable: string }) => l.zona === 'A' && l.variable === 'humedad');
    assert.equal(a.valor, 64);
    assert.equal(a.unidad, '%');
  });

  it('CA-03.2 una nueva lectura llega al panel por WebSocket sin recargar, en ≤ 2 s', async () => {
    const ws = await clienteWs(e.puerto);
    const inicio = Date.now();
    await e.bus.publicar('vivero/B/temperatura/lectura', mensaje('B-temp', 27.3, 1, '°C'));
    const { mensaje: m } = await ws.esperar((x) => x.tipo === 'lectura' && x.datos.dispositivo === 'B-temp');
    assert.ok(Date.now() - inicio <= 2000);
    assert.equal(m.datos.valor, 27.3);
    assert.equal(m.datos.zona, 'B');
    ws.cerrar();
  });

  it('CA-03.3 cada lectura indica su estado (normal, bajo, alto, sin umbral) según el umbral', async () => {
    await e.put('/api/umbrales/C/humedad_suelo', { minimo: 30, maximo: 60 });
    const ws = await clienteWs(e.puerto);
    const casos: [number, string][] = [[45, 'normal'], [20, 'bajo'], [75, 'alto']];
    let seq = 1;
    for (const [valor, esperado] of casos) {
      await e.bus.publicar('vivero/C/humedad_suelo/lectura', mensaje('C-suelo', valor, seq++));
      const { mensaje: m } = await ws.esperar((x) => x.tipo === 'lectura' && x.datos.valor === valor);
      assert.equal(m.datos.estado, esperado);
    }
    await e.bus.publicar('vivero/C/temperatura/lectura', mensaje('C-temp', 25, 1, '°C'));
    const { mensaje: sin } = await ws.esperar((x) => x.tipo === 'lectura' && x.datos.dispositivo === 'C-temp');
    assert.equal(sin.datos.estado, 'sin_umbral');
    ws.cerrar();
  });

  it('CA-03.4 un panel que se reconecta recupera el estado actual por REST', async () => {
    await e.bus.publicar('vivero/C/humedad/lectura', mensaje('C-hum', 70, 1));
    const ws = await clienteWs(e.puerto); // se conecta después de la lectura
    const { cuerpo } = await e.get('/api/estado');
    assert.ok(cuerpo.lecturas.some((l: { dispositivo: string }) => l.dispositivo === 'C-hum'));
    ws.cerrar();
  });

  it('CA-03.5 (ASR-7) sin ningún panel conectado la ingesta y la persistencia siguen operando', async () => {
    for (let i = 0; i < 100 && e.app.api.clientesConectados > 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(e.app.api.clientesConectados, 0);
    const antes = await e.lecturas.contar();
    await e.bus.publicar('vivero/A/temperatura/lectura', mensaje('A-temp', 24, 99, '°C'));
    assert.equal((await e.lecturas.contar()) - antes, 1);
  });
});
