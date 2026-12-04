import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  aplicarMensaje,
  estadoInicial,
  haceCuanto,
  alertasOrdenadas,
  estadoVacio,
  validarDuracion,
  validarUmbral,
  type AlertaPanel,
  type ComandoPanel,
  type LecturaPanel,
} from '../../panel/src/logica.js';

const l = (valor: number, ts: string, seq = 1): LecturaPanel => ({
  zona: 'A',
  variable: 'humedad',
  dispositivo: 'A-hum',
  valor,
  unidad: '%',
  seq,
  tsDispositivo: ts,
  estado: 'sin_umbral',
});

describe('Lógica del panel', () => {
  it('una lectura nueva reemplaza el valor mostrado de su zona y variable', () => {
    const e0 = estadoInicial({ lecturas: [l(50, '2026-10-30T10:00:00Z')], umbrales: [] });
    const e1 = aplicarMensaje(e0, { tipo: 'lectura', datos: l(55, '2026-10-30T10:00:05Z', 2) });
    assert.equal(e1.lecturas['A/humedad'].valor, 55);
  });

  it('una lectura tardía (almacenar y reenviar) no sobrescribe a una más reciente', () => {
    const e0 = estadoInicial({ lecturas: [l(55, '2026-10-30T10:00:05Z', 2)], umbrales: [] });
    const e1 = aplicarMensaje(e0, { tipo: 'lectura', datos: l(50, '2026-10-30T10:00:00Z', 1) });
    assert.equal(e1.lecturas['A/humedad'].valor, 55);
  });

  it('al cambiar un umbral se reevalúa el estado de la lectura mostrada', () => {
    const e0 = estadoInicial({ lecturas: [l(90, '2026-10-30T10:00:00Z')], umbrales: [] });
    const e1 = aplicarMensaje(e0, {
      tipo: 'umbral',
      datos: { zona: 'A', variable: 'humedad', minimo: 50, maximo: 80, histeresis: 0, actualizado: '' },
    });
    assert.equal(e1.lecturas['A/humedad'].estado, 'alto');
    assert.equal(e1.umbrales['A/humedad'].maximo, 80);
  });

  it('valida el formulario de umbrales antes de enviar', () => {
    assert.equal(validarUmbral('50', '80'), null);
    assert.match(validarUmbral('', '80')!, /Ingrese/);
    assert.match(validarUmbral('a', '80')!, /números/);
    assert.match(validarUmbral('80', '50')!, /menor/);
  });

  it('formatea el tiempo transcurrido', () => {
    const ahora = new Date('2026-10-30T10:02:00Z');
    assert.equal(haceCuanto('2026-10-30T10:01:55Z', ahora), 'hace 5 s');
    assert.equal(haceCuanto('2026-10-30T09:59:00Z', ahora), 'hace 3 min');
  });
});

const alerta = (id: number, severidad: AlertaPanel['severidad'], estado: AlertaPanel['estado'], ts: string): AlertaPanel => ({
  id,
  zona: 'A',
  variable: 'temperatura',
  tipo: 'alto',
  severidad,
  mensaje: `alerta ${id}`,
  valor: 31,
  regla: 'umbral:A/temperatura',
  estado,
  tsCreacion: ts,
  tsReconocida: null,
  tsResolucion: null,
});

const comando = (cmdId: string, estado: ComandoPanel['estado']): ComandoPanel => ({
  cmdId,
  actuador: 'A-riego',
  accion: 'ON',
  duracionS: 60,
  origen: 'manual',
  estado,
  motivo: null,
  tsEmision: '2026-11-16T10:00:00Z',
});

describe('Lógica del panel — Release 2', () => {
  it('una alerta nueva se agrega y al resolverse desaparece de las abiertas', () => {
    const e1 = aplicarMensaje(estadoVacio(), { tipo: 'alerta', datos: alerta(1, 'critica', 'activa', '2026-11-16T10:00:00Z') });
    assert.equal(Object.keys(e1.alertas).length, 1);
    const e2 = aplicarMensaje(e1, { tipo: 'alerta', datos: { ...alerta(1, 'critica', 'resuelta', '2026-11-16T10:00:00Z') } });
    assert.equal(Object.keys(e2.alertas).length, 0);
  });

  it('ordena las alertas: críticas primero, luego activas antes que reconocidas', () => {
    let e = estadoVacio();
    e = aplicarMensaje(e, { tipo: 'alerta', datos: alerta(1, 'advertencia', 'activa', '2026-11-16T10:00:03Z') });
    e = aplicarMensaje(e, { tipo: 'alerta', datos: alerta(2, 'critica', 'reconocida', '2026-11-16T10:00:01Z') });
    e = aplicarMensaje(e, { tipo: 'alerta', datos: alerta(3, 'critica', 'activa', '2026-11-16T10:00:00Z') });
    assert.deepEqual(alertasOrdenadas(e).map((a) => a.id), [3, 2, 1]);
  });

  it('un comando actualizado reemplaza al anterior con el mismo cmd_id (sin duplicar)', () => {
    let e = aplicarMensaje(estadoVacio(), { tipo: 'comando', datos: comando('c1', 'enviado') });
    e = aplicarMensaje(e, { tipo: 'comando', datos: comando('c1', 'confirmado') });
    assert.equal(e.comandos.length, 1);
    assert.equal(e.comandos[0].estado, 'confirmado');
  });

  it('refleja el cambio de estado o modo de un actuador y la parada de emergencia', () => {
    const act = {
      id: 'A-riego', zona: 'A', tipo: 'riego' as const, nombre: 'Riego zona A', modo: 'manual' as const,
      estado: 'ON' as const, duracionMaxS: 600, esperaMinS: 60, maxActivacionesHora: 6, ultimoCambio: null,
    };
    let e = aplicarMensaje(estadoVacio(), { tipo: 'actuador', datos: act });
    assert.equal(e.actuadores['A-riego'].estado, 'ON');
    e = aplicarMensaje(e, { tipo: 'parada', datos: { activa: true } });
    assert.equal(e.parada, true);
  });

  it('valida la duración de una orden manual contra el máximo del actuador', () => {
    assert.equal(validarDuracion('60', 600), null);
    assert.match(validarDuracion('0', 600)!, /mayor que 0/);
    assert.match(validarDuracion('1.5', 600)!, /entero/);
    assert.match(validarDuracion('900', 600)!, /máxima/);
  });

  it('valida la histéresis del formulario de umbrales', () => {
    assert.equal(validarUmbral('50', '80', '2'), null);
    assert.match(validarUmbral('50', '80', '20')!, /histéresis/);
    assert.match(validarUmbral('50', '80', '-1')!, /histéresis/);
  });
});
