import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GestorSesiones } from '../../src/central/api/sesiones.js';

function reloj(inicio = Date.parse('2026-12-01T10:00:00Z')) {
  let t = inicio;
  return { ahora: () => new Date(t), avanzar: (ms: number) => (t += ms) };
}

describe('Sesiones del operador (C8)', () => {
  it('inicia sesión con nombre y clave y entrega un token distinto de la clave', () => {
    const g = new GestorSesiones('vivero2026');
    const r = g.iniciar('Daniel', 'vivero2026', '10.0.0.1');
    assert.ok(r.ok);
    assert.notEqual(r.sesion.token, 'vivero2026');
    assert.equal(g.validar(r.sesion.token)?.nombre, 'Daniel');
  });

  it('exige un nombre para la auditoría y rechaza una clave incorrecta indicando intentos restantes', () => {
    const g = new GestorSesiones('vivero2026');
    const sinNombre = g.iniciar(' ', 'vivero2026', 'ip');
    assert.equal(sinNombre.ok, false);
    assert.equal(!sinNombre.ok && sinNombre.codigo, 422);
    const mala = g.iniciar('Daniel', 'otra', 'ip');
    assert.equal(!mala.ok && mala.codigo, 401);
    assert.match(!mala.ok ? mala.error : '', /Le quedan 4 intento/);
  });

  it('bloquea la IP tras 5 intentos fallidos y la libera al cumplirse el bloqueo', () => {
    const t = reloj();
    const g = new GestorSesiones('vivero2026', t.ahora, { maxIntentos: 5, bloqueoMin: 5 });
    for (let i = 0; i < 4; i++) g.iniciar('Xavi', 'mal', '10.0.0.9');
    const quinto = g.iniciar('Xavi', 'mal', '10.0.0.9');
    assert.equal(!quinto.ok && quinto.codigo, 429);
    const correcta = g.iniciar('Xavi', 'vivero2026', '10.0.0.9');
    assert.equal(!correcta.ok && correcta.codigo, 429, 'bloqueada aunque la clave sea correcta');
    assert.ok(g.iniciar('Xavi', 'vivero2026', '10.0.0.10').ok, 'otra IP no está bloqueada');
    t.avanzar(5 * 60_000 + 1);
    assert.ok(g.iniciar('Xavi', 'vivero2026', '10.0.0.9').ok);
  });

  it('la sesión vence y también se puede cerrar', () => {
    const t = reloj();
    const g = new GestorSesiones('vivero2026', t.ahora, { duracionMin: 60 });
    const a = g.iniciar('Ana', 'vivero2026', 'ip');
    const b = g.iniciar('Beto', 'vivero2026', 'ip');
    assert.ok(a.ok && b.ok);
    g.cerrar(b.sesion.token);
    assert.equal(g.validar(b.sesion.token), null);
    t.avanzar(61 * 60_000);
    assert.equal(g.validar(a.sesion.token), null);
  });

  it('acepta la clave como token para scripts y no exige nada si no hay clave configurada', () => {
    assert.equal(new GestorSesiones('k').validar('k')?.nombre, 'api');
    assert.equal(new GestorSesiones('k').validar('x'), null);
    assert.equal(new GestorSesiones(undefined).validar(undefined)?.nombre, 'operador');
  });
});
