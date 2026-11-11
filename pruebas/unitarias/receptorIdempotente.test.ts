import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ReceptorIdempotente } from '../../src/central/ingesta/receptorIdempotente.js';
import { RepositorioLecturasMemoria } from '../../src/central/persistencia/repositorios.js';
import type { Lectura } from '../../src/compartido/contrato.js';

const lectura = (seq: number, dispositivo = 'A-hum'): Lectura => ({
  zona: 'A',
  variable: 'humedad',
  dispositivo,
  valor: 50,
  unidad: '%',
  seq,
  tsDispositivo: new Date(Date.UTC(2026, 9, 30, 12, 0, seq)).toISOString(),
  tsRecepcion: new Date().toISOString(),
});

describe('Receptor idempotente', () => {
  it('persiste una lectura nueva', async () => {
    const repo = new RepositorioLecturasMemoria();
    assert.equal(await new ReceptorIdempotente(repo).recibir(lectura(1)), true);
    assert.equal(await repo.contar(), 1);
  });

  it('descarta un duplicado (mismo dispositivo y seq) usando la caché', async () => {
    const repo = new RepositorioLecturasMemoria();
    const r = new ReceptorIdempotente(repo);
    await r.recibir(lectura(1));
    assert.equal(await r.recibir(lectura(1)), false);
    assert.equal(await repo.contar(), 1);
  });

  it('descarta un duplicado aunque la caché se haya vaciado (garantía de la BD)', async () => {
    const repo = new RepositorioLecturasMemoria();
    await new ReceptorIdempotente(repo).recibir(lectura(5));
    const tras_reinicio = new ReceptorIdempotente(repo); // caché vacía, como tras reiniciar el servicio
    assert.equal(await tras_reinicio.recibir(lectura(5)), false);
    assert.equal(await repo.contar(), 1);
  });

  it('el mismo seq de dispositivos distintos no es duplicado', async () => {
    const repo = new RepositorioLecturasMemoria();
    const r = new ReceptorIdempotente(repo);
    assert.equal(await r.recibir(lectura(1, 'A-hum')), true);
    assert.equal(await r.recibir(lectura(1, 'B-hum')), true);
  });

  it('un nodo reiniciado (seq vuelve a 1 con otro ts) no se confunde con un duplicado', async () => {
    const repo = new RepositorioLecturasMemoria();
    const r = new ReceptorIdempotente(repo);
    assert.equal(await r.recibir(lectura(1)), true);
    const tras_reinicio = { ...lectura(1), tsDispositivo: '2026-10-31T08:00:00.000Z' };
    assert.equal(await r.recibir(tras_reinicio), true);
    assert.equal(await repo.contar(), 2);
  });

  it('la caché está acotada y no crece sin límite', async () => {
    const repo = new RepositorioLecturasMemoria();
    const r = new ReceptorIdempotente(repo, 3);
    for (let i = 1; i <= 10; i++) await r.recibir(lectura(i));
    assert.equal(await repo.contar(), 10);
    assert.equal(await r.recibir(lectura(1)), false); // la BD sigue garantizando la unicidad
  });
});
