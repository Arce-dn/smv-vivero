import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BusEventos } from '../../src/central/eventos.js';
import { CatalogoMemoria, RepositorioUmbralesMemoria } from '../../src/central/persistencia/repositorios.js';
import {
  ErrorValidacionUmbral,
  evaluarEstado,
  ServicioUmbrales,
} from '../../src/central/umbrales/servicioUmbrales.js';
import { VARIABLES_POR_DEFECTO, ZONAS_POR_DEFECTO } from '../../src/compartido/contrato.js';

const crear = () => {
  const eventos = new BusEventos();
  const repo = new RepositorioUmbralesMemoria();
  const s = new ServicioUmbrales(repo, new CatalogoMemoria(ZONAS_POR_DEFECTO, VARIABLES_POR_DEFECTO), eventos);
  return { s, repo, eventos };
};

describe('Evaluación de estado frente al umbral', () => {
  const u = { zona: 'A', variable: 'humedad', minimo: 50, maximo: 80, histeresis: 0, actualizado: '' };
  it('clasifica bajo, normal y alto (límites incluidos como normales)', () => {
    assert.equal(evaluarEstado(49.9, u), 'bajo');
    assert.equal(evaluarEstado(50, u), 'normal');
    assert.equal(evaluarEstado(80, u), 'normal');
    assert.equal(evaluarEstado(80.1, u), 'alto');
  });
  it('sin umbral configurado devuelve sin_umbral', () => {
    assert.equal(evaluarEstado(10, undefined), 'sin_umbral');
  });
});

describe('Servicio de umbrales', () => {
  it('guarda un umbral válido, acepta números como texto y emite evento', async () => {
    const { s, repo, eventos } = crear();
    const emitidos: unknown[] = [];
    eventos.escuchar('umbral.actualizado', (u) => emitidos.push(u));
    const u = await s.configurar({ zona: 'A', variable: 'humedad', minimo: '50', maximo: 80 });
    assert.equal(u.minimo, 50);
    assert.deepEqual(await repo.obtener('A', 'humedad'), u);
    assert.equal(emitidos.length, 1);
  });

  it('actualiza (no duplica) el umbral de la misma zona y variable', async () => {
    const { s } = crear();
    await s.configurar({ zona: 'A', variable: 'humedad', minimo: 50, maximo: 80 });
    await s.configurar({ zona: 'A', variable: 'humedad', minimo: 55, maximo: 85 });
    const lista = await s.listar();
    assert.equal(lista.length, 1);
    assert.equal(lista[0].minimo, 55);
  });

  const invalidos: [string, object, RegExp][] = [
    ['mínimo igual al máximo', { zona: 'A', variable: 'humedad', minimo: 60, maximo: 60 }, /menor que el máximo/],
    ['mínimo mayor al máximo', { zona: 'A', variable: 'humedad', minimo: 90, maximo: 60 }, /menor que el máximo/],
    ['valores no numéricos', { zona: 'A', variable: 'humedad', minimo: 'x', maximo: 60 }, /números/],
    ['valor vacío', { zona: 'A', variable: 'humedad', minimo: '', maximo: 60 }, /números/],
    ['zona inexistente', { zona: 'Z', variable: 'humedad', minimo: 1, maximo: 60 }, /zona/],
    ['variable inexistente', { zona: 'A', variable: 'ph', minimo: 1, maximo: 6 }, /variable/],
    ['fuera del rango físico', { zona: 'A', variable: 'humedad', minimo: -5, maximo: 120 }, /entre 0 y 100/],
  ];
  for (const [caso, solicitud, patron] of invalidos) {
    it(`rechaza ${caso} con un mensaje claro`, async () => {
      const { s, repo } = crear();
      await assert.rejects(s.configurar(solicitud as never), (e: Error) => {
        assert.ok(e instanceof ErrorValidacionUmbral);
        assert.match(e.message, patron);
        return true;
      });
      assert.equal((await repo.listar()).length, 0);
    });
  }
});
