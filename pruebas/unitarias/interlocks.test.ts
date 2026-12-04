import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { verificarInterlocks, type ContextoInterlock } from '../../src/central/control/servicioControl.js';
import type { Actuador } from '../../src/central/persistencia/repositorios.js';

const ahora = new Date('2026-11-16T10:00:00Z');
const base: Actuador = {
  id: 'A-riego',
  zona: 'A',
  tipo: 'riego',
  nombre: 'Riego zona A',
  modo: 'automatico',
  estado: 'OFF',
  duracionMaxS: 600,
  esperaMinS: 60,
  maxActivacionesHora: 6,
  ultimoCambio: null,
  ultimoApagado: null,
};
const ctx = (c: Partial<ContextoInterlock> = {}): ContextoInterlock => ({
  paradaActiva: false,
  ordenEnCurso: false,
  activacionesUltimaHora: 0,
  ahora,
  ...c,
});
const rechazo = (r: ReturnType<typeof verificarInterlocks>) => (r.ok ? '' : r.motivo);

describe('Interlocks de actuación (ASR-4)', () => {
  it('acepta una orden automática válida dentro de los límites', () => {
    assert.deepEqual(verificarInterlocks(base, 'ON', 120, 'automatico', ctx()), { ok: true });
  });

  it('apagar siempre está permitido (estado seguro), incluso con parada o en modo manual', () => {
    const manual = { ...base, modo: 'manual' as const, estado: 'ON' as const };
    assert.equal(verificarInterlocks(manual, 'OFF', null, 'automatico', ctx({ paradaActiva: true })).ok, true);
  });

  it('rechaza una duración que excede el máximo del actuador', () => {
    assert.match(rechazo(verificarInterlocks(base, 'ON', 601, 'automatico', ctx())), /excede el máximo/);
  });

  it('rechaza duraciones ausentes, nulas, negativas o no enteras', () => {
    for (const d of [null, 0, -5, 1.5, Number.NaN]) {
      assert.match(rechazo(verificarInterlocks(base, 'ON', d, 'automatico', ctx())), /duración/);
    }
  });

  it('el modo manual bloquea las órdenes automáticas', () => {
    const manual = { ...base, modo: 'manual' as const };
    assert.match(rechazo(verificarInterlocks(manual, 'ON', 60, 'automatico', ctx())), /modo manual/);
    assert.equal(verificarInterlocks(manual, 'ON', 60, 'manual', ctx()).ok, true);
  });

  it('en modo automático una orden manual de encendido se rechaza', () => {
    assert.match(rechazo(verificarInterlocks(base, 'ON', 60, 'manual', ctx())), /modo automático/);
  });

  it('con la parada de emergencia activa no se permite encender', () => {
    assert.match(rechazo(verificarInterlocks(base, 'ON', 60, 'automatico', ctx({ paradaActiva: true }))), /Parada/);
  });

  it('no enciende un actuador ya encendido o con una orden en curso', () => {
    assert.match(rechazo(verificarInterlocks({ ...base, estado: 'ON' }, 'ON', 60, 'automatico', ctx())), /ya está encendido/);
    assert.match(rechazo(verificarInterlocks(base, 'ON', 60, 'automatico', ctx({ ordenEnCurso: true }))), /en curso/);
  });

  it('respeta la espera mínima desde el último apagado', () => {
    const recien = { ...base, ultimoApagado: new Date(ahora.getTime() - 20_000).toISOString() };
    assert.match(rechazo(verificarInterlocks(recien, 'ON', 60, 'automatico', ctx())), /esperar 40 s/);
    const antes = { ...base, ultimoApagado: new Date(ahora.getTime() - 61_000).toISOString() };
    assert.equal(verificarInterlocks(antes, 'ON', 60, 'automatico', ctx()).ok, true);
  });

  it('limita el número de activaciones por hora', () => {
    assert.match(rechazo(verificarInterlocks(base, 'ON', 60, 'automatico', ctx({ activacionesUltimaHora: 6 }))), /máximo de 6/);
  });
});
