import { useEffect, useMemo, useState } from 'react';
import { api, type ConsumidorPanel, type Correo, type NotificacionPanel } from '../api';
import { BotonOperador, Insignia, Tarjeta, usePanel, Vacio } from '../comun';
import { fechaCorta, filtrarCorreos, haceCuanto } from '../logica';

type Pestana = 'correo' | 'entregas' | 'consumidores';

/** Buzón del correo simulado con lector, registro de entregas por canal y consumidores (HU-06). */
export function VistaBuzon() {
  const [pestana, setPestana] = useState<Pestana>('correo');
  return (
    <div className="pila">
      <div className="segmentos grande" role="tablist" aria-label="Buzón y notificaciones">
        {(
          [
            ['correo', 'Correo recibido'],
            ['entregas', 'Registro de entregas'],
            ['consumidores', 'Consumidores'],
          ] as const
        ).map(([id, texto]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={pestana === id}
            className={pestana === id ? 'activo' : ''}
            onClick={() => setPestana(id)}
            data-testid={`buzon-pestana-${id}`}
          >
            {texto}
          </button>
        ))}
      </div>
      {pestana === 'correo' && <Correos />}
      {pestana === 'entregas' && <Entregas />}
      {pestana === 'consumidores' && <Consumidores />}
    </div>
  );
}

