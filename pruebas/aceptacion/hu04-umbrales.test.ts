/**
 * HU-04 — Como operador, quiero configurar umbrales por zona y variable.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clienteWs, levantarEntorno, mensaje } from '../apoyo.js';

describe('HU-04 Configuración de umbrales por zona y variable', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  before(async () => (e = await levantarEntorno()));
  after(() => e.cerrar());

  it('CA-04.1 el operador define mínimo y máximo para una zona y variable y queda guardado', async () => {
    const r = await e.put('/api/umbrales/A/temperatura', { minimo: 18, maximo: 30 });
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.minimo, 18);
    assert.equal(r.cuerpo.maximo, 30);
    const otra = await e.put('/api/umbrales/B/temperatura', { minimo: 20, maximo: 32 });
    assert.equal(otra.status, 200);
    const lista = await e.get('/api/umbrales');
    assert.ok(lista.cuerpo.some((u: { zona: string; maximo: number }) => u.zona === 'A' && u.maximo === 30));
    assert.ok(lista.cuerpo.some((u: { zona: string; maximo: number }) => u.zona === 'B' && u.maximo === 32));
  });

  it('CA-04.2 se rechazan datos inválidos con un mensaje claro y sin modificar el umbral vigente', async () => {
    const casos: [string, unknown, RegExp][] = [
      ['/api/umbrales/A/temperatura', { minimo: 30, maximo: 18 }, /menor que el máximo/],
      ['/api/umbrales/A/temperatura', { minimo: 'frío', maximo: 30 }, /números/],
      ['/api/umbrales/Z/temperatura', { minimo: 18, maximo: 30 }, /zona/],
      ['/api/umbrales/A/presion', { minimo: 1, maximo: 3 }, /variable/],
      ['/api/umbrales/A/humedad', { minimo: -10, maximo: 150 }, /entre 0 y 100/],
    ];
    for (const [ruta, cuerpo, patron] of casos) {
      const r = await e.put(ruta, cuerpo);
      assert.equal(r.status, 422, ruta);
      assert.match(r.cuerpo.error, patron);
    }
    const malJson = await e.put('/api/umbrales/A/temperatura', '{no-json');
    assert.equal(malJson.status, 400);
    const vigente = (await e.get('/api/umbrales')).cuerpo.find(
      (u: { zona: string; variable: string }) => u.zona === 'A' && u.variable === 'temperatura',
    );
    assert.equal(vigente.minimo, 18);
    assert.equal(vigente.maximo, 30);
  });

  it('CA-04.3 el cambio de umbral se refleja de inmediato en el estado mostrado en el panel', async () => {
    await e.bus.publicar('vivero/A/temperatura/lectura', mensaje('A-temp', 29, 1, '°C'));
    let estado = (await e.get('/api/estado')).cuerpo.lecturas.find((l: { dispositivo: string }) => l.dispositivo === 'A-temp');
    assert.equal(estado.estado, 'normal');

    const ws = await clienteWs(e.puerto);
    await e.put('/api/umbrales/A/temperatura', { minimo: 18, maximo: 28 });
    const { mensaje: m } = await ws.esperar((x) => x.tipo === 'umbral' && x.datos.zona === 'A');
    assert.equal(m.datos.maximo, 28); // el panel recibe el nuevo umbral en vivo

    estado = (await e.get('/api/estado')).cuerpo.lecturas.find((l: { dispositivo: string }) => l.dispositivo === 'A-temp');
    assert.equal(estado.estado, 'alto');
    ws.cerrar();
  });

  it('CA-04.4 las lecturas siguientes se evalúan con el umbral nuevo', async () => {
    await e.put('/api/umbrales/B/humedad', { minimo: 60, maximo: 80 });
    const ws = await clienteWs(e.puerto);
    await e.bus.publicar('vivero/B/humedad/lectura', mensaje('B-hum', 55, 1));
    const { mensaje: m } = await ws.esperar((x) => x.tipo === 'lectura' && x.datos.dispositivo === 'B-hum');
    assert.equal(m.datos.estado, 'bajo');
    ws.cerrar();
  });
});
