/**
 * HU-02 — Como operador, quiero que las lecturas se guarden para consultar su historial.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { levantarEntorno, mensaje } from '../apoyo.js';

describe('HU-02 Persistencia de lecturas', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  before(async () => (e = await levantarEntorno()));
  after(() => e.cerrar());

  it('CA-02.1 toda lectura válida se guarda con zona, variable, dispositivo, valor, unidad, seq y ambos timestamps', async () => {
    await e.bus.publicar('vivero/A/humedad/lectura', mensaje('A-hum', 61.5, 1, '%', '2026-10-30T10:00:00.000Z'));
    const { status, cuerpo } = await e.get('/api/lecturas?zona=A&variable=humedad');
    assert.equal(status, 200);
    assert.equal(cuerpo.length, 1);
    const l = cuerpo[0];
    assert.equal(l.zona, 'A');
    assert.equal(l.variable, 'humedad');
    assert.equal(l.dispositivo, 'A-hum');
    assert.equal(l.valor, 61.5);
    assert.equal(l.unidad, '%');
    assert.equal(l.seq, 1);
    assert.equal(l.tsDispositivo, '2026-10-30T10:00:00.000Z');
    assert.ok(l.tsRecepcion);
  });

  it('CA-02.2 una lectura duplicada (mismo dispositivo y seq, reentrega QoS 1) se guarda una sola vez', async () => {
    const m = mensaje('A-hum', 62, 2, '%', '2026-10-30T10:00:05.000Z');
    for (let i = 0; i < 3; i++) await e.bus.publicar('vivero/A/humedad/lectura', m);
    const { cuerpo } = await e.get('/api/lecturas?zona=A&variable=humedad');
    assert.equal(cuerpo.filter((l: { seq: number }) => l.seq === 2).length, 1);
    assert.ok(e.app.ingesta.metricas.duplicadas >= 2);
  });

  it('CA-02.3 un mensaje inválido se descarta y la ingesta continúa con los siguientes', async () => {
    const antes = await e.lecturas.contar();
    await e.bus.publicar('vivero/A/humedad/lectura', '{esto no es json');
    await e.bus.publicar('vivero/A/humedad/lectura', mensaje('A-hum', 500, 3)); // fuera de rango
    await e.bus.publicar('vivero/A/humedad/lectura', mensaje('A-hum', 63, 4, '%', '2026-10-30T10:00:10.000Z'));
    assert.equal((await e.lecturas.contar()) - antes, 1);
    assert.ok(e.app.ingesta.metricas.descartadas >= 2);
  });

  it('CA-02.4 el historial se consulta por zona y variable, del más reciente al más antiguo, con límite', async () => {
    for (let s = 10; s < 20; s++) {
      await e.bus.publicar(
        'vivero/B/temperatura/lectura',
        mensaje('B-temp', 20 + s / 10, s, '°C', new Date(Date.UTC(2026, 9, 30, 11, 0, s)).toISOString()),
      );
    }
    const { cuerpo } = await e.get('/api/lecturas?zona=B&variable=temperatura&limite=5');
    assert.equal(cuerpo.length, 5);
    assert.deepEqual(cuerpo.map((l: { seq: number }) => l.seq), [19, 18, 17, 16, 15]);
    const sinParametros = await e.get('/api/lecturas?zona=B');
    assert.equal(sinParametros.status, 400);
  });

  it('CA-02.5 (ASR-2) con 20 sensores y duplicados inyectados se persiste el 100 % sin duplicados', async () => {
    const antes = await e.lecturas.contar();
    let enviados = 0;
    for (let ciclo = 0; ciclo < 30; ciclo++) {
      for (let s = 0; s < 20; s++) {
        const m = mensaje(`carga-${s}`, 50, ciclo + 1);
        await e.bus.publicar('vivero/C/humedad/lectura', m);
        enviados++;
        if (s % 4 === 0) await e.bus.publicar('vivero/C/humedad/lectura', m); // duplicado QoS 1
      }
    }
    assert.equal((await e.lecturas.contar()) - antes, enviados);
  });
});
