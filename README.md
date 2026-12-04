# SMV — Sistema de Monitoreo y Control de Vivero · Release 2

Proyecto 2 · Ingeniería de Software (IGF115) · EISI · FIA · Universidad de El Salvador — Ciclo II/2026
Modelo de desarrollo: Programación Extrema (XP). Hito 2 – Etapa II (Release 2): historias **HU-01 a HU-08**.

Flujo implementado (prototipo funcional de la arquitectura):

```
sensores (simulador o ESP32) ─MQTT─▶ ingesta idempotente ─▶ PostgreSQL ─▶ motor de reglas (histéresis)
        ▲                                                                  │
        │                                                                  ├─▶ alertas ─▶ notificaciones: panel (WebSocket) · correo simulado · webhook
        └──────── comando / estado (MQTT) ◀── control con interlocks ◀─────┘           (HU-05, HU-06)
                                                 (HU-07, HU-08)
```

| Historia | Descripción | Estado |
|---|---|---|
| HU-01 | Publicación de lecturas vía MQTT (simulador y ESP32) | Release 1 |
| HU-02 | Persistencia idempotente e historial | Release 1 |
| HU-03 | Panel en tiempo real por zonas | Release 1 (ampliado en R2) |
| HU-04 | Umbrales configurables por zona y variable (+ histéresis en R2) | Release 1 |
| HU-05 | Alertas por umbral con histéresis, reconocimiento y resolución | **Release 2** |
| HU-06 | Notificación multicanal: panel, correo (simulado) y webhook | **Release 2** |
| HU-07 | Control automático de riego/ventilación por reglas, con interlocks y parada de emergencia | **Release 2** |
| HU-08 | Modo manual/automático por actuador y órdenes manuales | **Release 2** |

## Estructura

```
src/
  compartido/         contrato MQTT (lectura, comando, estado, disponibilidad) y puerto BusMensajes
  simulador/          nodos de campo: generador, seq por dispositivo, almacenar y reenviar, actuadores simulados
  consumidor/         consumidor de alertas de ejemplo (webhook)
  central/
    ingesta/          validador → receptor idempotente → evento (tuberías y filtros)
    persistencia/     puertos de repositorio, implementación en memoria y datos iniciales
    umbrales/         configuración y evaluación de umbrales (HU-04)
    reglas/           motor de reglas con histéresis y ciclo de vida de alertas (HU-05)
    notificaciones/   servicio multicanal + adaptadores WebSocket, webhook y correo (HU-06)
    control/          servicio de control con interlocks y control automático por reglas (HU-07, HU-08)
    disponibilidad/   supervisión de nodos por mensaje de última voluntad (LWT)
    api/              REST + WebSocket y servidor del panel
    aplicacion.ts     ensamblado del monolito modular
    main.ts           arranque (MODO=produccion | demo)
  adaptadores/        MQTT (mqtt.js) y PostgreSQL (pg)
panel/                panel web React (compilado con esbuild)
infra/                init.sql (esquema idempotente) y Mosquitto (conf, ACL, arranque, certificados TLS)
scripts/              compilación del panel y verificación de ASR contra el sistema desplegado
pruebas/
  unitarias/          TDD por componente
  aceptacion/         una prueba por historia y criterio de aceptación (CA-xx.y)
  integracion/        flujo real con Mosquitto (ACL) + PostgreSQL
  e2e/                panel en navegador con Playwright
docs/                 artefactos de la Etapa II (análisis, diseño, plan y arquitectura v2)
evidencias/           resultados de pruebas, verificación de ASR y capturas del panel
```

## Ejecución

**Con Docker (entorno completo, un solo comando — ASR-8):**

```bash
docker compose up --build
# Panel:                http://localhost:3000   (clave de operador por defecto: vivero2026)
# Consumidor webhook:   http://localhost:4000   (alertas recibidas por el "sistema externo")
```

Levanta Mosquitto con usuarios y ACL (1883), PostgreSQL (5432), el servicio central (3000), el simulador de las
zonas A, B y C (sensores + riego y ventilación) y el consumidor webhook (4000). Las claves se toman de `.env`
(copie `.env.example`); sin ese archivo se usan las claves de demostración. Si ya existe un volumen de Release 1,
el servicio central actualiza el esquema al arrancar (sentencias idempotentes).

**Sin Docker (modo demostración, todo en memoria):**

```bash
npm install
npm run demo        # http://localhost:3000
```

**Con un ESP32 real:** usuario `nodo-{zona}` y la clave de nodos. Publicar en `vivero/{zona}/{variable}/lectura` con
QoS 1 `{"id":"A-hum","valor":41.2,"unidad":"%","ts":"2026-11-16T10:00:00Z","seq":1203}`; suscribirse a
`vivero/{zona}/{riego|ventilacion}/comando` y responder en `.../estado` (retenido) con `{"cmd_id":"…","estado":"ON","ts":"…"}`;
última voluntad `offline` en `vivero/nodo-{zona}/disponibilidad`.

