import { readFile } from 'node:fs/promises';
import type { DefinicionVariable, Lectura } from '../compartido/contrato.js';
import type {
  Actuador,
  Alerta,
  EntradaAuditoria,
  RepositorioAuditoria,
  Catalogo,
  Comando,
  Consumidor,
  NuevaAlerta,
  Notificacion,
  ReglaAccion,
  RepositorioActuadores,
  RepositorioAlertas,
  RepositorioComandos,
  RepositorioConsumidores,
  RepositorioLecturas,
  RepositorioNotificaciones,
  RepositorioParametros,
  RepositorioReglasAccion,
  RepositorioUmbrales,
  Repositorios,
  Umbral,
} from '../central/persistencia/repositorios.js';

type Pool = import('pg').Pool;
type Fila = Record<string, unknown>;

export async function crearPool(url: string): Promise<Pool> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  await pool.query('SELECT 1');
  return pool;
}

/**
 * Aplica el esquema (todas las sentencias son idempotentes: CREATE ... IF NOT EXISTS,
 * ALTER ... ADD COLUMN IF NOT EXISTS, INSERT ... ON CONFLICT DO NOTHING). Así una base
 * creada con Release 1 se actualiza a Release 2 al arrancar el servicio.
 */
export async function aplicarEsquema(pool: Pool, ruta: string): Promise<void> {
  const sql = await readFile(ruta, 'utf8');
  await pool.query(sql);
}

const iso = (v: unknown): string => new Date(v as string).toISOString();
const isoONull = (v: unknown): string | null => (v ? iso(v) : null);

