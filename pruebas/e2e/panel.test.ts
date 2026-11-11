/**
 * Prueba de aceptación de extremo a extremo en navegador (HU-03 y HU-04):
 * simulador → bus → ingesta → persistencia → WebSocket → panel React.
 * Requiere el panel compilado (npm run build:panel) y Chromium de Playwright.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { levantarEntorno } from '../apoyo.js';

describe('E2E — panel en tiempo real con umbrales', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let navegador: Browser;
  let pagina: Page;
  let nodoA: NodoSimulado;

  before(async () => {
    e = await levantarEntorno({ dirPanel: resolve('panel/dist') });
    nodoA = new NodoSimulado('A', VARIABLES_POR_DEFECTO, e.bus);
    await nodoA.ciclo();
    navegador = await chromium.launch();
    pagina = await navegador.newPage({ viewport: { width: 1280, height: 800 } });
    await pagina.goto(e.base);
    await pagina.getByTestId('conexion').filter({ hasText: 'En vivo' }).waitFor({ timeout: 5000 });
  });

  after(async () => {
    await navegador?.close();
    await e?.cerrar();
  });

  it('muestra una tarjeta por zona con los valores recibidos', async () => {
    for (const z of ['A', 'B', 'C']) await pagina.getByTestId(`zona-${z}`).waitFor();
    const valor = await pagina.getByTestId('valor-A-humedad').textContent();
    assert.match(valor ?? '', /\d+\.\d%/);
  });

  it('actualiza el valor sin recargar cuando llega una lectura nueva (≤ 2 s)', async () => {
    nodoA.generador.fijar('humedad', 77.7);
    const inicio = Date.now();
    await nodoA.ciclo();
    await pagina.getByTestId('valor-A-humedad').filter({ hasText: '77.7' }).waitFor({ timeout: 2000 });
    assert.ok(Date.now() - inicio <= 2000);
  });

  it('al guardar un umbral desde el formulario el estado cambia a "Alto"', async () => {
    await pagina.getByTestId('umbral-zona').selectOption('A');
    await pagina.getByTestId('umbral-variable').selectOption('humedad');
    await pagina.getByTestId('umbral-min').fill('50');
    await pagina.getByTestId('umbral-max').fill('70');
    await pagina.getByTestId('umbral-guardar').click();
    await pagina.getByTestId('umbral-mensaje').filter({ hasText: 'Umbral guardado' }).waitFor();
    await pagina.getByTestId('estado-A-humedad').filter({ hasText: 'Alto' }).waitFor({ timeout: 2000 });
    await pagina.screenshot({ path: 'pruebas/e2e/evidencia-panel.png', fullPage: true });
  });

  it('rechaza en el formulario un mínimo mayor que el máximo', async () => {
    await pagina.getByTestId('umbral-min').fill('90');
    await pagina.getByTestId('umbral-max').fill('40');
    await pagina.getByTestId('umbral-guardar').click();
    const texto = await pagina.getByTestId('umbral-mensaje').textContent();
    assert.match(texto ?? '', /menor que el máximo/);
  });
});
