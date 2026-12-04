import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Lectura } from '../../src/compartido/contrato.js';
import { VARIABLES_POR_DEFECTO, ZONAS_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { BusEventos } from '../../src/central/eventos.js';
import {
  CatalogoMemoria,
  RepositorioAlertasMemoria,
  RepositorioUmbralesMemoria,
  type Alerta,
  type Umbral,
} from '../../src/central/persistencia/repositorios.js';
import { decidirAlerta, MotorReglas, severidad } from '../../src/central/reglas/motorReglas.js';
import { ServicioUmbrales } from '../../src/central/umbrales/servicioUmbrales.js';

const U: Umbral = { zona: 'A', variable: 'temperatura', minimo: 18, maximo: 30, histeresis: 0.5, actualizado: '' };

describe('Regla de umbral con histéresis (decidirAlerta)', () => {
  it('sin alerta abierta: crea alerta al salir de la banda y no hace nada dentro', () => {
    assert.deepEqual(decidirAlerta(30.1, U, null), { accion: 'crear', tipo: 'alto' });
    assert.deepEqual(decidirAlerta(17.9, U, null), { accion: 'crear', tipo: 'bajo' });
    assert.deepEqual(decidirAlerta(30, U, null), { accion: 'ninguna' }); // el límite es normal
    assert.deepEqual(decidirAlerta(24, U, null), { accion: 'ninguna' });
  });

  it('con alerta abierta: no se resuelve dentro de la banda de histéresis', () => {
    assert.deepEqual(decidirAlerta(29.8, U, 'alto'), { accion: 'ninguna' });
    assert.deepEqual(decidirAlerta(31, U, 'alto'), { accion: 'ninguna' });
    assert.deepEqual(decidirAlerta(18.3, U, 'bajo'), { accion: 'ninguna' });
  });

  it('con alerta abierta: se resuelve al volver a [mín + h, máx − h]', () => {
    assert.deepEqual(decidirAlerta(29.5, U, 'alto'), { accion: 'resolver' });
    assert.deepEqual(decidirAlerta(18.5, U, 'bajo'), { accion: 'resolver' });
  });

  it('un salto de un extremo al otro resuelve la alerta y crea la opuesta', () => {
    assert.deepEqual(decidirAlerta(17, U, 'alto'), { accion: 'cambiar', tipo: 'bajo' });
  });

  it('la severidad es crítica si el exceso supera el 10 % de la banda', () => {
    assert.equal(severidad(30.5, U, 'alto'), 'advertencia');
    assert.equal(severidad(31.5, U, 'alto'), 'critica');
    assert.equal(severidad(16.5, U, 'bajo'), 'critica');
  });
});

function entorno(ahora = new Date('2026-11-16T10:00:30Z')) {
  const eventos = new BusEventos();
  const repoU = new RepositorioUmbralesMemoria();
  const alertas = new RepositorioAlertasMemoria();
  const catalogo = new CatalogoMemoria(ZONAS_POR_DEFECTO, VARIABLES_POR_DEFECTO);
  const reloj = () => ahora;
  const umbrales = new ServicioUmbrales(repoU, catalogo, eventos, reloj);
  const motor = new MotorReglas(umbrales, alertas, eventos, reloj, 120);
  const creadas: Alerta[] = [];
  const actualizadas: Alerta[] = [];
  eventos.escuchar('alerta.creada', (a) => void creadas.push(a));
  eventos.escuchar('alerta.actualizada', (a) => void actualizadas.push(a));
  return { eventos, repoU, alertas, motor, creadas, actualizadas };
}

let seq = 0;
const lectura = (valor: number, ts = '2026-11-16T10:00:00Z'): Lectura => ({
  zona: 'A',
  variable: 'temperatura',
  dispositivo: 'A-temp',
  valor,
  unidad: '°C',
  seq: ++seq,
  tsDispositivo: new Date(Date.parse(ts) + seq).toISOString(),
  tsRecepcion: ts,
});

describe('Motor de reglas', () => {
  it('un valor que oscila alrededor del máximo genera una sola alerta (histéresis)', async () => {
    const e = entorno();
    await e.repoU.guardar(U);
    for (const v of [30.2, 29.9, 30.3, 29.8, 30.1]) await e.motor.evaluar(lectura(v));
    assert.equal(e.creadas.length, 1);
    await e.motor.evaluar(lectura(29.0));
    assert.equal(e.actualizadas.at(-1)?.estado, 'resuelta');
    assert.equal((await e.alertas.abiertas()).length, 0);
  });

  it('la alerta referencia la regla y la lectura que la originó', async () => {
    const e = entorno();
    await e.repoU.guardar(U);
    const l = lectura(33);
    const a = await e.motor.evaluar(l);
    assert.ok(a);
    assert.equal(a.regla, 'umbral:A/temperatura');
    assert.deepEqual(a.lectura, { dispositivo: 'A-temp', seq: l.seq, tsDispositivo: l.tsDispositivo });
    assert.equal(a.severidad, 'critica');
    assert.match(a.mensaje, /por encima del máximo/);
  });

  it('sin umbral configurado no se generan alertas', async () => {
    const e = entorno();
    await e.motor.evaluar(lectura(50));
    assert.equal(e.creadas.length, 0);
  });

  it('ignora lecturas tardías (store & forward) y antiguas fuera de la ventana', async () => {
    const e = entorno();
    await e.repoU.guardar(U);
    await e.motor.evaluar(lectura(25, '2026-11-16T10:00:10Z'));
    await e.motor.evaluar(lectura(35, '2026-11-16T10:00:05Z')); // tardía respecto de la anterior
    await e.motor.evaluar({ ...lectura(35), tsDispositivo: '2026-11-16T09:00:00Z' }); // fuera de ventana
    assert.equal(e.creadas.length, 0);
  });

  it('recupera las alertas abiertas al reiniciar y no las duplica', async () => {
    const e = entorno();
    await e.repoU.guardar(U);
    await e.motor.evaluar(lectura(33));
    const otro = new MotorReglas(
      new ServicioUmbrales(e.repoU, new CatalogoMemoria(ZONAS_POR_DEFECTO, VARIABLES_POR_DEFECTO), e.eventos),
      e.alertas,
      e.eventos,
      () => new Date('2026-11-16T10:00:30Z'),
    );
    await otro.iniciar();
    await otro.evaluar(lectura(34));
    assert.equal((await e.alertas.listar(10)).length, 1);
  });

  it('el operador reconoce una alerta activa; reconocerla de nuevo es un conflicto', async () => {
    const e = entorno();
    await e.repoU.guardar(U);
    const a = await e.motor.evaluar(lectura(33));
    const r = await e.motor.reconocer(a!.id);
    assert.equal(r.estado, 'reconocida');
    assert.ok(r.tsReconocida);
    await assert.rejects(e.motor.reconocer(a!.id), /ya está reconocida/);
    await assert.rejects(e.motor.reconocer(999), /no existe/);
    // Una alerta reconocida sigue abierta hasta que la variable se normaliza.
    assert.equal((await e.alertas.abiertas()).length, 1);
  });
});
