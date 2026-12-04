-- Esquema de la base de datos del SMV — Release 2 (HU-01 a HU-08)
-- Vista de información (VP3) del Documento de arquitectura v2 y modelo físico del Documento de diseño.
-- Todas las sentencias son idempotentes: el servicio central aplica este archivo al arrancar,
-- de modo que una base creada con Release 1 se actualiza sin perder datos.

CREATE TABLE IF NOT EXISTS zona (
  codigo      VARCHAR(10) PRIMARY KEY,
  nombre      VARCHAR(60) NOT NULL
);

CREATE TABLE IF NOT EXISTS variable (
  codigo      VARCHAR(30) PRIMARY KEY,
  nombre      VARCHAR(60) NOT NULL,
  unidad      VARCHAR(10) NOT NULL,
  rango_min   NUMERIC(10,2) NOT NULL,
  rango_max   NUMERIC(10,2) NOT NULL,
  CHECK (rango_min < rango_max)
);

CREATE TABLE IF NOT EXISTS dispositivo (
  id          VARCHAR(40) PRIMARY KEY,
  zona        VARCHAR(10) NOT NULL REFERENCES zona(codigo),
  variable    VARCHAR(30) NOT NULL REFERENCES variable(codigo),
  tipo        VARCHAR(20) NOT NULL DEFAULT 'simulado'   -- simulado | esp32
);

-- Lecturas: (dispositivo, seq, ts_dispositivo) identifica cada lectura y se persiste una sola vez.
-- Se incluye ts_dispositivo para que un nodo reiniciado (seq vuelve a 1) no se confunda con un duplicado.
CREATE TABLE IF NOT EXISTS lectura (
  id              BIGSERIAL PRIMARY KEY,
  zona            VARCHAR(10) NOT NULL REFERENCES zona(codigo),
  variable        VARCHAR(30) NOT NULL REFERENCES variable(codigo),
  dispositivo     VARCHAR(40) NOT NULL,
  valor           NUMERIC(10,2) NOT NULL,
  unidad          VARCHAR(10) NOT NULL,
  seq             BIGINT NOT NULL,
  ts_dispositivo  TIMESTAMPTZ NOT NULL,
  ts_recepcion    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_lectura_idempotencia UNIQUE (dispositivo, seq, ts_dispositivo)
);
CREATE INDEX IF NOT EXISTS ix_lectura_zona_var_ts ON lectura (zona, variable, ts_dispositivo DESC);

-- Umbrales por zona y variable (reglas declarativas, decisión D5) con banda de histéresis (R2).
CREATE TABLE IF NOT EXISTS umbral (
  zona        VARCHAR(10) NOT NULL REFERENCES zona(codigo),
  variable    VARCHAR(30) NOT NULL REFERENCES variable(codigo),
  minimo      NUMERIC(10,2) NOT NULL,
  maximo      NUMERIC(10,2) NOT NULL,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (zona, variable),
  CHECK (minimo < maximo)
);
ALTER TABLE umbral ADD COLUMN IF NOT EXISTS histeresis NUMERIC(10,2) NOT NULL DEFAULT 0;

-- ===================== Release 2 =====================

-- Alertas (HU-05). Toda alerta referencia la regla y, si aplica, la lectura que la originó.
CREATE TABLE IF NOT EXISTS alerta (
  id                   BIGSERIAL PRIMARY KEY,
  zona                 VARCHAR(10) NOT NULL,
  variable             VARCHAR(30) REFERENCES variable(codigo),
  tipo                 VARCHAR(20) NOT NULL CHECK (tipo IN ('alto','bajo','nodo_desconectado')),
  severidad            VARCHAR(12) NOT NULL CHECK (severidad IN ('advertencia','critica')),
  mensaje              TEXT NOT NULL,
  valor                NUMERIC(10,2),
  regla                VARCHAR(80) NOT NULL,
  lectura_dispositivo  VARCHAR(40),
  lectura_seq          BIGINT,
  lectura_ts           TIMESTAMPTZ,
  estado               VARCHAR(12) NOT NULL CHECK (estado IN ('activa','reconocida','resuelta')),
  ts_creacion          TIMESTAMPTZ NOT NULL DEFAULT now(),
  ts_reconocida        TIMESTAMPTZ,
  ts_resolucion        TIMESTAMPTZ,
  CONSTRAINT fk_alerta_lectura FOREIGN KEY (lectura_dispositivo, lectura_seq, lectura_ts)
    REFERENCES lectura (dispositivo, seq, ts_dispositivo)
);
CREATE INDEX IF NOT EXISTS ix_alerta_abiertas ON alerta (estado) WHERE estado <> 'resuelta';

