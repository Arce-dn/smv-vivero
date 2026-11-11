/**
 * Prueba de integración con la infraestructura real (se ejecuta en CI con
 * contenedores de servicio): simulador → Mosquitto → ingesta → PostgreSQL → API.
 * Variables requeridas: DATABASE_URL y MQTT_URL. Sin ellas la prueba se omite.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { crearAplicacion, type Aplicacion } from '../../src/central/aplicacion.js';

const DATABASE_URL = process.env.DATABASE_URL;
const MQTT_URL = process.env.MQTT_URL;
const omitir = !DATABASE_URL || !MQTT_URL ? 'requiere DATABASE_URL y MQTT_URL' : false;

const esperar = async (cond: () => Promise<boolean>, ms = 5000) => {
  const inicio = Date.now();
  while (Date.now() - inicio < ms) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`condición no cumplida en ${ms} ms`);
};

describe('Integración: Mosquitto + PostgreSQL', { skip: omitir }, () => {
  let app: Aplicacion;
  let base: string;
  let cerrar: () => Promise<void>;
  let busNodo: import('../../src/adaptadores/busMqtt.js').BusMqtt;

  before(async () => {
    const { BusMqtt } = await import('../../src/adaptadores/busMqtt.js');
    const pg = await import('../../src/adaptadores/repositoriosPg.js');
    const pool = await pg.crearPool(DATABASE_URL!);
    await pool.query("DELETE FROM lectura WHERE dispositivo LIKE 'B-%'");
    await pool.query("DELETE FROM umbral WHERE zona = 'B'");
    const busCentral = await BusMqtt.conectar(MQTT_URL!, { clientId: `ci-central-${Date.now()}` });
    busNodo = await BusMqtt.conectar(MQTT_URL!, { clientId: `ci-nodo-${Date.now()}` });
    app = await crearAplicacion({
      bus: busCentral,
      catalogo: await pg.cargarCatalogoPg(pool),
      lecturas: new pg.RepositorioLecturasPg(pool),
      umbrales: new pg.RepositorioUmbralesPg(pool),
    });
    base = `http://127.0.0.1:${await app.api.escuchar(0, '127.0.0.1')}`;
    cerrar = async () => {
      await app.api.cerrar();
      await busCentral.cerrar();
      await busNodo.cerrar();
      await pool.end();
    };
  });
  after(() => cerrar?.());

  it('HU-01/HU-02: las lecturas publicadas por MQTT quedan persistidas en PostgreSQL', async () => {
    const nodo = new NodoSimulado('B', VARIABLES_POR_DEFECTO, busNodo);
    await nodo.ciclo();
    await nodo.ciclo();
    await esperar(async () => {
      const r = await fetch(`${base}/api/lecturas?zona=B&variable=humedad`);
      return (await r.json()).length === 2;
    });
  });

  it('HU-02: un duplicado reenviado por MQTT no se guarda dos veces (restricción UNIQUE)', async () => {
    const m = JSON.stringify({ id: 'B-hum', valor: 50, unidad: '%', ts: '2026-10-30T12:00:00.000Z', seq: 9999 });
    await busNodo.publicar('vivero/B/humedad/lectura', m);
    await busNodo.publicar('vivero/B/humedad/lectura', m);
    await new Promise((r) => setTimeout(r, 500));
    const r = await fetch(`${base}/api/lecturas?zona=B&variable=humedad&limite=100`);
    const filas = (await r.json()) as { seq: number }[];
    assert.equal(filas.filter((f) => f.seq === 9999).length, 1);
  });

  it('HU-04: el umbral se guarda en PostgreSQL y se valida', async () => {
    const ok = await fetch(`${base}/api/umbrales/B/humedad`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minimo: 40, maximo: 70 }),
    });
    assert.equal(ok.status, 200);
    const mal = await fetch(`${base}/api/umbrales/B/humedad`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minimo: 70, maximo: 40 }),
    });
    assert.equal(mal.status, 422);
    const lista = (await (await fetch(`${base}/api/umbrales`)).json()) as { zona: string; minimo: number }[];
    assert.ok(lista.some((u) => u.zona === 'B' && u.minimo === 40));
  });
});
