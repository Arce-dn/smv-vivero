/**
 * Prueba de aceptación de extremo a extremo en navegador (HU-03 a HU-08):
 * simulador → bus → ingesta → persistencia → reglas → alertas/actuadores → WebSocket → panel React.
 * Requiere el panel compilado (npm run build:panel) y Chromium de Playwright
 * (o la ruta de un Chromium en la variable CHROMIUM_PATH).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { VARIABLES_POR_DEFECTO } from '../../src/compartido/contrato.js';
import { NodoSimulado } from '../../src/simulador/nodo.js';
import { levantarEntorno } from '../apoyo.js';

const EVIDENCIAS = resolve('pruebas/e2e/evidencias');

describe('E2E — panel en tiempo real: umbrales, alertas y actuadores', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let navegador: Browser;
  let pagina: Page;
  const nodos: NodoSimulado[] = [];
  let nodoA: NodoSimulado;

  before(async () => {
    await mkdir(EVIDENCIAS, { recursive: true });
    e = await levantarEntorno({ dirPanel: resolve('panel/dist'), umbrales: true });
    for (const z of ['A', 'B', 'C']) {
      await e.bus.publicar(`vivero/nodo-${z}/disponibilidad`, 'online', 1, true);
      const n = await new NodoSimulado(z, VARIABLES_POR_DEFECTO, e.bus).conActuadores(['riego', 'ventilacion']);
      n.generador.fijar('humedad_suelo', 48);
      n.generador.fijar('temperatura', 25);
      await n.ciclo();
      nodos.push(n);
    }
    nodoA = nodos[0];
    await e.calma();
    navegador = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    pagina = await navegador.newPage({ viewport: { width: 1440, height: 1000 } });
    pagina.on('dialog', (d) => void d.accept());
    await pagina.goto(e.base);
    await pagina.getByTestId('conexion').filter({ hasText: 'En vivo' }).waitFor({ timeout: 5000 });
  });

  after(async () => {
    nodos.forEach((n) => n.actuadores.forEach((a) => a.detener()));
    await navegador?.close();
    await e?.cerrar();
  });

  it('muestra una tarjeta por zona con valores, estado del nodo y actuadores', async () => {
    for (const z of ['A', 'B', 'C']) await pagina.getByTestId(`zona-${z}`).waitFor();
    const valor = await pagina.getByTestId('valor-A-humedad').textContent();
    assert.match(valor ?? '', /\d+\.\d%/);
    await pagina.getByTestId('nodo-A').filter({ hasText: 'en línea' }).waitFor();
    await pagina.getByTestId('act-estado-A-riego').filter({ hasText: 'Apagado' }).waitFor();
  });

  it('actualiza el valor sin recargar cuando llega una lectura nueva (≤ 2 s)', async () => {
    nodoA.generador.fijar('humedad', 77.7);
    const inicio = Date.now();
    await nodoA.ciclo();
    await pagina.getByTestId('valor-A-humedad').filter({ hasText: '77.7' }).waitFor({ timeout: 2000 });
    assert.ok(Date.now() - inicio <= 2000);
  });

  it('HU-04: al guardar un umbral desde el formulario el estado cambia a "Alto"', async () => {
    await pagina.getByTestId('nav-configuracion').click();
    await pagina.getByTestId('umbral-zona').selectOption('A');
    await pagina.getByTestId('umbral-variable').selectOption('humedad');
    await pagina.getByTestId('umbral-min').fill('50');
    await pagina.getByTestId('umbral-max').fill('70');
    await pagina.getByTestId('umbral-hist').fill('2');
    await pagina.getByTestId('umbral-guardar').click();
    await pagina.getByTestId('umbral-mensaje').filter({ hasText: 'Umbral guardado' }).waitFor();
    await pagina.getByTestId('nav-resumen').click();
    await pagina.getByTestId('estado-A-humedad').filter({ hasText: 'Alto' }).waitFor({ timeout: 2000 });
  });

  it('HU-04: rechaza en el formulario un mínimo mayor que el máximo', async () => {
    await pagina.getByTestId('nav-configuracion').click();
    await pagina.getByTestId('umbral-min').fill('90');
    await pagina.getByTestId('umbral-max').fill('40');
    await pagina.getByTestId('umbral-guardar').click();
    const texto = await pagina.getByTestId('umbral-mensaje').textContent();
    assert.match(texto ?? '', /menor que el máximo/);
    await pagina.getByTestId('nav-resumen').click();
  });

  it('HU-05/HU-07: el suelo seco genera una alerta visible y el riego se enciende solo (≤ 5 s)', async () => {
    nodoA.generador.fijar('humedad_suelo', 21);
    const inicio = Date.now();
    await nodoA.ciclo();
    const alerta = pagina.getByTestId('alertas').locator('li', { hasText: 'Humedad del suelo' });
    await alerta.waitFor({ timeout: 5000 });
    await pagina.getByTestId('act-estado-A-riego').filter({ hasText: 'Encendido' }).waitFor({ timeout: 5000 });
    assert.ok(Date.now() - inicio <= 5000);
    await pagina.screenshot({ path: `${EVIDENCIAS}/01-alerta-y-riego-automatico.png`, fullPage: true });
  });

  it('HU-05: el operador reconoce la alerta desde el panel', async () => {
    const alerta = pagina.getByTestId('alertas').locator('li', { hasText: 'Humedad del suelo' });
    await alerta.getByRole('button', { name: 'Reconocer' }).click();
    await alerta.getByText('Reconocida').waitFor({ timeout: 2000 });
  });

  it('HU-08: pasa un actuador a manual, lo enciende con duración y lo apaga', async () => {
    await pagina.getByTestId('act-modo-B-ventilacion').click();
    await pagina.getByTestId('act-modo-B-ventilacion').filter({ hasText: 'Manual' }).waitFor();
    await pagina.getByTestId('act-duracion-B-ventilacion').fill('5000');
    await pagina.getByTestId('act-on-B-ventilacion').click();
    assert.match((await pagina.getByTestId('act-msg-B-ventilacion').textContent()) ?? '', /máxima/);
    await pagina.getByTestId('act-duracion-B-ventilacion').fill('120');
    await pagina.getByTestId('act-on-B-ventilacion').click();
    await pagina.getByTestId('act-estado-B-ventilacion').filter({ hasText: 'Encendido' }).waitFor({ timeout: 3000 });
    await pagina.screenshot({ path: `${EVIDENCIAS}/02-modo-manual.png`, fullPage: true });
    await pagina.getByTestId('act-off-B-ventilacion').click();
    await pagina.getByTestId('act-estado-B-ventilacion').filter({ hasText: 'Apagado' }).waitFor({ timeout: 3000 });
  });

  it('HU-07: la parada de emergencia apaga todo y se muestra en el panel', async () => {
    await pagina.getByTestId('parada').click();
    await pagina.getByTestId('banda-parada').waitFor({ timeout: 3000 });
    await pagina.getByTestId('act-estado-A-riego').filter({ hasText: 'Apagado' }).waitFor({ timeout: 3000 });
    await pagina.screenshot({ path: `${EVIDENCIAS}/03-parada-emergencia.png`, fullPage: true });
    await pagina.getByTestId('parada').click();
    await pagina.getByTestId('banda-parada').waitFor({ state: 'detached', timeout: 3000 });
  });

  it('HU-06: el buzón muestra los correos de alerta y permite leerlos', async () => {
    await pagina.getByTestId('nav-buzon').click();
    await pagina.locator('[data-testid^="correo-"]').first().waitFor({ timeout: 3000 });
    const lector = pagina.getByTestId('buzon-lector');
    await lector.getByText('encargado@vivero.local').waitFor();
    await pagina.getByTestId('buzon-buscar').fill('Humedad del suelo');
    assert.ok((await pagina.locator('[data-testid^="correo-"]').count()) >= 1);
    await pagina.screenshot({ path: `${EVIDENCIAS}/04-buzon.png`, fullPage: true });
    await pagina.getByTestId('buzon-pestana-entregas').click();
    await pagina.getByTestId('entregas').getByText('Entregada').first().waitFor();
    await pagina.getByTestId('nav-resumen').click();
  });
});

describe('E2E — sesión de operador (C8)', () => {
  let e: Awaited<ReturnType<typeof levantarEntorno>>;
  let navegador: Browser;
  let pagina: Page;

  before(async () => {
    e = await levantarEntorno({ dirPanel: resolve('panel/dist'), umbrales: true, tokenOperador: 'clave-e2e' });
    await (await new NodoSimulado('A', VARIABLES_POR_DEFECTO, e.bus).conActuadores([])).ciclo();
    navegador = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
    pagina = await navegador.newPage({ viewport: { width: 1440, height: 1000 } });
    await pagina.goto(e.base);
    await pagina.getByTestId('conexion').filter({ hasText: 'En vivo' }).waitFor({ timeout: 5000 });
  });

  after(async () => {
    await navegador?.close();
    await e?.cerrar();
  });

  it('sin sesión el panel está en modo consulta y un control pide iniciar sesión', async () => {
    await pagina.getByTestId('iniciar-sesion').waitFor();
    await pagina.getByTestId('act-modo-A-riego').click(); // control bloqueado
    await pagina.getByTestId('sesion-form').waitFor();
  });

  it('una clave incorrecta se rechaza con los intentos restantes', async () => {
    await pagina.getByTestId('sesion-nombre').fill('Daniel');
    await pagina.getByTestId('sesion-clave').fill('equivocada');
    await pagina.getByTestId('sesion-entrar').click();
    await pagina.getByTestId('sesion-error').filter({ hasText: 'Le quedan 4' }).waitFor();
  });

  it('con la clave correcta muestra al operador y habilita los controles; sus acciones quedan en la auditoría', async () => {
    await pagina.getByTestId('sesion-clave').fill('clave-e2e');
    await pagina.getByTestId('sesion-entrar').click();
    await pagina.getByTestId('operador-nombre').filter({ hasText: 'Daniel' }).waitFor();
    await pagina.getByTestId('act-modo-A-riego').click();
    await pagina.getByTestId('act-modo-A-riego').filter({ hasText: 'Manual' }).waitFor();
    await pagina.getByTestId('nav-auditoria').click();
    await pagina.getByTestId('auditoria').getByText('A-riego → manual').waitFor();
    await pagina.screenshot({ path: `${EVIDENCIAS}/05-auditoria.png`, fullPage: true });
  });

  it('al cerrar sesión los controles vuelven a quedar bloqueados', async () => {
    await pagina.getByTestId('cerrar-sesion').click();
    await pagina.getByTestId('iniciar-sesion').waitFor();
  });
});