const aLectura = (f: Fila): Lectura => ({
  zona: String(f.zona),
  variable: String(f.variable),
  dispositivo: String(f.dispositivo),
  valor: Number(f.valor),
  unidad: String(f.unidad),
  seq: Number(f.seq),
  tsDispositivo: iso(f.ts_dispositivo),
  tsRecepcion: iso(f.ts_recepcion),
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

const aUmbral = (f: Fila): Umbral => ({
  zona: String(f.zona),
  variable: String(f.variable),
  minimo: Number(f.minimo),
  maximo: Number(f.maximo),
  histeresis: Number(f.histeresis ?? 0),
  actualizado: iso(f.actualizado),
});

export class RepositorioUmbralesPg implements RepositorioUmbrales {
  constructor(private readonly pool: Pool) {}

  async listar(): Promise<Umbral[]> {
    const r = await this.pool.query('SELECT * FROM umbral ORDER BY zona, variable');
    return r.rows.map(aUmbral);
  }

  async obtener(zona: string, variable: string): Promise<Umbral | undefined> {
    const r = await this.pool.query('SELECT * FROM umbral WHERE zona = $1 AND variable = $2', [zona, variable]);
    return r.rows[0] ? aUmbral(r.rows[0]) : undefined;
  }

  async guardar(u: Umbral): Promise<void> {
    await this.pool.query(
      `INSERT INTO umbral (zona, variable, minimo, maximo, histeresis, actualizado) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (zona, variable) DO UPDATE
         SET minimo = EXCLUDED.minimo, maximo = EXCLUDED.maximo,
             histeresis = EXCLUDED.histeresis, actualizado = EXCLUDED.actualizado`,
      [u.zona, u.variable, u.minimo, u.maximo, u.histeresis, u.actualizado],
    );
  }
}

const aAlerta = (f: Fila): Alerta => ({
  id: Number(f.id),
  zona: String(f.zona),
  variable: (f.variable as string | null) ?? null,
  tipo: f.tipo as Alerta['tipo'],
  severidad: f.severidad as Alerta['severidad'],
  mensaje: String(f.mensaje),
  valor: f.valor === null ? null : Number(f.valor),
  regla: String(f.regla),
  lectura:
    f.lectura_dispositivo === null
      ? null
      : {
          dispositivo: String(f.lectura_dispositivo),
          seq: Number(f.lectura_seq),
          tsDispositivo: iso(f.lectura_ts),
        },
  estado: f.estado as Alerta['estado'],
  tsCreacion: iso(f.ts_creacion),
  tsReconocida: isoONull(f.ts_reconocida),
  reconocidaPor: (f.reconocida_por as string | null) ?? null,
  tsResolucion: isoONull(f.ts_resolucion),
});

export class RepositorioAlertasPg implements RepositorioAlertas {
  constructor(private readonly pool: Pool) {}

  async crear(a: NuevaAlerta): Promise<Alerta> {
    const r = await this.pool.query(
      `INSERT INTO alerta (zona, variable, tipo, severidad, mensaje, valor, regla,
                           lectura_dispositivo, lectura_seq, lectura_ts, estado, ts_creacion)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [
        a.zona, a.variable, a.tipo, a.severidad, a.mensaje, a.valor, a.regla,
        a.lectura?.dispositivo ?? null, a.lectura?.seq ?? null, a.lectura?.tsDispositivo ?? null,
        a.estado, a.tsCreacion,
      ],
    );
    return aAlerta(r.rows[0]);
  }

  async actualizar(a: Alerta): Promise<void> {
    await this.pool.query(
      'UPDATE alerta SET estado = $2, ts_reconocida = $3, ts_resolucion = $4, reconocida_por = $5 WHERE id = $1',
      [a.id, a.estado, a.tsReconocida, a.tsResolucion, a.reconocidaPor],
    );
  }

  async obtener(id: number): Promise<Alerta | undefined> {
    const r = await this.pool.query('SELECT * FROM alerta WHERE id = $1', [id]);
    return r.rows[0] ? aAlerta(r.rows[0]) : undefined;
  }

  async abiertas(): Promise<Alerta[]> {
    const r = await this.pool.query("SELECT * FROM alerta WHERE estado <> 'resuelta' ORDER BY id DESC");
    return r.rows.map(aAlerta);
  }

  async listar(limite: number): Promise<Alerta[]> {
    const r = await this.pool.query('SELECT * FROM alerta ORDER BY id DESC LIMIT $1', [limite]);
    return r.rows.map(aAlerta);
  }
}

const aActuador = (f: Fila): Actuador => ({
  id: String(f.id),
  zona: String(f.zona),
  tipo: f.tipo as Actuador['tipo'],
  nombre: String(f.nombre),
  modo: f.modo as Actuador['modo'],
  estado: f.estado as Actuador['estado'],
  duracionMaxS: Number(f.duracion_max_s),
  esperaMinS: Number(f.espera_min_s),
  maxActivacionesHora: Number(f.max_activaciones_hora),
  ultimoCambio: isoONull(f.ultimo_cambio),
  ultimoApagado: isoONull(f.ultimo_apagado),
});

export class RepositorioActuadoresPg implements RepositorioActuadores {
  constructor(private readonly pool: Pool) {}

  async listar(): Promise<Actuador[]> {
    return (await this.pool.query('SELECT * FROM actuador ORDER BY id')).rows.map(aActuador);
  }

  async obtener(id: string): Promise<Actuador | undefined> {
    const r = await this.pool.query('SELECT * FROM actuador WHERE id = $1', [id]);
    return r.rows[0] ? aActuador(r.rows[0]) : undefined;
  }

  async guardar(a: Actuador): Promise<void> {
    await this.pool.query(
      `INSERT INTO actuador (id, zona, tipo, nombre, modo, estado, duracion_max_s, espera_min_s,
                             max_activaciones_hora, ultimo_cambio, ultimo_apagado)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, modo = EXCLUDED.modo,
         estado = EXCLUDED.estado, duracion_max_s = EXCLUDED.duracion_max_s,
         espera_min_s = EXCLUDED.espera_min_s, max_activaciones_hora = EXCLUDED.max_activaciones_hora,
         ultimo_cambio = EXCLUDED.ultimo_cambio, ultimo_apagado = EXCLUDED.ultimo_apagado`,
      [a.id, a.zona, a.tipo, a.nombre, a.modo, a.estado, a.duracionMaxS, a.esperaMinS, a.maxActivacionesHora, a.ultimoCambio, a.ultimoApagado],
    );
  }
}

const aComando = (f: Fila): Comando => ({
  cmdId: String(f.cmd_id),
  actuador: String(f.actuador),
  zona: String(f.zona),
  accion: f.accion as Comando['accion'],
  duracionS: f.duracion_s === null ? null : Number(f.duracion_s),
  origen: f.origen as Comando['origen'],
  estado: f.estado as Comando['estado'],
  motivo: (f.motivo as string | null) ?? null,
  alertaId: f.alerta_id === null ? null : Number(f.alerta_id),
  operador: (f.operador as string | null) ?? null,
  tsEmision: iso(f.ts_emision),
  tsConfirmacion: isoONull(f.ts_confirmacion),
});

export class RepositorioComandosPg implements RepositorioComandos {
  constructor(private readonly pool: Pool) {}

  async guardar(c: Comando): Promise<void> {
    await this.pool.query(
      `INSERT INTO comando (cmd_id, actuador, zona, accion, duracion_s, origen, estado, motivo,
                            alerta_id, ts_emision, ts_confirmacion, operador)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [c.cmdId, c.actuador, c.zona, c.accion, c.duracionS, c.origen, c.estado, c.motivo, c.alertaId, c.tsEmision, c.tsConfirmacion, c.operador],
    );
  }

  async actualizar(c: Comando): Promise<void> {
    await this.pool.query(
      'UPDATE comando SET estado = $2, motivo = $3, ts_confirmacion = $4 WHERE cmd_id = $1',
      [c.cmdId, c.estado, c.motivo, c.tsConfirmacion],
    );
  }

  async obtener(cmdId: string): Promise<Comando | undefined> {
    const r = await this.pool.query('SELECT * FROM comando WHERE cmd_id = $1', [cmdId]);
    return r.rows[0] ? aComando(r.rows[0]) : undefined;
  }

  async listar(limite: number, actuador?: string): Promise<Comando[]> {
    const r = actuador
      ? await this.pool.query('SELECT * FROM comando WHERE actuador = $1 ORDER BY ts_emision DESC LIMIT $2', [actuador, limite])
      : await this.pool.query('SELECT * FROM comando ORDER BY ts_emision DESC LIMIT $1', [limite]);
    return r.rows.map(aComando);
  }

  async activacionesDesde(actuador: string, desdeIso: string): Promise<Comando[]> {
    const r = await this.pool.query(
      `SELECT * FROM comando WHERE actuador = $1 AND accion = 'ON'
          AND estado IN ('enviado','confirmado','sin_confirmar') AND ts_emision >= $2`,
      [actuador, desdeIso],
    );
    return r.rows.map(aComando);
  }
}

const aRegla = (f: Fila): ReglaAccion => ({
  id: String(f.id),
  zona: String(f.zona),
  variable: String(f.variable),
  condicion: f.condicion as ReglaAccion['condicion'],
  actuador: String(f.actuador),
  duracionS: Number(f.duracion_s),
  apagarAlNormalizar: Boolean(f.apagar_al_normalizar),
  activa: Boolean(f.activa),
});

export class RepositorioReglasAccionPg implements RepositorioReglasAccion {
  constructor(private readonly pool: Pool) {}

  async listar(): Promise<ReglaAccion[]> {
    return (await this.pool.query('SELECT * FROM regla_accion ORDER BY id')).rows.map(aRegla);
  }

  async guardar(r: ReglaAccion): Promise<void> {
    await this.pool.query(
      `INSERT INTO regla_accion (id, zona, variable, condicion, actuador, duracion_s, apagar_al_normalizar, activa)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET duracion_s = EXCLUDED.duracion_s,
         apagar_al_normalizar = EXCLUDED.apagar_al_normalizar, activa = EXCLUDED.activa`,
      [r.id, r.zona, r.variable, r.condicion, r.actuador, r.duracionS, r.apagarAlNormalizar, r.activa],
    );
  }
}

export class RepositorioConsumidoresPg implements RepositorioConsumidores {
  constructor(private readonly pool: Pool) {}

  async listar(): Promise<Consumidor[]> {
    const r = await this.pool.query('SELECT * FROM consumidor ORDER BY id');
    return r.rows.map((f: Fila) => ({
      id: String(f.id),
      nombre: String(f.nombre),
      canal: f.canal as Consumidor['canal'],
      destino: String(f.destino),
      activo: Boolean(f.activo),
    }));
  }

  async guardar(c: Consumidor): Promise<void> {
    await this.pool.query(
      `INSERT INTO consumidor (id, nombre, canal, destino, activo) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, canal = EXCLUDED.canal,
         destino = EXCLUDED.destino, activo = EXCLUDED.activo`,
      [c.id, c.nombre, c.canal, c.destino, c.activo],
    );
  }
}

export class RepositorioNotificacionesPg implements RepositorioNotificaciones {
  constructor(private readonly pool: Pool) {}

  async registrar(n: Notificacion): Promise<void> {
    await this.pool.query(
      `INSERT INTO notificacion (alerta_id, consumidor, canal, destino, evento, estado, intentos, detalle, ts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [n.alertaId, n.consumidor, n.canal, n.destino, n.evento, n.estado, n.intentos, n.detalle, n.ts],
    );
  }

  async listar(limite: number): Promise<Notificacion[]> {
    const r = await this.pool.query('SELECT * FROM notificacion ORDER BY id DESC LIMIT $1', [limite]);
    return r.rows.map((f: Fila) => ({
      id: Number(f.id),
      alertaId: Number(f.alerta_id),
      consumidor: String(f.consumidor),
      canal: f.canal as Notificacion['canal'],
      destino: String(f.destino),
      evento: f.evento as Notificacion['evento'],
      estado: f.estado as Notificacion['estado'],
      intentos: Number(f.intentos),
      detalle: (f.detalle as string | null) ?? null,
      ts: iso(f.ts),
    }));
  }
}

export class RepositorioParametrosPg implements RepositorioParametros {
  constructor(private readonly pool: Pool) {}

  async obtener(clave: string): Promise<string | undefined> {
    const r = await this.pool.query('SELECT valor FROM parametro WHERE clave = $1', [clave]);
    return r.rows[0]?.valor;
  }

  async guardar(clave: string, valor: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO parametro (clave, valor) VALUES ($1,$2)
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado = now()`,
      [clave, valor],
    );
  }
}

export class RepositorioAuditoriaPg implements RepositorioAuditoria {
  constructor(private readonly pool: Pool) {}

  async registrar(e: EntradaAuditoria): Promise<void> {
    await this.pool.query(
      'INSERT INTO auditoria (ts, operador, ip, accion, resultado, detalle) VALUES ($1,$2,$3,$4,$5,$6)',
      [e.ts, e.operador, e.ip, e.accion, e.resultado, e.detalle],
    );
  }

  async listar(limite: number): Promise<EntradaAuditoria[]> {
    const r = await this.pool.query('SELECT * FROM auditoria ORDER BY id DESC LIMIT $1', [limite]);
    return r.rows.map((f: Fila) => ({
      id: Number(f.id),
      ts: iso(f.ts),
      operador: (f.operador as string | null) ?? null,
      ip: String(f.ip),
      accion: String(f.accion),
      resultado: Number(f.resultado),
      detalle: (f.detalle as string | null) ?? null,
    }));
  }
}

export function crearRepositoriosPg(pool: Pool): Repositorios {
  return {
    lecturas: new RepositorioLecturasPg(pool),
    umbrales: new RepositorioUmbralesPg(pool),
    alertas: new RepositorioAlertasPg(pool),
    actuadores: new RepositorioActuadoresPg(pool),
    comandos: new RepositorioComandosPg(pool),
    reglasAccion: new RepositorioReglasAccionPg(pool),
    consumidores: new RepositorioConsumidoresPg(pool),
    notificaciones: new RepositorioNotificacionesPg(pool),
    parametros: new RepositorioParametrosPg(pool),
    auditoria: new RepositorioAuditoriaPg(pool),
  };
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
