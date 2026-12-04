import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BusMemoria } from '../../src/compartido/bus.js';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { ActuadorSimulado, type Programador } from '../../src/simulador/actuador.js';
import { crearAleatorio, GeneradorLecturas } from '../../src/simulador/generador.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';

/** Programador manual: permite "avanzar el tiempo" en las pruebas. */
function programadorFalso() {
  const tareas: { ms: number; fn: () => void; cancelada: boolean }[] = [];
  const programar: Programador = (ms, fn) => {
    const t = { ms, fn, cancelada: false };
    tareas.push(t);
    return () => (t.cancelada = true);
  };
  const vencer = () => tareas.filter((t) => !t.cancelada).forEach((t) => ((t.cancelada = true), t.fn()));
  return { programar, tareas, vencer };
}

const estados = (bus: BusMemoria) =>
  bus.publicados.filter((p) => p.topico === 'vivero/A/riego/estado').map((p) => ({ ...JSON.parse(p.payload), retener: p.retener }));

describe('Actuador simulado (nodo de campo)', () => {
  it('obedece ON con duración, publica su estado retenido con el cmd_id y se apaga solo', async () => {
    const bus = new BusMemoria();
    const t = programadorFalso();
    const a = new ActuadorSimulado('A', 'riego', bus, 900, t.programar);
    await a.iniciar();
    await bus.publicar('vivero/A/riego/comando', JSON.stringify({ cmd_id: 'c1', accion: 'ON', duracion_s: 120 }));
    assert.equal(a.estado, 'ON');
    assert.equal(t.tareas.at(-1)?.ms, 120_000);
    t.vencer();
    await new Promise((r) => setImmediate(r));
    assert.equal(a.estado, 'OFF');
    const e = estados(bus);
    assert.deepEqual(e.map((x) => [x.cmd_id, x.estado]), [[null, 'OFF'], ['c1', 'ON'], ['c1', 'OFF']]);
    assert.ok(e.every((x) => x.retener));
  });

  it('aplica un tope local de duración aunque la orden pida más (interlock en el nodo)', async () => {
    const bus = new BusMemoria();
    const t = programadorFalso();
    const a = new ActuadorSimulado('A', 'riego', bus, 300, t.programar);
    await a.iniciar();
    await bus.publicar('vivero/A/riego/comando', JSON.stringify({ cmd_id: 'c2', accion: 'ON', duracion_s: 5000 }));
    assert.equal(t.tareas.at(-1)?.ms, 300_000);
  });

  it('OFF apaga de inmediato y cancela el temporizador; ignora órdenes mal formadas', async () => {
    const bus = new BusMemoria();
    const t = programadorFalso();
    const a = new ActuadorSimulado('A', 'riego', bus, 900, t.programar);
    await a.iniciar();
    await bus.publicar('vivero/A/riego/comando', JSON.stringify({ cmd_id: 'c3', accion: 'ON', duracion_s: 60 }));
    await bus.publicar('vivero/A/riego/comando', JSON.stringify({ cmd_id: 'c4', accion: 'OFF', duracion_s: null }));
    assert.equal(a.estado, 'OFF');
    assert.ok(t.tareas[0].cancelada);
    await bus.publicar('vivero/A/riego/comando', '{mal');
    await bus.publicar('vivero/A/riego/comando', JSON.stringify({ accion: 'ON' }));
    assert.equal(a.recibidos.length, 2);
  });

  it('el riego encendido sube la humedad del suelo en las lecturas siguientes (lazo cerrado)', async () => {
    const bus = new BusMemoria();
    const t = programadorFalso();
    const gen = new GeneradorLecturas(VARIABLES_POR_DEFECTO, crearAleatorio(3));
    const nodo = await new NodoSimulado('A', VARIABLES_POR_DEFECTO, bus, gen).conActuadores(['riego'], t.programar);
    gen.fijar('humedad_suelo', 25);
    await nodo.ciclo();
    await bus.publicar('vivero/A/riego/comando', JSON.stringify({ cmd_id: 'c5', accion: 'ON', duracion_s: 600 }));
    for (let i = 0; i < 10; i++) await nodo.ciclo();
    const suelo = bus.publicados
      .filter((p) => p.topico === 'vivero/A/humedad_suelo/lectura')
      .map((p) => JSON.parse(p.payload).valor as number);
    assert.ok(suelo.at(-1)! > suelo[0], `humedad del suelo final ${suelo.at(-1)}`);
  });
});