-- Consumidores de alertas y registro de entregas (HU-06).
CREATE TABLE IF NOT EXISTS consumidor (
  id       VARCHAR(40) PRIMARY KEY,
  nombre   VARCHAR(80) NOT NULL,
  canal    VARCHAR(12) NOT NULL CHECK (canal IN ('websocket','webhook','correo')),
  destino  VARCHAR(200) NOT NULL,
  activo   BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS notificacion (
  id          BIGSERIAL PRIMARY KEY,
  alerta_id   BIGINT NOT NULL REFERENCES alerta(id),
  consumidor  VARCHAR(40) NOT NULL REFERENCES consumidor(id),
  canal       VARCHAR(12) NOT NULL,
  destino     VARCHAR(200) NOT NULL,
  evento      VARCHAR(10) NOT NULL CHECK (evento IN ('creada','resuelta')),
  estado      VARCHAR(10) NOT NULL CHECK (estado IN ('entregada','fallida')),
  intentos    SMALLINT NOT NULL,
  detalle     TEXT,
  ts          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Actuadores con sus interlocks (HU-07, HU-08, ASR-4).
CREATE TABLE IF NOT EXISTS actuador (
  id                     VARCHAR(40) PRIMARY KEY,
  zona                   VARCHAR(10) NOT NULL REFERENCES zona(codigo),
  tipo                   VARCHAR(20) NOT NULL CHECK (tipo IN ('riego','ventilacion')),
  nombre                 VARCHAR(80) NOT NULL,
  modo                   VARCHAR(12) NOT NULL DEFAULT 'automatico' CHECK (modo IN ('automatico','manual')),
  estado                 VARCHAR(12) NOT NULL DEFAULT 'desconocido' CHECK (estado IN ('ON','OFF','desconocido')),
  duracion_max_s         INTEGER NOT NULL CHECK (duracion_max_s > 0),
  espera_min_s           INTEGER NOT NULL CHECK (espera_min_s >= 0),
  max_activaciones_hora  INTEGER NOT NULL CHECK (max_activaciones_hora > 0),
  ultimo_cambio          TIMESTAMPTZ,
  ultimo_apagado         TIMESTAMPTZ,
  UNIQUE (zona, tipo)
);

-- Reglas de acción declarativas: condición de alerta → orden a un actuador (HU-07, decisión D5).
CREATE TABLE IF NOT EXISTS regla_accion (
  id          VARCHAR(40) PRIMARY KEY,
  zona        VARCHAR(10) NOT NULL REFERENCES zona(codigo),
  variable    VARCHAR(30) NOT NULL REFERENCES variable(codigo),
  condicion   VARCHAR(5)  NOT NULL CHECK (condicion IN ('alto','bajo')),
  actuador    VARCHAR(40) NOT NULL REFERENCES actuador(id),
  duracion_s  INTEGER NOT NULL CHECK (duracion_s > 0),
  apagar_al_normalizar BOOLEAN NOT NULL DEFAULT false,
  activa      BOOLEAN NOT NULL DEFAULT true
);

-- Columnas agregadas durante la iteración 4 (bases creadas en iteraciones anteriores).
ALTER TABLE actuador ADD COLUMN IF NOT EXISTS ultimo_apagado TIMESTAMPTZ;
ALTER TABLE regla_accion ADD COLUMN IF NOT EXISTS apagar_al_normalizar BOOLEAN NOT NULL DEFAULT false;

-- Comandos: todo comando registra su origen (automático, manual o emergencia) y su resultado.
CREATE TABLE IF NOT EXISTS comando (
  cmd_id           UUID PRIMARY KEY,
  actuador         VARCHAR(40) NOT NULL REFERENCES actuador(id),
  zona             VARCHAR(10) NOT NULL,
  accion           VARCHAR(3) NOT NULL CHECK (accion IN ('ON','OFF')),
  duracion_s       INTEGER,
  origen           VARCHAR(12) NOT NULL CHECK (origen IN ('automatico','manual','emergencia')),
  estado           VARCHAR(14) NOT NULL CHECK (estado IN ('rechazado','enviado','confirmado','sin_confirmar','fallido')),
  motivo           TEXT,
  alerta_id        BIGINT REFERENCES alerta(id),
  ts_emision       TIMESTAMPTZ NOT NULL DEFAULT now(),
  ts_confirmacion  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_comando_actuador_ts ON comando (actuador, ts_emision DESC);

-- Parámetros del sistema (p. ej., parada de emergencia), persistentes entre reinicios.
CREATE TABLE IF NOT EXISTS parametro (
  clave       VARCHAR(40) PRIMARY KEY,
  valor       TEXT NOT NULL,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Operador en alertas y comandos, y bitácora de auditoría (sesiones de operador, C8).
ALTER TABLE alerta ADD COLUMN IF NOT EXISTS reconocida_por VARCHAR(40);
ALTER TABLE comando ADD COLUMN IF NOT EXISTS operador VARCHAR(40);
CREATE TABLE IF NOT EXISTS auditoria (
  id         BIGSERIAL PRIMARY KEY,
  ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
  operador   VARCHAR(40),
  ip         VARCHAR(60) NOT NULL,
  accion     VARCHAR(120) NOT NULL,
  resultado  SMALLINT NOT NULL,
  detalle    TEXT
);
CREATE INDEX IF NOT EXISTS ix_auditoria_ts ON auditoria (ts DESC);

-- ===================== Datos iniciales =====================
INSERT INTO zona (codigo, nombre) VALUES
  ('A', 'Invernadero A — plántulas'),
  ('B', 'Invernadero B — ornamentales'),
  ('C', 'Zona C — exterior sombreado')
ON CONFLICT DO NOTHING;

INSERT INTO variable (codigo, nombre, unidad, rango_min, rango_max) VALUES
  ('temperatura',   'Temperatura',       '°C', -10, 60),
  ('humedad',       'Humedad relativa',  '%',    0, 100),
  ('humedad_suelo', 'Humedad del suelo', '%',    0, 100)
ON CONFLICT DO NOTHING;

INSERT INTO dispositivo (id, zona, variable) VALUES
  ('A-temp','A','temperatura'), ('A-hum','A','humedad'), ('A-suelo','A','humedad_suelo'),
  ('B-temp','B','temperatura'), ('B-hum','B','humedad'), ('B-suelo','B','humedad_suelo'),
  ('C-temp','C','temperatura'), ('C-hum','C','humedad'), ('C-suelo','C','humedad_suelo')
ON CONFLICT DO NOTHING;

INSERT INTO umbral (zona, variable, minimo, maximo, histeresis) VALUES
  ('A','temperatura',18,30,0.5), ('A','humedad',50,85,2), ('A','humedad_suelo',30,70,2),
  ('B','temperatura',16,32,0.5), ('B','humedad',45,90,2), ('B','humedad_suelo',25,65,2),
  ('C','temperatura',15,34,0.5), ('C','humedad',40,90,2), ('C','humedad_suelo',20,60,2)
ON CONFLICT DO NOTHING;

INSERT INTO actuador (id, zona, tipo, nombre, duracion_max_s, espera_min_s, max_activaciones_hora) VALUES
  ('A-riego','A','riego','Riego zona A',600,60,6),             ('A-ventilacion','A','ventilacion','Ventilación zona A',1800,30,12),
  ('B-riego','B','riego','Riego zona B',600,60,6),             ('B-ventilacion','B','ventilacion','Ventilación zona B',1800,30,12),
  ('C-riego','C','riego','Riego zona C',600,60,6),             ('C-ventilacion','C','ventilacion','Ventilación zona C',1800,30,12)
ON CONFLICT DO NOTHING;

INSERT INTO regla_accion (id, zona, variable, condicion, actuador, duracion_s, apagar_al_normalizar) VALUES
  ('A-suelo-seco','A','humedad_suelo','bajo','A-riego',120,false), ('A-calor','A','temperatura','alto','A-ventilacion',600,true),
  ('B-suelo-seco','B','humedad_suelo','bajo','B-riego',120,false), ('B-calor','B','temperatura','alto','B-ventilacion',600,true),
  ('C-suelo-seco','C','humedad_suelo','bajo','C-riego',120,false), ('C-calor','C','temperatura','alto','C-ventilacion',600,true)
ON CONFLICT DO NOTHING;

INSERT INTO consumidor (id, nombre, canal, destino) VALUES
  ('panel', 'Panel de operación', 'websocket', '*'),
  ('encargado', 'Encargado del vivero', 'correo', 'encargado@vivero.local'),
  ('sistema-externo', 'Sistema externo (webhook)', 'webhook', 'http://consumidor-webhook:4000/alertas')
ON CONFLICT DO NOTHING;
