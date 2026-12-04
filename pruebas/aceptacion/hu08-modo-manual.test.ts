/**
 * HU-08 — Como operador, quiero alternar entre control automático y manual de
 * cada actuador.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { clienteWs, levantarEntorno } from '../apoyo.js';

describe('HU-08 Modo manual y automático por actuador', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let nodoB: NodoSimulado;
  const ultimo = async (id: string) => (await e.get(`/api/comandos?actuador=${id}&limite=1`)).cuerpo[0];

  before(async () => {
    e = await levantarEntorno({ umbrales: true });
    nodoB = await new NodoSimulado('B', VARIABLES_POR_DEFECTO, e.bus).conActuadores(['riego', 'ventilacion']);
  });
  after(async () => {
    nodoB.actuadores.forEach((a) => a.detener());
    await e.cerrar();
  });

  it('CA-08.1 el operador cambia el modo de un actuador y el panel lo ve en vivo', async () => {
    const ws = await clienteWs(e.puerto);
    const r = await e.put('/api/actuadores/B-riego/modo', { modo: 'manual' });
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.modo, 'manual');
    await ws.esperar((m) => m.tipo === 'actuador' && m.datos.id === 'B-riego' && m.datos.modo === 'manual');
    assert.equal((await e.put('/api/actuadores/B-riego/modo', { modo: 'turbo' })).status, 422);
    assert.equal((await e.put('/api/actuadores/X-riego/modo', { modo: 'manual' })).status, 404);
    ws.cerrar();
  });

  it('CA-08.2 (ASR-4) en modo manual las órdenes automáticas se rechazan y quedan registradas', async () => {
    nodoB.generador.fijar('humedad_suelo', 15);
    await nodoB.ciclo();
    await e.calma();
    const c = await ultimo('B-riego');
    assert.equal(c.origen, 'automatico');
    assert.equal(c.estado, 'rechazado');
    assert.match(c.motivo, /modo manual/);
    assert.equal(nodoB.actuador('riego')?.estado, 'OFF');
  });

  it('CA-08.3 en modo manual el operador enciende y apaga el actuador con una duración', async () => {
    const on = await e.post('/api/actuadores/B-riego/comando', { accion: 'ON', duracion_s: 90 });
    assert.equal(on.status, 202);
    assert.equal(on.cuerpo.origen, 'manual');
    assert.equal(on.cuerpo.estado, 'confirmado');
    assert.equal(nodoB.actuador('riego')?.estado, 'ON');
    const off = await e.post('/api/actuadores/B-riego/comando', { accion: 'OFF' });
    assert.equal(off.cuerpo.estado, 'confirmado');
    assert.equal(nodoB.actuador('riego')?.estado, 'OFF');
  });

  it('CA-08.4 (ASR-4) una orden manual que excede la duración máxima se rechaza y se registra', async () => {
    await e.post('/api/parada', { activa: false });
    const r = await e.post('/api/actuadores/B-ventilacion/comando', { accion: 'ON', duracion_s: 60 });
    assert.equal(r.status, 409);
    assert.match(r.cuerpo.motivo, /modo automático/); // B-ventilación sigue en automático
    await e.put('/api/actuadores/B-ventilacion/modo', { modo: 'manual' });
    const larga = await e.post('/api/actuadores/B-ventilacion/comando', { accion: 'ON', duracion_s: 5000 });
    assert.equal(larga.status, 409);
    assert.match(larga.cuerpo.motivo, /excede el máximo permitido \(1800 s\)/);
    const registrada = await ultimo('B-ventilacion');
    assert.equal(registrada.estado, 'rechazado');
    assert.equal((await e.post('/api/actuadores/B-ventilacion/comando', { accion: 'PRENDER' })).status, 422);
  });

  it('CA-08.5 al volver a automático el control por reglas se reanuda', async () => {
    await e.put('/api/actuadores/B-riego/modo', { modo: 'automatico' });
    // Se simula que pasó la espera mínima desde el último apagado.
    const a = (await e.repos.actuadores.obtener('B-riego'))!;
    await e.repos.actuadores.guardar({ ...a, ultimoApagado: new Date(Date.now() - 120_000).toISOString() });
    nodoB.generador.fijar('humedad_suelo', 14);
    await nodoB.ciclo();
    await e.calma();
    const c = await ultimo('B-riego');
    assert.equal(c.origen, 'automatico');
    assert.equal(c.estado, 'confirmado');
  });

  it('CA-08.6 (C8) con clave de operador configurada, las operaciones sin clave se rechazan', async () => {
    const s = await import('../apoyo.js').then((m) => m.levantarEntorno({ tokenOperador: 'clave-segura' }));
    try {
      assert.equal((await s.get('/api/actuadores')).status, 200); // la consulta es libre
      assert.equal((await s.put('/api/actuadores/A-riego/modo', { modo: 'manual' })).status, 401);
      assert.equal((await s.put('/api/actuadores/A-riego/modo', { modo: 'manual' }, 'otra')).status, 401);
      assert.equal((await s.put('/api/actuadores/A-riego/modo', { modo: 'manual' }, 'clave-segura')).status, 200);
      assert.equal((await s.get('/api/sesion')).cuerpo.requiereClave, true);
    } finally {
      await s.cerrar();
    }
  });

  it('CA-08.7 (C8) el operador inicia sesión con su nombre; sus acciones quedan en la auditoría con su nombre', async () => {
    const s = await import('../apoyo.js').then((m) => m.levantarEntorno({ tokenOperador: 'clave-segura' }));
    try {
      assert.equal((await s.get('/api/auditoria')).status, 401); // la bitácora también es solo para el operador
      const mala = await s.post('/api/sesion', { nombre: 'Daniel', clave: 'x' });
      assert.equal(mala.status, 401);
      const ok = await s.post('/api/sesion', { nombre: 'Daniel', clave: 'clave-segura' });
      assert.equal(ok.status, 200);
      const token = ok.cuerpo.token as string;
      assert.equal((await s.pedir('GET', '/api/sesion', undefined, token)).cuerpo.sesion.nombre, 'Daniel');
      await s.put('/api/actuadores/A-riego/modo', { modo: 'manual' }, token);
      const orden = await s.post('/api/actuadores/A-riego/comando', { accion: 'ON', duracion_s: 30 }, token);
      assert.equal(orden.cuerpo.operador, 'Daniel');
      const aud = (await s.pedir('GET', '/api/auditoria', undefined, token)).cuerpo as { operador: string; accion: string; resultado: number }[];
      assert.ok(aud.some((x) => x.operador === 'Daniel' && x.accion === 'PUT /api/actuadores/A-riego/modo' && x.resultado === 200));
      assert.ok(aud.some((x) => x.accion === 'POST /api/sesion' && x.resultado === 401));
      assert.equal((await s.pedir('DELETE', '/api/sesion', undefined, token)).status, 200);
      assert.equal((await s.put('/api/actuadores/A-riego/modo', { modo: 'automatico' }, token)).status, 401);
    } finally {
      await s.cerrar();
    }
  });

  it('CA-08.8 (C8) tras 5 claves incorrectas el acceso se bloquea temporalmente', async () => {
    const s = await import('../apoyo.js').then((m) => m.levantarEntorno({ tokenOperador: 'clave-segura' }));
    try {
      for (let i = 0; i < 4; i++) assert.equal((await s.post('/api/sesion', { nombre: 'Intruso', clave: `x${i}` })).status, 401);
      assert.equal((await s.post('/api/sesion', { nombre: 'Intruso', clave: 'x5' })).status, 429);
      assert.equal((await s.post('/api/sesion', { nombre: 'Intruso', clave: 'clave-segura' })).status, 429);
    } finally {
      await s.cerrar();
    }
  });
});