function Correos() {
  const { pulso } = usePanel();
  const [correos, setCorreos] = useState<Correo[]>([]);
  const [seleccion, setSeleccion] = useState<number | null>(null);
  const [texto, setTexto] = useState('');
  const [categoria, setCategoria] = useState<'todos' | 'criticas' | 'resueltas'>('todos');
  const [leidos, setLeidos] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    api.buzon().then(setCorreos).catch(console.error);
  }, [pulso]);

  const visibles = useMemo(() => filtrarCorreos(correos, texto, categoria), [correos, texto, categoria]);
  const actual = correos.find((c) => c.id === seleccion) ?? visibles[0] ?? null;

  useEffect(() => {
    if (actual) setLeidos((l) => (l.has(actual.id) ? l : new Set(l).add(actual.id)));
  }, [actual?.id]);

  const noLeidos = correos.filter((c) => !leidos.has(c.id)).length;

  return (
    <div className="correo" data-testid="buzon">
      <aside className="correo-lista">
        <div className="correo-filtros">
          <input type="search" placeholder="Buscar en el buzón…" value={texto} onChange={(e) => setTexto(e.target.value)} aria-label="Buscar correos" data-testid="buzon-buscar" />
          <div className="chips">
            {(
              [
                ['todos', `Todos (${correos.length})`],
                ['criticas', 'Críticas'],
                ['resueltas', 'Resueltas'],
              ] as const
            ).map(([id, t]) => (
              <button key={id} type="button" className={`chip ${categoria === id ? 'activo' : ''}`} onClick={() => setCategoria(id)}>
                {t}
              </button>
            ))}
          </div>
          <small className="sub">{noLeidos > 0 ? `${noLeidos} sin leer` : 'Todo leído'} · bandeja de encargado@vivero.local y demás destinatarios</small>
        </div>
        {visibles.length === 0 ? (
          <Vacio>{correos.length ? 'Ningún correo coincide con el filtro.' : 'El buzón está vacío: aún no se han enviado alertas por correo.'}</Vacio>
        ) : (
          <ul>
            {visibles.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={`correo-item ${actual?.id === c.id ? 'seleccionado' : ''} ${leidos.has(c.id) ? '' : 'no-leido'}`}
                  onClick={() => setSeleccion(c.id)}
                  data-testid={`correo-${c.id}`}
                >
                  <span className={`correo-marca ${c.evento === 'resuelta' ? 'resuelta' : c.severidad}`} aria-hidden="true" />
                  <span className="correo-linea1">
                    <span className="correo-de">SMV · Zona {c.zona}</span>
                    <span className="correo-fecha">{haceCuanto(c.fecha)}</span>
                  </span>
                  <span className="correo-asunto">{asuntoLimpio(c)}</span>
                  <span className="correo-extracto">{extracto(c)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <article className="correo-lector" data-testid="buzon-lector">
        {actual ? (
          <>
            <header className="correo-cabecera">
              <div className="correo-titulo">
                <h2>{asuntoLimpio(actual)}</h2>
                {actual.evento === 'resuelta' ? (
                  <Insignia tono="verde">Resuelta</Insignia>
                ) : (
                  <Insignia tono={actual.severidad === 'critica' ? 'rojo' : 'ambar'}>{actual.severidad === 'critica' ? 'Crítica' : 'Advertencia'}</Insignia>
                )}
              </div>
              <dl>
                <dt>De</dt>
                <dd>SMV · Monitoreo del vivero &lt;alertas@vivero.local&gt;</dd>
                <dt>Para</dt>
                <dd>{actual.para}</dd>
                <dt>Fecha</dt>
                <dd>{new Date(actual.fecha).toLocaleString('es-SV', { dateStyle: 'full', timeStyle: 'medium' })}</dd>
                <dt>Asunto</dt>
                <dd className="mono">{actual.asunto}</dd>
              </dl>
            </header>
            <div className="correo-cuerpo">
              {actual.cuerpo.split('\n').map((linea, i) => {
                const m = /^([A-ZÁÉÍÓÚa-záéíóú ]+): (.*)$/.exec(linea);
                if (m && m[1].length < 24) {
                  const valor = /^\d{4}-\d{2}-\d{2}T/.test(m[2])
                    ? new Date(m[2]).toLocaleString('es-SV', { dateStyle: 'medium', timeStyle: 'medium' })
                    : m[2];
                  return (
                    <p key={i} className="campo">
                      <span>{m[1]}</span> {valor}
                    </p>
                  );
                }
                return linea.trim() ? <p key={i}>{linea}</p> : <div key={i} className="espacio" />;
              })}
            </div>
            <footer className="correo-pie">
              Alerta #{actual.alertaId} · <a href="#/alertas">Ver en el historial de alertas</a>
            </footer>
          </>
        ) : (
          <Vacio>Seleccione un correo para leerlo.</Vacio>
        )}
      </article>
    </div>
  );
}

function asuntoLimpio(c: Correo): string {
  return c.asunto.replace(/^(\[[^\]]+\])+\s*/, '');
}

function extracto(c: Correo): string {
  const detalle = c.cuerpo.split('\n').find((l) => l.startsWith('Detalle: '));
  return (detalle ?? c.cuerpo).replace('Detalle: ', '').slice(0, 110);
}

function Entregas() {
  const { pulso } = usePanel();
  const [filas, setFilas] = useState<NotificacionPanel[]>([]);
  useEffect(() => {
    api.notificaciones(200).then(setFilas).catch(console.error);
  }, [pulso]);
  const fallidas = filas.filter((f) => f.estado === 'fallida').length;
  return (
    <Tarjeta titulo="Registro de entregas" extra={<small>{filas.length} entregas · {fallidas} fallidas</small>} testid="entregas">
      {filas.length === 0 ? (
        <Vacio>Aún no hay entregas registradas.</Vacio>
      ) : (
        <div className="tabla-envoltura">
          <table className="tabla">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Alerta</th>
                <th>Evento</th>
                <th>Consumidor</th>
                <th>Canal</th>
                <th>Destino</th>
                <th>Resultado</th>
                <th>Intentos</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((n) => (
                <tr key={n.id}>
                  <td className="nowrap">{fechaCorta(n.ts)}</td>
                  <td className="num">#{n.alertaId}</td>
                  <td>{n.evento === 'creada' ? 'Nueva' : 'Resuelta'}</td>
                  <td>{n.consumidor}</td>
                  <td>
                    <Insignia tono="azul">{CANAL[n.canal] ?? n.canal}</Insignia>
                  </td>
                  <td className="texto-largo mono">{n.destino}</td>
                  <td title={n.detalle ?? ''}>
                    <Insignia tono={n.estado === 'entregada' ? 'verde' : 'rojo'}>{n.estado === 'entregada' ? 'Entregada' : 'Fallida'}</Insignia>
                    {n.detalle && <small className="sub">{n.detalle}</small>}
                  </td>
                  <td className="num">{n.intentos}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Tarjeta>
  );
}

const CANAL: Record<string, string> = { websocket: 'Panel', correo: 'Correo', webhook: 'Webhook' };

function Consumidores() {
  const [filas, setFilas] = useState<ConsumidorPanel[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.consumidores().then(setFilas).catch(console.error);
  }, []);
  async function alternar(c: ConsumidorPanel) {
    setError(null);
    try {
      const n = await api.actualizarConsumidor(c.id, { activo: !c.activo });
      setFilas((fs) => fs.map((x) => (x.id === c.id ? n : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Tarjeta titulo="Consumidores de alertas" extra={<small>Quién recibe las alertas y por qué canal</small>}>
      {error && <p className="aviso error">{error}</p>}
      <div className="tabla-envoltura">
        <table className="tabla">
          <thead>
            <tr>
              <th>Consumidor</th>
              <th>Canal</th>
              <th>Destino</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((c) => (
              <tr key={c.id}>
                <td>
                  <strong>{c.nombre}</strong>
                  <small className="sub">{c.id}</small>
                </td>
                <td>
                  <Insignia tono="azul">{CANAL[c.canal] ?? c.canal}</Insignia>
                </td>
                <td className="mono">{c.destino === '*' ? 'Todos los paneles conectados' : c.destino}</td>
                <td>
                  <BotonOperador className={`interruptor ${c.activo ? 'si' : 'no'}`} onClick={() => alternar(c)}>
                    {c.activo ? 'Activo' : 'Inactivo'}
                  </BotonOperador>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Tarjeta>
  );
}
