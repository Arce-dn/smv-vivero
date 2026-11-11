import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, conectarEnVivo, type Catalogo } from './api';
import {
  aplicarMensaje,
  clave,
  estadoInicial,
  ETIQUETA_ESTADO,
  haceCuanto,
  validarUmbral,
  type EstadoPanel,
  type LecturaPanel,
} from './logica';

export function App() {
  const [catalogo, setCatalogo] = useState<Catalogo | null>(null);
  const [estado, setEstado] = useState<EstadoPanel>({ lecturas: {}, umbrales: {} });
  const [conectado, setConectado] = useState(false);
  const [, setTic] = useState(0);

  const sincronizar = useCallback(async () => {
    const e = await api.estado();
    setEstado(estadoInicial(e.lecturas, e.umbrales));
  }, []);

  useEffect(() => {
    api.catalogo().then(setCatalogo).catch(console.error);
    const cerrar = conectarEnVivo(
      (m) => setEstado((e) => aplicarMensaje(e, m)),
      (c) => {
        setConectado(c);
        if (c) sincronizar().catch(console.error); // re-sincroniza tras (re)conectar
      },
    );
    const reloj = setInterval(() => setTic((t) => t + 1), 1000);
    return () => {
      cerrar();
      clearInterval(reloj);
    };
  }, [sincronizar]);

  if (!catalogo) return <p className="cargando">Cargando…</p>;

  return (
    <div className="pagina">
      <header className="cabecera">
        <div>
          <h1>Monitoreo del vivero</h1>
          <p className="sub">Sistema de Monitoreo y Control de Vivero · Release 1</p>
        </div>
        <span className={`conexion ${conectado ? 'si' : 'no'}`} data-testid="conexion">
          {conectado ? 'En vivo' : 'Reconectando…'}
        </span>
      </header>

      <main className="contenido">
        <section className="zonas" aria-label="Estado por zona">
          {catalogo.zonas.map((z) => (
            <article key={z} className="zona" data-testid={`zona-${z}`}>
              <h2>Zona {z}</h2>
              <ul>
                {catalogo.variables.map((v) => {
                  const l = estado.lecturas[clave(z, v.codigo)];
                  const u = estado.umbrales[clave(z, v.codigo)];
                  return (
                    <li key={v.codigo} data-testid={`var-${z}-${v.codigo}`}>
                      <span className="nombre">{v.nombre}</span>
                      <span className="valor" data-testid={`valor-${z}-${v.codigo}`}>
                        {l ? l.valor.toFixed(1) : '—'}
                        <small>{v.unidad}</small>
                      </span>
                      <span
                        className={`estado ${l?.estado ?? 'sin_dato'}`}
                        data-testid={`estado-${z}-${v.codigo}`}
                      >
                        {l ? ETIQUETA_ESTADO[l.estado] : 'Sin datos'}
                      </span>
                      <span className="detalle">
                        {u ? `Umbral ${u.minimo}–${u.maximo} ${v.unidad}` : 'Sin umbral'}
                        {l ? ` · ${haceCuanto(l.tsDispositivo)}` : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </article>
          ))}
        </section>

        <aside className="lateral">
          <FormularioUmbral catalogo={catalogo} estado={estado} />
          <Historial catalogo={catalogo} ultimaLectura={estado.lecturas} />
        </aside>
      </main>
    </div>
  );
}

function FormularioUmbral({ catalogo, estado }: { catalogo: Catalogo; estado: EstadoPanel }) {
  const [zona, setZona] = useState(catalogo.zonas[0]);
  const [variable, setVariable] = useState(catalogo.variables[0].codigo);
  const [minimo, setMinimo] = useState('');
  const [maximo, setMaximo] = useState('');
  const [mensaje, setMensaje] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);

  const umbralActual = estado.umbrales[clave(zona, variable)];
  useEffect(() => {
    setMinimo(umbralActual ? String(umbralActual.minimo) : '');
    setMaximo(umbralActual ? String(umbralActual.maximo) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zona, variable, umbralActual?.actualizado]);
  useEffect(() => setMensaje(null), [zona, variable]);

  const unidad = catalogo.variables.find((v) => v.codigo === variable)?.unidad ?? '';

  async function guardar(e: FormEvent) {
    e.preventDefault();
    const error = validarUmbral(minimo, maximo);
    if (error) return setMensaje({ tipo: 'error', texto: error });
    try {
      await api.guardarUmbral(zona, variable, Number(minimo), Number(maximo));
      setMensaje({ tipo: 'ok', texto: `Umbral guardado para zona ${zona}.` });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: (err as Error).message });
    }
  }

  return (
    <form className="tarjeta" onSubmit={guardar} data-testid="form-umbral">
      <h3>Configurar umbral</h3>
      <div className="fila">
        <label>
          Zona
          <select value={zona} onChange={(e) => setZona(e.target.value)} data-testid="umbral-zona">
            {catalogo.zonas.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
        <label>
          Variable
          <select value={variable} onChange={(e) => setVariable(e.target.value)} data-testid="umbral-variable">
            {catalogo.variables.map((v) => (
              <option key={v.codigo} value={v.codigo}>
                {v.nombre}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="fila">
        <label>
          Mínimo ({unidad})
          <input inputMode="decimal" value={minimo} onChange={(e) => setMinimo(e.target.value)} data-testid="umbral-min" />
        </label>
        <label>
          Máximo ({unidad})
          <input inputMode="decimal" value={maximo} onChange={(e) => setMaximo(e.target.value)} data-testid="umbral-max" />
        </label>
      </div>
      <button type="submit" data-testid="umbral-guardar">
        Guardar umbral
      </button>
      {mensaje && (
        <p className={`aviso ${mensaje.tipo}`} role="status" data-testid="umbral-mensaje">
          {mensaje.texto}
        </p>
      )}
    </form>
  );
}

function Historial({ catalogo, ultimaLectura }: { catalogo: Catalogo; ultimaLectura: EstadoPanel['lecturas'] }) {
  const [zona, setZona] = useState(catalogo.zonas[0]);
  const [variable, setVariable] = useState(catalogo.variables[0].codigo);
  const [filas, setFilas] = useState<LecturaPanel[]>([]);
  const ultima = ultimaLectura[clave(zona, variable)];

  useEffect(() => {
    api.historial(zona, variable, 8).then(setFilas).catch(console.error);
  }, [zona, variable, ultima?.seq]);

  return (
    <section className="tarjeta" data-testid="historial">
      <h3>Historial reciente</h3>
      <div className="fila">
        <select value={zona} onChange={(e) => setZona(e.target.value)} aria-label="Zona del historial">
          {catalogo.zonas.map((z) => (
            <option key={z}>{z}</option>
          ))}
        </select>
        <select value={variable} onChange={(e) => setVariable(e.target.value)} aria-label="Variable del historial">
          {catalogo.variables.map((v) => (
            <option key={v.codigo} value={v.codigo}>
              {v.nombre}
            </option>
          ))}
        </select>
      </div>
      <table>
        <thead>
          <tr>
            <th>Hora</th>
            <th>Valor</th>
            <th>Seq</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={`${f.dispositivo}-${f.seq}`}>
              <td>{new Date(f.tsDispositivo).toLocaleTimeString()}</td>
              <td>
                {f.valor.toFixed(1)} {f.unidad}
              </td>
              <td>{f.seq}</td>
            </tr>
          ))}
          {filas.length === 0 && (
            <tr>
              <td colSpan={3}>Sin lecturas todavía.</td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
