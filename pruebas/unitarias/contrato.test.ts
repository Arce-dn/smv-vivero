import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parsearTopico, topicoLectura } from '../../src/compartido/contrato.js';
import { BusMemoria, coincideTopico } from '../../src/compartido/bus.js';

describe('Contrato de tópicos MQTT', () => {
  it('construye el tópico vivero/{zona}/{variable}/lectura', () => {
    assert.equal(topicoLectura('A', 'humedad'), 'vivero/A/humedad/lectura');
  });

  it('extrae zona y variable de un tópico válido', () => {
    assert.deepEqual(parsearTopico('vivero/B/temperatura/lectura'), { zona: 'B', variable: 'temperatura' });
  });

  it('rechaza tópicos fuera de contrato', () => {
    for (const t of ['vivero/A/lectura', 'otro/A/humedad/lectura', 'vivero/A/humedad/comando', 'vivero//humedad/lectura']) {
      assert.equal(parsearTopico(t), null, t);
    }
  });

  it('aplica comodines + y # como MQTT', () => {
    assert.ok(coincideTopico('vivero/+/+/lectura', 'vivero/A/humedad/lectura'));
    assert.ok(!coincideTopico('vivero/+/+/lectura', 'vivero/A/riego/comando'));
    assert.ok(coincideTopico('vivero/#', 'vivero/A/riego/comando'));
    assert.ok(!coincideTopico('vivero/+', 'vivero/A/humedad'));
  });

  it('el bus en memoria rechaza publicaciones cuando el enlace está caído', async () => {
    const bus = new BusMemoria();
    bus.establecerConexion(false);
    await assert.rejects(bus.publicar('vivero/A/humedad/lectura', '{}'));
  });
});
