/**
 * HU-01 — Como técnico, quiero que los sensores (reales o simulados) publiquen
 * lecturas para que el sistema las reciba.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { levantarEntorno } from '../apoyo.js';

describe('HU-01 Publicación de lecturas vía MQTT', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  before(async () => (e = await levantarEntorno()));
  after(() => e.cerrar());

  it('CA-01.1 un nodo publica una lectura por variable en vivero/{zona}/{variable}/lectura con QoS 1', async () => {
    const nodo = new NodoSimulado('A', VARIABLES_POR_DEFECTO, e.bus);
    await nodo.ciclo();
    const ultimos = e.bus.publicados.slice(-3);
    assert.deepEqual(
      ultimos.map((p) => p.topico).sort(),
      ['vivero/A/humedad/lectura', 'vivero/A/humedad_suelo/lectura', 'vivero/A/temperatura/lectura'],
    );
    assert.ok(ultimos.every((p) => p.qos === 1));
  });

  it('CA-01.2 cada mensaje cumple el contrato JSON {id, valor, unidad, ts, seq} con seq creciente', async () => {
    const nodo = new NodoSimulado('B', VARIABLES_POR_DEFECTO, e.bus);
    await nodo.ciclo();
    await nodo.ciclo();
    const msgs = e.bus.publicados
      .filter((p) => p.topico === 'vivero/B/temperatura/lectura')
      .map((p) => JSON.parse(p.payload));
    for (const m of msgs) {
      assert.deepEqual(Object.keys(m).sort(), ['id', 'seq', 'ts', 'unidad', 'valor']);
      assert.equal(typeof m.valor, 'number');
      assert.ok(!Number.isNaN(Date.parse(m.ts)));
    }
    assert.deepEqual(msgs.map((m) => m.seq), [1, 2]);
  });

  it('CA-01.3 el servicio central recibe y acepta las lecturas publicadas', async () => {
    const antes = e.app.ingesta.metricas.persistidas;
    await new NodoSimulado('C', VARIABLES_POR_DEFECTO, e.bus).ciclo();
    assert.equal(e.app.ingesta.metricas.persistidas - antes, 3);
  });

  it('CA-01.4 si el enlace cae, el nodo retiene las lecturas y las entrega al reconectar sin pérdida', async () => {
    const nodo = new NodoSimulado('A', VARIABLES_POR_DEFECTO.slice(0, 1), e.bus);
    const antes = await e.lecturas.contar();
    e.bus.establecerConexion(false);
    await nodo.ciclo();
    await nodo.ciclo();
    assert.equal(nodo.pendientes, 2);
    e.bus.establecerConexion(true);
    await nodo.ciclo(); // al reconectar se vacía el búfer y se publica la nueva
    assert.equal(nodo.pendientes, 0);
    assert.equal((await e.lecturas.contar()) - antes, 3);
  });
});
