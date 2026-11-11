import type { DefinicionVariable, Lectura } from '../compartido/contrato.js';
import type {
  Catalogo,
  RepositorioLecturas,
  RepositorioUmbrales,
  Umbral,
} from '../central/persistencia/repositorios.js';

type Pool = import('pg').Pool;

export async function crearPool(url: string): Promise<Pool> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  await pool.query('SELECT 1');
  return pool;
}

interface FilaLectura {
  zona: string;
  variable: string;
  dispositivo: string;
  valor: string | number;
  unidad: string;
  seq: string | number;
  ts_dispositivo: Date;
  ts_recepcion: Date;
}

const aLectura = (f: FilaLectura): Lectura => ({
  zona: f.zona,
  variable: f.variable,
  dispositivo: f.dispositivo,
  valor: Number(f.valor),
  unidad: f.unidad,
  seq: Number(f.seq),
  tsDispositivo: new Date(f.ts_dispositivo).toISOString(),
  tsRecepcion: new Date(f.ts_recepcion).toISOString(),
});

/** Repositorio de lecturas en PostgreSQL (decisión D4). */
export class RepositorioLecturasPg implements RepositorioLecturas {
  constructor(private readonly pool: Pool) {}

  async guardar(l: Lectura): Promise<boolean> {
    // La restricción UNIQUE (dispositivo, seq, ts_dispositivo) hace la inserción idempotente.
    const r = await this.pool.query(
      `INSERT INTO lectura (zona, variable, dispositivo, valor, unidad, seq, ts_dispositivo, ts_recepcion)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (dispositivo, seq, ts_dispositivo) DO NOTHING`,
      [l.zona, l.variable, l.dispositivo, l.valor, l.unidad, l.seq, l.tsDispositivo, l.tsRecepcion],
    );
    return (r.rowCount ?? 0) === 1;
  }

  async historial(zona: string, variable: string, limite: number): Promise<Lectura[]> {
    const r = await this.pool.query(
      `SELECT zona, variable, dispositivo, valor, unidad, seq, ts_dispositivo, ts_recepcion
         FROM lectura WHERE zona = $1 AND variable = $2
        ORDER BY ts_dispositivo DESC, seq DESC LIMIT $3`,
      [zona, variable, limite],
    );
    return r.rows.map(aLectura);
  }

  async ultimas(): Promise<Lectura[]> {
    const r = await this.pool.query(
      `SELECT DISTINCT ON (zona, variable)
              zona, variable, dispositivo, valor, unidad, seq, ts_dispositivo, ts_recepcion
         FROM lectura ORDER BY zona, variable, ts_dispositivo DESC, seq DESC`,
    );
    return r.rows.map(aLectura);
  }

  async contar(): Promise<number> {
    const r = await this.pool.query('SELECT count(*)::int AS n FROM lectura');
    return r.rows[0].n;
  }
}

export class RepositorioUmbralesPg implements RepositorioUmbrales {
  constructor(private readonly pool: Pool) {}

  private static aUmbral(f: { zona: string; variable: string; minimo: string; maximo: string; actualizado: Date }): Umbral {
    return {
      zona: f.zona,
      variable: f.variable,
      minimo: Number(f.minimo),
      maximo: Number(f.maximo),
      actualizado: new Date(f.actualizado).toISOString(),
    };
  }

  async listar(): Promise<Umbral[]> {
    const r = await this.pool.query('SELECT * FROM umbral ORDER BY zona, variable');
    return r.rows.map(RepositorioUmbralesPg.aUmbral);
  }

  async obtener(zona: string, variable: string): Promise<Umbral | undefined> {
    const r = await this.pool.query('SELECT * FROM umbral WHERE zona = $1 AND variable = $2', [zona, variable]);
    return r.rows[0] ? RepositorioUmbralesPg.aUmbral(r.rows[0]) : undefined;
  }

  async guardar(u: Umbral): Promise<void> {
    await this.pool.query(
      `INSERT INTO umbral (zona, variable, minimo, maximo, actualizado) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (zona, variable) DO UPDATE
         SET minimo = EXCLUDED.minimo, maximo = EXCLUDED.maximo, actualizado = EXCLUDED.actualizado`,
      [u.zona, u.variable, u.minimo, u.maximo, u.actualizado],
    );
  }
}

/** Catálogo de zonas y variables cargado desde la BD al iniciar (ASR-5: se extiende por datos). */
export async function cargarCatalogoPg(pool: Pool): Promise<Catalogo> {
  const z = await pool.query('SELECT codigo FROM zona ORDER BY codigo');
  const v = await pool.query('SELECT codigo, nombre, unidad, rango_min, rango_max FROM variable ORDER BY codigo');
  const zonas: string[] = z.rows.map((f: { codigo: string }) => f.codigo);
  const variables: DefinicionVariable[] = v.rows.map(
    (f: { codigo: string; nombre: string; unidad: string; rango_min: string; rango_max: string }) => ({
      codigo: f.codigo,
      nombre: f.nombre,
      unidad: f.unidad,
      min: Number(f.rango_min),
      max: Number(f.rango_max),
    }),
  );
  return { zonas: () => zonas, variables: () => variables };
}
