/**
 * Genera capturas del panel con datos simulados (para documentación y revisión visual).
 * Uso: npx tsx scripts/capturas-panel.ts <carpeta-salida>   (requiere npm run build:panel)
 */
import { resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { VARIABLES_POR_DEFECTO } from '../src/compartido/contrato.js';
import { NodoSimulado } from '../src/simulador/nodo.js';
import { levantarEntorno } from '../pruebas/apoyo.js';

const salida = resolve(process.argv[2] ?? 'evidencias');
await mkdir(salida, { recursive: true });
const e = await levantarEntorno({ dirPanel: resolve('panel/dist'), umbrales: true, tokenOperador: 'vivero2026' });
const nodos: NodoSimulado[] = [];
for (const z of ['A', 'B', 'C']) {
  await e.bus.publicar(`vivero/nodo-${z}/disponibilidad`, 'online', 1, true);
  const n = await new NodoSimulado(z, VARIABLES_POR_DEFECTO, e.bus).conActuadores(['riego', 'ventilacion']);
  n.generador.fijar('humedad_suelo', 46);
  n.generador.fijar('temperatura', 25);
  for (let i = 0; i < 4; i++) await n.ciclo();
  nodos.push(n);
}
const [A, B, C] = nodos;
// Escenario: suelo seco en A (riego automático), calor en C (ventilación), nodo B con alerta reconocida.
A.generador.fijar('humedad_suelo', 24);
await A.ciclo();
C.generador.fijar('temperatura', 36.4);
await C.ciclo();
await e.calma();
C.generador.fijar('temperatura', 29);
await C.ciclo();
await e.calma();
C.generador.fijar('temperatura', 34.6);
await C.ciclo();
B.generador.fijar('humedad', 93.5);
await B.ciclo();
await e.calma();

const navegador = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const p = await navegador.newPage({ viewport: { width: 1440, height: 960 } });
p.on('dialog', (d) => void d.accept());
await p.goto(e.base);
await p.getByTestId('conexion').filter({ hasText: 'En vivo' }).waitFor();
await p.waitForTimeout(400);
await p.screenshot({ path: `${salida}/panel-1-resumen-modo-consulta.png`, fullPage: true });
await p.getByTestId('iniciar-sesion').click();
await p.getByTestId('sesion-nombre').fill('Daniel Arce');
await p.getByTestId('sesion-clave').fill('vivero2026');
await p.screenshot({ path: `${salida}/panel-2-inicio-sesion.png` });
await p.getByTestId('sesion-entrar').click();
await p.getByTestId('operador-nombre').waitFor();
const reconocer = p.locator('[data-testid^="reconocer-"]').first();
await reconocer.click();
await p.getByTestId('act-modo-B-ventilacion').click();
await p.waitForTimeout(400);
await p.screenshot({ path: `${salida}/panel-3-resumen-operador.png`, fullPage: true });
for (const v of ['alertas', 'actuadores', 'buzon', 'configuracion', 'auditoria']) {
  await p.getByTestId(`nav-${v}`).click();
  await p.waitForTimeout(500);
  if (v === 'buzon') await p.locator('[data-testid^="correo-"]').nth(1).click().catch(() => undefined);
  await p.screenshot({ path: `${salida}/panel-4-${v}.png`, fullPage: true });
}
await p.getByTestId('buzon-pestana-entregas').click().catch(() => undefined);
await navegador.close();
nodos.forEach((n) => n.actuadores.forEach((a) => a.detener()));
await e.cerrar();
console.log(`capturas en ${salida}`);
process.exit(0);
