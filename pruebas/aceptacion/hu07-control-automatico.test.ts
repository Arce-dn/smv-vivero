/**
 * HU-07 — Como operador, quiero que el sistema active riego o ventilación según
 * reglas, con límites de seguridad.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import type { Programador } from '../../src/simulador/actuador.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { levantarEntorno } from '../apoyo.js';

type Cmd = { actuador: string; accion: string; duracionS: number; origen: string; estado: string; motivo: string; alertaId: number };

/** Programador manual para simular el paso del tiempo en el nodo (fin de la duración). */
function reloj() {
  const tareas: { fn: () => void; activa: boolean }[] = [];
  const programar: Programador = (_ms, fn) => {
    const t = { fn, activa: true };
    tareas.push(t);
    return () => (t.activa = false);
  };
  const vencer = () => tareas.filter((t) => t.activa).forEach((t) => ((t.activa = false), t.fn()));
  return { programar, vencer };
}

describe('HU-07 Control automático de actuadores con interlocks', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let nodoA: NodoSimulado;
  let nodoC: NodoSimulado;
  const tiempoA = reloj();
  const comandos = async (actuador: string): Promise<Cmd[]> =>
    (await e.get(`/api/comandos?actuador=${actuador}&limite=50`)).cuerpo;
  const actuador = async (id: string) =>
    (await e.get('/api/actuadores')).cuerpo.find((a: { id: string }) => a.id === id);
  const ciclo = async (n: NodoSimulado) => {
    await n.ciclo();
    await e.calma();
  };

  before(async () => {
    e = await levantarEntorno({ umbrales: true });
    nodoA = await new NodoSimulado('A', VARIABLES_POR_DEFECTO, e.bus).conActuadores(['riego', 'ventilacion'], tiempoA.programar);
    nodoC = await new NodoSimulado('C', VARIABLES_POR_DEFECTO, e.bus).conActuadores(['riego', 'ventilacion']);
    nodoA.generador.fijar('temperatura', 24);
    nodoC.generador.fijar('temperatura', 24);
  });
  after(async () => {
    [nodoA, nodoC].forEach((n) => n.actuadores.forEach((a) => a.detener()));
    await e.cerrar();
  });

  it('CA-07.1 suelo seco (alerta "bajo") enciende el riego de la zona con la duración de la regla', async () => {
    nodoA.generador.fijar('humedad_suelo', 22);
    await ciclo(nodoA);
    const [c] = await comandos('A-riego');
    assert.equal(c.accion, 'ON');
    assert.equal(c.duracionS, 120);
    assert.equal(c.origen, 'automatico');
    assert.ok(c.alertaId > 0, 'el comando referencia la alerta que lo originó');
  });

  it('CA-07.2 el nodo confirma la orden y el estado del actuador se actualiza', async () => {
    const [c] = await comandos('A-riego');
    assert.equal(c.estado, 'confirmado');
    assert.equal((await actuador('A-riego')).estado, 'ON');
    assert.equal(nodoA.actuador('riego')?.estado, 'ON');
  });

  it('CA-07.3 el riego completa su dosis aunque el suelo se normalice, y el nodo lo apaga al cumplir la duración', async () => {
    nodoA.generador.fijar('humedad_suelo', 45);
    await ciclo(nodoA);
    assert.equal((await comandos('A-riego'))[0].accion, 'ON'); // no se envía OFF
    assert.equal((await actuador('A-riego')).estado, 'ON');
    tiempoA.vencer(); // transcurren los 120 s
    await e.calma();
    const a = await actuador('A-riego');
    assert.equal(a.estado, 'OFF');
    assert.ok(a.ultimoApagado);
  });

  it('CA-07.4 (ASR-4) se respeta la espera mínima: un nuevo encendido inmediato se rechaza y se registra', async () => {
    nodoA.generador.fijar('humedad_suelo', 20);
    await ciclo(nodoA);
    const [c] = await comandos('A-riego');
    assert.equal(c.estado, 'rechazado');
    assert.match(c.motivo, /espera mínima/);
    assert.equal((await actuador('A-riego')).estado, 'OFF');
  });

  it('CA-07.5 (ASR-4) una regla con duración mayor al máximo del actuador no se puede configurar', async () => {
    const r = await e.put('/api/reglas-accion/A-calor', { duracionS: 99999 });
    assert.equal(r.status, 422);
    assert.match(r.cuerpo.error, /entre 1 y 1800/);
  });

  it('CA-07.6 calor (alerta "alto") enciende la ventilación; al recuperar la temperatura se apaga sola', async () => {
    nodoC.generador.fijar('temperatura', 37);
    await ciclo(nodoC);
    const [on] = await comandos('C-ventilacion');
    assert.equal(on.accion, 'ON');
    assert.equal(on.estado, 'confirmado');
    nodoC.generador.fijar('temperatura', 28);
    await ciclo(nodoC);
    const [off] = await comandos('C-ventilacion');
    assert.equal(off.accion, 'OFF');
    assert.equal(off.origen, 'automatico');
    assert.equal(off.estado, 'confirmado');
    assert.equal(nodoC.actuador('ventilacion')?.estado, 'OFF');
  });

  it('CA-07.7 una regla desactivada no genera órdenes', async () => {
    await e.put('/api/reglas-accion/A-calor', { activa: false });
    const antes = (await comandos('A-ventilacion')).length;
    nodoA.generador.fijar('temperatura', 36);
    await ciclo(nodoA);
    assert.equal((await comandos('A-ventilacion')).length, antes);
    await e.put('/api/reglas-accion/A-calor', { activa: true });
  });

  it('CA-07.8 (ASR-4) parada de emergencia: apaga todo, bloquea encendidos y queda registrada', async () => {
    await e.put('/api/actuadores/B-riego/modo', { modo: 'manual' });
    const nodoB = await new NodoSimulado('B', VARIABLES_POR_DEFECTO, e.bus).conActuadores(['riego']);
    assert.equal((await e.post('/api/actuadores/B-riego/comando', { accion: 'ON', duracion_s: 300 })).status, 202);
    assert.equal(nodoB.actuador('riego')?.estado, 'ON');
    const r = await e.post('/api/parada', { activa: true });
    assert.equal(r.status, 200);
    await e.calma();
    assert.equal(nodoB.actuador('riego')?.estado, 'OFF');
    const [off] = await comandos('B-riego');
    assert.equal(off.origen, 'emergencia');
    assert.equal((await e.get('/api/salud')).cuerpo.paradaEmergencia, true);
    const bloqueada = await e.post('/api/actuadores/B-riego/comando', { accion: 'ON', duracion_s: 60 });
    assert.equal(bloqueada.status, 409);
    assert.match(bloqueada.cuerpo.motivo, /Parada de emergencia/);
    await e.post('/api/parada', { activa: false });
    nodoB.actuadores.forEach((a) => a.detener());
  });
});
