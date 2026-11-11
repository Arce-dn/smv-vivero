import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BusMemoria } from '../../src/compartido/bus.js';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { crearAleatorio, GeneradorLecturas } from '../../src/simulador/generador.js';
import { idDispositivo, NodoSimulado } from '../../src/simulador/nodo.js';

describe('Generador de lecturas', () => {
  it('produce valores dentro de rangos realistas durante 1000 ciclos', () => {
    const g = new GeneradorLecturas(VARIABLES_POR_DEFECTO, crearAleatorio(42));
    for (let i = 0; i < 1000; i++) {
      const t = g.siguiente('temperatura');
      const h = g.siguiente('humedad');
      assert.ok(t >= 15 && t <= 40, `temperatura ${t}`);
      assert.ok(h >= 30 && h <= 95, `humedad ${h}`);
    }
  });

  it('es reproducible con la misma semilla', () => {
    const a = new GeneradorLecturas(VARIABLES_POR_DEFECTO, crearAleatorio(7));
    const b = new GeneradorLecturas(VARIABLES_POR_DEFECTO, crearAleatorio(7));
    for (let i = 0; i < 20; i++) assert.equal(a.siguiente('humedad'), b.siguiente('humedad'));
  });
});

describe('Nodo simulado', () => {
  it('asigna un id de dispositivo por zona y variable', () => {
    assert.equal(idDispositivo('A', 'humedad'), 'A-hum');
    assert.equal(idDispositivo('B', 'humedad_suelo'), 'B-suelo');
  });

  it('numera las lecturas con seq creciente por dispositivo', async () => {
    const bus = new BusMemoria();
    const nodo = new NodoSimulado('A', VARIABLES_POR_DEFECTO, bus);
    await nodo.ciclo();
    await nodo.ciclo();
    const seqs = bus.publicados
      .map((p) => JSON.parse(p.payload))
      .filter((m) => m.id === 'A-hum')
      .map((m) => m.seq);
    assert.deepEqual(seqs, [1, 2]);
  });

  it('retiene lecturas en búfer si el enlace cae y las reenvía en orden al reconectar', async () => {
    const bus = new BusMemoria();
    const nodo = new NodoSimulado('A', VARIABLES_POR_DEFECTO.slice(0, 1), bus);
    await nodo.ciclo(); // seq 1 publicada
    bus.establecerConexion(false);
    await nodo.ciclo(); // seq 2 en búfer
    await nodo.ciclo(); // seq 3 en búfer
    assert.equal(nodo.pendientes, 2);
    bus.establecerConexion(true);
    await nodo.vaciarBufer();
    assert.equal(nodo.pendientes, 0);
    assert.deepEqual(bus.publicados.map((p) => JSON.parse(p.payload).seq), [1, 2, 3]);
  });

  it('el búfer local está acotado (descarta la lectura más antigua)', async () => {
    const bus = new BusMemoria();
    bus.establecerConexion(false);
    const nodo = new NodoSimulado('A', VARIABLES_POR_DEFECTO.slice(0, 1), bus, undefined, undefined, 5);
    for (let i = 0; i < 8; i++) await nodo.ciclo();
    assert.equal(nodo.pendientes, 5);
  });
});

describe('Generador — valores forzados', () => {
  it('fijar() fuerza solo el próximo valor de la variable', () => {
    const g = new GeneradorLecturas(VARIABLES_POR_DEFECTO, crearAleatorio(1));
    g.fijar('humedad', 99.9);
    assert.equal(g.siguiente('humedad'), 99.9);
    assert.notEqual(g.siguiente('humedad'), 99.9);
  });
});
