/**
 * Verificación de requisitos significativos contra el sistema desplegado
 * (Mosquitto + PostgreSQL + servicio central), según la sección 9 del
 * Documento de arquitectura:
 *   ASR-2  carga de 20 sensores con duplicados inyectados → % persistido y duplicados.
 *   ASR-1  latencia sensor → alerta en el panel (WebSocket) y en el webhook.
 *
 * Uso:
 *   MQTT_URL=... MQTT_CLAVE_NODOS=... DATABASE_URL=... API=http://localhost:3000 \
 *   DURACION_S=600 INTERVALO_MS=5000 npx tsx scripts/verificar-asr.ts
 */
import { BusMqtt } from '../src/adaptadores/busMqtt.js';
import { topicoLectura } from '../src/compartido/contrato.js';

const MQTT_URL = process.env.MQTT_URL ?? 'mqtt://localhost:1883';
const CLAVE = process.env.MQTT_CLAVE_NODOS;
const API = process.env.API ?? 'http://localhost:3000';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://smv:smv@localhost:5432/smv';
const DURACION_S = Number(process.env.DURACION_S ?? 600);
const INTERVALO_MS = Number(process.env.INTERVALO_MS ?? 5000);
const PROP_DUPLICADOS = Number(process.env.DUPLICADOS ?? 0.1);
const MUESTRAS_LATENCIA = Number(process.env.MUESTRAS_LATENCIA ?? 10);

const ZONAS = ['A', 'B', 'C'];
const VARIABLES: [string, string, number][] = [
  ['temperatura', '°C', 25],
  ['humedad', '%', 65],
  ['humedad_suelo', '%', 45],
];

async function conectar(zona: string) {
  return BusMqtt.conectar(MQTT_URL, {
    clientId: `verificador-${zona}-${Date.now()}`,
    username: CLAVE ? `nodo-${zona}` : undefined,
    password: CLAVE,
  });
}

async function asr2(): Promise<string[]> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const buses = new Map<string, BusMqtt>();
  for (const z of ZONAS) buses.set(z, await conectar(z));
  // 20 sensores: 3 zonas × 3 variables × 2 dispositivos + 2 adicionales.
  const sensores: { zona: string; variable: string; unidad: string; base: number; id: string; seq: number }[] = [];
  for (const z of ZONAS) for (const [v, u, b] of VARIABLES) for (const k of [1, 2]) sensores.push({ zona: z, variable: v, unidad: u, base: b, id: `${z}-carga-${v}-${k}`, seq: 0 });
  sensores.push({ zona: 'A', variable: 'humedad', unidad: '%', base: 60, id: 'A-carga-humedad-3', seq: 0 });
  sensores.push({ zona: 'B', variable: 'humedad', unidad: '%', base: 60, id: 'B-carga-humedad-3', seq: 0 });
  const prefijo = `carga-${Date.now()}`;
  for (const s of sensores) s.id = `${s.id}-${prefijo.slice(-5)}`;

  let enviados = 0;
  let duplicados = 0;
  const ciclos = Math.round((DURACION_S * 1000) / INTERVALO_MS);
  const inicio = Date.now();
  for (let c = 0; c < ciclos; c++) {
    const t0 = Date.now();
    await Promise.all(
      sensores.map(async (s) => {
        s.seq++;
        const m = JSON.stringify({
          id: s.id,
          valor: Math.round((s.base + (Math.random() - 0.5) * 2) * 10) / 10,
          unidad: s.unidad,
          ts: new Date().toISOString(),
          seq: s.seq,
        });
        const bus = buses.get(s.zona)!;
        await bus.publicar(topicoLectura(s.zona, s.variable), m, 1);
        enviados++;
        if (Math.random() < PROP_DUPLICADOS) {
          await bus.publicar(topicoLectura(s.zona, s.variable), m, 1); // reentrega simulada (QoS 1)
          duplicados++;
        }
      }),
    );
    const espera = INTERVALO_MS - (Date.now() - t0);
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
  }
  await new Promise((r) => setTimeout(r, 3000));
  const ids = sensores.map((s) => s.id);
  const r = await pool.query('SELECT count(*)::int AS n, count(DISTINCT (dispositivo, seq))::int AS u FROM lectura WHERE dispositivo = ANY($1)', [ids]);
  const { n, u } = r.rows[0];
  await pool.end();
  for (const b of buses.values()) await b.cerrar();
  const pct = (100 * n) / enviados;
  return [
    'ASR-2 — Confiabilidad de ingesta',
    `  Sensores simulados: ${sensores.length}; intervalo: ${INTERVALO_MS} ms; ciclos: ${ciclos}; duración real: ${Math.round((Date.now() - inicio) / 1000)} s`,
    `  Lecturas únicas enviadas: ${enviados}; duplicados inyectados (QoS 1): ${duplicados}`,
    `  Lecturas persistidas: ${n} (${pct.toFixed(2)} %); filas duplicadas en BD: ${n - u}`,
    `  Criterio (≥ 99 % persistidas, sin duplicados): ${pct >= 99 && n === u ? 'CUMPLE' : 'NO CUMPLE'}`,
  ];
}

async function asr1(): Promise<string[]> {
  const bus = await conectar('C');
  const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/ws`);
  const llegadas = new Map<number, number>();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.tipo === 'alerta' && m.evento === 'creada' && m.datos.regla === 'umbral:C/humedad' && m.datos.valor >= 95) {
      llegadas.set(Math.round(m.datos.valor * 10), Date.now());
    }
  });
  await new Promise<void>((ok) => ws.addEventListener('open', () => ok()));
  const latencias: number[] = [];
  let seq = Math.floor(Date.now() / 1000);
  for (let i = 0; i < MUESTRAS_LATENCIA; i++) {
    const valor = 95 + i / 10; // valor único por muestra para correlacionar
    const t0 = Date.now();
    await bus.publicar(topicoLectura('C', 'humedad'), JSON.stringify({ id: 'C-latencia', valor, unidad: '%', ts: new Date().toISOString(), seq: ++seq }), 1);
    while (!llegadas.has(Math.round(valor * 10)) && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 5));
    latencias.push((llegadas.get(Math.round(valor * 10)) ?? Number.POSITIVE_INFINITY) - t0);
    // Normaliza para rearmar la regla (histéresis) antes de la siguiente muestra.
    await bus.publicar(topicoLectura('C', 'humedad'), JSON.stringify({ id: 'C-latencia', valor: 60, unidad: '%', ts: new Date().toISOString(), seq: ++seq }), 1);
    await new Promise((r) => setTimeout(r, 400));
  }
  ws.close();
  await bus.cerrar();
  const ordenadas = [...latencias].sort((a, b) => a - b);
  const p = (q: number) => ordenadas[Math.min(ordenadas.length - 1, Math.floor(q * ordenadas.length))];
  return [
    'ASR-1 — Oportunidad de las alertas (sensor publica → alerta en el panel por WebSocket)',
    `  Muestras: ${latencias.length}; mínima ${ordenadas[0]} ms; mediana ${p(0.5)} ms; máxima ${ordenadas.at(-1)} ms`,
    `  Criterio (≤ 5000 ms en red local): ${ordenadas.at(-1)! <= 5000 ? 'CUMPLE' : 'NO CUMPLE'}`,
  ];
}

const lineas = [`Verificación de ASR — ${new Date().toISOString()}`, `API: ${API} · Broker: ${MQTT_URL}`, ''];
lineas.push(...(await asr1()), '');
lineas.push(...(await asr2()));
console.log(lineas.join('\n'));
process.exit(0);
