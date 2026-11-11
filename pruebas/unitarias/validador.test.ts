import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ValidadorLecturas } from '../../src/central/ingesta/validador.js';
import { VARIABLES_POR_DEFECTO, ZONAS_POR_DEFECTO } from '../../src/compartido/contrato.js';

const v = new ValidadorLecturas(() => VARIABLES_POR_DEFECTO, () => ZONAS_POR_DEFECTO);
const ahora = new Date('2026-10-30T15:00:00.000Z');
const base = { id: 'A-hum', valor: 41.2, unidad: '%', ts: '2026-10-30T14:59:58.000Z', seq: 7 };
const validar = (cuerpo: object, topico = 'vivero/A/humedad/lectura') => v.validar(topico, JSON.stringify(cuerpo), ahora);

describe('Filtro de validación y normalización', () => {
  it('acepta una lectura que cumple el contrato y conserva ambos timestamps', () => {
    const r = validar(base);
    assert.ok(r.ok);
    assert.deepEqual(r.lectura, {
      zona: 'A',
      variable: 'humedad',
      dispositivo: 'A-hum',
      valor: 41.2,
      unidad: '%',
      seq: 7,
      tsDispositivo: '2026-10-30T14:59:58.000Z',
      tsRecepcion: '2026-10-30T15:00:00.000Z',
    });
  });

  it('normaliza °F a °C', () => {
    const r = validar({ ...base, id: 'A-temp', valor: 77, unidad: '°F' }, 'vivero/A/temperatura/lectura');
    assert.ok(r.ok);
    assert.equal(r.lectura.valor, 25);
    assert.equal(r.lectura.unidad, '°C');
  });

  const invalidos: [string, string, string?][] = [
    ['JSON mal formado', '{valor:'],
    ['sin id', JSON.stringify({ ...base, id: '' })],
    ['valor no numérico', JSON.stringify({ ...base, valor: 'alto' })],
    ['seq negativo', JSON.stringify({ ...base, seq: -1 })],
    ['seq decimal', JSON.stringify({ ...base, seq: 1.5 })],
    ['ts no ISO', JSON.stringify({ ...base, ts: '30/10/2026' })],
    ['unidad no admitida', JSON.stringify({ ...base, unidad: 'g/m3' })],
    ['valor fuera de rango físico', JSON.stringify({ ...base, valor: 140 })],
    ['zona no registrada', JSON.stringify(base), 'vivero/Z/humedad/lectura'],
    ['variable no registrada', JSON.stringify(base), 'vivero/A/co2/lectura'],
    ['tópico fuera de contrato', JSON.stringify(base), 'vivero/A/humedad'],
  ];
  for (const [caso, payload, topico] of invalidos) {
    it(`rechaza: ${caso}`, () => {
      const r = v.validar(topico ?? 'vivero/A/humedad/lectura', payload, ahora);
      assert.equal(r.ok, false);
      if (!r.ok) assert.ok(r.motivo.length > 0);
    });
  }

  it('acepta una variable nueva agregada solo por configuración (ASR-5)', () => {
    const extendido = new ValidadorLecturas(
      () => [...VARIABLES_POR_DEFECTO, { codigo: 'co2', nombre: 'CO₂', unidad: 'ppm', min: 0, max: 5000 }],
      () => ZONAS_POR_DEFECTO,
    );
    const r = extendido.validar('vivero/A/co2/lectura', JSON.stringify({ ...base, id: 'A-co2', unidad: 'ppm', valor: 420 }), ahora);
    assert.ok(r.ok);
  });
});
