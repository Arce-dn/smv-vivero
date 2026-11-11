import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  aplicarMensaje,
  estadoInicial,
  haceCuanto,
  validarUmbral,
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
    const e0 = estadoInicial([l(50, '2026-10-30T10:00:00Z')], []);
    const e1 = aplicarMensaje(e0, { tipo: 'lectura', datos: l(55, '2026-10-30T10:00:05Z', 2) });
    assert.equal(e1.lecturas['A/humedad'].valor, 55);
  });

  it('una lectura tardía (almacenar y reenviar) no sobrescribe a una más reciente', () => {
    const e0 = estadoInicial([l(55, '2026-10-30T10:00:05Z', 2)], []);
    const e1 = aplicarMensaje(e0, { tipo: 'lectura', datos: l(50, '2026-10-30T10:00:00Z', 1) });
    assert.equal(e1.lecturas['A/humedad'].valor, 55);
  });

  it('al cambiar un umbral se reevalúa el estado de la lectura mostrada', () => {
    const e0 = estadoInicial([l(90, '2026-10-30T10:00:00Z')], []);
    const e1 = aplicarMensaje(e0, {
      tipo: 'umbral',
      datos: { zona: 'A', variable: 'humedad', minimo: 50, maximo: 80, actualizado: '' },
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
