# SMV — Sistema de Monitoreo y Control de Vivero · Release 1

Proyecto 2 · Ingeniería de Software (IGF115) · EISI · FIA · Universidad de El Salvador — Ciclo II/2026
Modelo de desarrollo: Programación Extrema (XP). Hito 1 – Etapa I (Release 1): historias **HU-01 a HU-04**.

Flujo implementado: **simulador (o ESP32) → MQTT (Mosquitto) → ingesta con receptor idempotente → PostgreSQL → API REST + WebSocket → panel React en tiempo real**, con umbrales configurables por zona y variable.

## Estructura

```
src/
  compartido/       contrato MQTT (tópicos y mensajes) y puerto de mensajería (BusMensajes)
  simulador/        nodos de campo simulados: generador, seq por dispositivo, almacenar y reenviar
  central/
    ingesta/        validador → receptor idempotente → evento (tuberías y filtros)
    persistencia/   interfaces de repositorio (+ implementación en memoria)
    umbrales/       configuración y evaluación de umbrales (HU-04)
    api/            REST + WebSocket y servidor del panel
    main.ts         arranque (MODO=produccion | demo)
  adaptadores/      MQTT (mqtt.js) y PostgreSQL (pg)
panel/              panel web React (compilado con esbuild)
infra/              init.sql (esquema) y mosquitto.conf
pruebas/
  unitarias/        TDD por componente
  aceptacion/       una prueba por historia y criterio de aceptación (CA-xx.y)
  integracion/      flujo real con Mosquitto + PostgreSQL (CI)
  e2e/              panel en navegador con Playwright
.github/workflows/ci.yml   pipeline de integración continua
```

## Ejecución

**Con Docker (entorno completo, un solo comando — ASR-8):**

```bash
docker compose up --build
# Panel: http://localhost:3000
```

Levanta Mosquitto (1883), PostgreSQL (5432, esquema y datos iniciales), el servicio central (3000) y el simulador de las zonas A, B y C.

**Sin Docker (modo demostración, todo en memoria):**

```bash
npm install
npm run demo        # http://localhost:3000
```

**Con un ESP32 real:** publicar en `vivero/{zona}/{variable}/lectura` con QoS 1 el JSON
`{"id":"A-hum","valor":41.2,"unidad":"%","ts":"2026-10-30T10:00:00Z","seq":1203}`.

## Pruebas

```bash
npm test                 # unitarias + aceptación HU-01..HU-04
npm run test:e2e         # panel en navegador (requiere: npx playwright install chromium)
DATABASE_URL=postgres://smv:smv@localhost:5432/smv MQTT_URL=mqtt://localhost:1883 npm run test:integracion
```

## API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/salud` | Estado del servicio, broker y métricas de ingesta |
| GET | `/api/catalogo` | Zonas y variables registradas |
| GET | `/api/estado` | Última lectura por zona/variable con su estado y umbrales |
| GET | `/api/lecturas?zona=A&variable=humedad&limite=50` | Historial (HU-02) |
| GET | `/api/umbrales` | Umbrales vigentes |
| PUT | `/api/umbrales/{zona}/{variable}` | Configura `{ "minimo": n, "maximo": n }` (HU-04) |
| WS | `/ws` | Eventos en vivo `{tipo:"lectura"|"umbral", datos}` (HU-03) |

## Variables de entorno

| Variable | Por defecto | Uso |
|---|---|---|
| `MODO` | `produccion` | `demo` usa bus y repositorios en memoria |
| `MQTT_URL` | `mqtt://localhost:1883` | Broker |
| `DATABASE_URL` | `postgres://smv:smv@localhost:5432/smv` | PostgreSQL |
| `PUERTO` | `3000` | API y panel |
| `ZONAS`, `INTERVALO_MS` | `A,B,C`, `5000` | Simulador |
