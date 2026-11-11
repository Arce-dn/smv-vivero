-- Esquema de la base de datos del SMV — Release 1 (HU-02, HU-04)
-- Vista de información (VP3) del Documento de arquitectura v1.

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

-- Umbrales por zona y variable (reglas declarativas, decisión D5).
CREATE TABLE IF NOT EXISTS umbral (
  zona        VARCHAR(10) NOT NULL REFERENCES zona(codigo),
  variable    VARCHAR(30) NOT NULL REFERENCES variable(codigo),
  minimo      NUMERIC(10,2) NOT NULL,
  maximo      NUMERIC(10,2) NOT NULL,
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (zona, variable),
  CHECK (minimo < maximo)
);

-- Datos iniciales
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

INSERT INTO umbral (zona, variable, minimo, maximo) VALUES
  ('A','temperatura',18,30), ('A','humedad',50,85), ('A','humedad_suelo',30,70)
ON CONFLICT DO NOTHING;