## Pruebas

```bash
npm test                 # unitarias + aceptación HU-01..HU-08
npm run test:e2e         # panel en navegador (requiere: npx playwright install chromium)
DATABASE_URL=postgres://smv:smv@localhost:5432/smv MQTT_URL=mqtt://localhost:1883 \
MQTT_USUARIO=servicio-central MQTT_CLAVE=… MQTT_CLAVE_NODOS=… npm run test:integracion
npx tsx scripts/verificar-asr.ts     # ASR-1 (latencia) y ASR-2 (carga 20 sensores, 10 min) contra el sistema desplegado
```

## API

Cuando `TOKEN_OPERADOR` está configurado, el operador inicia sesión con su nombre y la clave (`POST /api/sesion`) y
recibe un token que vence a las 8 h. Las operaciones `PUT`/`POST`/`DELETE` y la auditoría exigen
`Authorization: Bearer <token>` (la clave misma también se acepta como token para scripts). Tras 5 claves
incorrectas desde una IP en 5 min, esa IP queda bloqueada 5 min. Cada escritura queda en la bitácora de auditoría.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/salud` | Estado del servicio, broker, alertas abiertas, parada y métricas de ingesta |
| POST / GET / DELETE | `/api/sesion` | Iniciar sesión `{nombre, clave}` → `{token, expira}`; consultar; cerrar |
| GET | `/api/auditoria?limite=100` | Bitácora de acciones del operador e intentos de acceso (requiere sesión) |
| GET | `/api/catalogo` | Zonas y variables registradas |
| GET | `/api/estado` | Últimas lecturas, umbrales, alertas abiertas, actuadores, nodos y parada |
| GET | `/api/lecturas?zona=A&variable=humedad&limite=50` | Historial (HU-02) |
| GET / PUT | `/api/umbrales` · `/api/umbrales/{zona}/{variable}` | Umbrales `{minimo, maximo, histeresis}` (HU-04) |
| GET | `/api/alertas?estado=abiertas` · `/api/alertas?limite=50` | Alertas abiertas o historial (HU-05) |
| POST | `/api/alertas/{id}/reconocer` | Reconocer una alerta activa (HU-05) |
| GET / POST / PUT | `/api/consumidores` · `/api/consumidores/{id}` | Consumidores de alertas (HU-06) |
| GET | `/api/notificaciones` · `/api/buzon` | Registro de entregas y buzón del correo simulado (HU-06) |
| GET | `/api/actuadores` | Actuadores con modo, estado e interlocks |
| PUT | `/api/actuadores/{id}/modo` | `{ "modo": "automatico" \| "manual" }` (HU-08) |
| POST | `/api/actuadores/{id}/comando` | Orden manual `{ "accion": "ON", "duracion_s": 60 }` (HU-08) |
| GET | `/api/comandos?actuador=A-riego&limite=50` | Registro de órdenes con origen y resultado |
| GET / PUT | `/api/reglas-accion` · `/api/reglas-accion/{id}` | Reglas de acción `{activa, duracionS}` (HU-07) |
| GET / POST | `/api/parada` | Parada de emergencia `{ "activa": true }` |
| GET | `/api/nodos` | Disponibilidad de los nodos (LWT) |
| WS | `/ws` | Eventos en vivo: `lectura`, `umbral`, `alerta`, `actuador`, `comando`, `notificacion`, `nodo`, `parada` |

## Panel

Secciones: **Resumen** (zonas, actuadores, alertas y órdenes), **Alertas** (historial), **Actuadores y reglas**,
**Buzón y notificaciones** (lector del correo simulado, registro de entregas y consumidores), **Umbrales e historial**
y **Auditoría**. Sin sesión el panel queda en modo consulta; los controles piden iniciar sesión.
`npm run capturas` regenera las capturas de `evidencias/`.

## Variables de entorno

| Variable | Por defecto | Uso |
|---|---|---|
| `MODO` | `produccion` | `demo` usa bus y repositorios en memoria |
| `MQTT_URL`, `MQTT_USUARIO`, `MQTT_CLAVE` | `mqtt://localhost:1883` | Broker y credenciales del servicio central |
| `MQTT_CLAVE_NODOS` | — | Clave de los nodos (usuario `nodo-{zona}`) en el simulador |
| `DATABASE_URL` | `postgres://smv:smv@localhost:5432/smv` | PostgreSQL |
| `APLICAR_ESQUEMA`, `RUTA_ESQUEMA` | `1`, `infra/db/init.sql` | Migración idempotente al arrancar |
| `TOKEN_OPERADOR` | — | Clave del operador para iniciar sesión (sin ella el acceso es abierto) |
| `DIR_BUZON` | — | Carpeta del buzón del correo simulado |
| `PUERTO` | `3000` | API y panel |
| `ZONAS`, `INTERVALO_MS` | `A,B,C`, `5000` | Simulador |
