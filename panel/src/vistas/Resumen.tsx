import { useState } from 'react';
import { api } from '../api';
import { BotonOperador, Insignia, Tarjeta, usePanel, Vacio } from '../comun';
import {
  alertasOrdenadas,
  clave,
  ETIQUETA_COMANDO,
  ETIQUETA_ESTADO,
  ETIQUETA_ORIGEN,
  haceCuanto,
  NOMBRE_ACTUADOR,
  validarDuracion,
  type ActuadorPanel,
} from '../logica';

/** Vista principal: una tarjeta por zona con variables y actuadores, y a la derecha alertas y órdenes recientes. */
export function VistaResumen() {
  const { catalogo, estado } = usePanel();
  return (
    <div className="rejilla-resumen">
      <section className="zonas" aria-label="Estado por zona">
        {catalogo.zonas.map((z) => (
          <TarjetaZona key={z} zona={z} />
        ))}
      </section>
      <aside className="lateral">
        <PanelAlertas />
        <Tarjeta titulo="Órdenes recientes" extra={<a href="#/actuadores">Ver todas</a>} testid="comandos">
          <ul className="lista-ordenes">
            {estado.comandos.slice(0, 6).map((c) => (
              <li key={c.cmdId} title={c.motivo ?? ''}>
                <span className={`res ${c.estado}`}>{ETIQUETA_COMANDO[c.estado]}</span>
                <span className="orden-texto">
                  <strong>{c.actuador}</strong> {c.accion}
                  {c.duracionS ? ` ${c.duracionS} s` : ''} · {ETIQUETA_ORIGEN[c.origen]}
                  {c.operador ? ` (${c.operador})` : ''}
                </span>
                <span className="cuando">{haceCuanto(c.tsEmision)}</span>
              </li>
            ))}
          </ul>
          {estado.comandos.length === 0 && <Vacio>Sin órdenes todavía.</Vacio>}
        </Tarjeta>
      </aside>
    </div>
  );
}

function TarjetaZona({ zona }: { zona: string }) {
  const { catalogo, estado } = usePanel();
  const nodo = estado.nodos[`nodo-${zona}`];
  const actuadores = Object.values(estado.actuadores)
    .filter((a) => a.zona === zona)
    .sort((a, b) => a.tipo.localeCompare(b.tipo));
  const alertas = Object.values(estado.alertas).filter((a) => a.zona === zona);
  return (
    <article className={`zona ${alertas.length ? 'con-alerta' : ''}`} data-testid={`zona-${zona}`}>
      <div className="zona-cab">
        <h2>Zona {zona}</h2>
        <div className="zona-insignias">
          {alertas.length > 0 && <Insignia tono="rojo">{alertas.length} alerta{alertas.length > 1 ? 's' : ''}</Insignia>}
          {nodo && (
            <span className={`nodo ${nodo.estado}`} data-testid={`nodo-${zona}`}>
              {nodo.estado === 'online' ? 'Nodo en línea' : 'Nodo desconectado'}
            </span>
          )}
        </div>
      </div>
      <ul className="variables">
        {catalogo.variables.map((v) => {
          const l = estado.lecturas[clave(zona, v.codigo)];
          const u = estado.umbrales[clave(zona, v.codigo)];
          const pos = l && u ? Math.min(100, Math.max(0, ((l.valor - v.min) / (v.max - v.min)) * 100)) : null;
          return (
            <li key={v.codigo} data-testid={`var-${zona}-${v.codigo}`}>
              <span className="nombre">{v.nombre}</span>
              <span className="valor" data-testid={`valor-${zona}-${v.codigo}`}>
                {l ? l.valor.toFixed(1) : '—'}
                <small>{v.unidad}</small>
              </span>
              <span className={`estado ${l?.estado ?? 'sin_dato'}`} data-testid={`estado-${zona}-${v.codigo}`}>
                {l ? ETIQUETA_ESTADO[l.estado] : 'Sin datos'}
              </span>
              {u && pos !== null && (
                <span className="regla-umbral" aria-hidden="true">
                  <span
                    className="banda"
                    style={{
                      left: `${((u.minimo - v.min) / (v.max - v.min)) * 100}%`,
                      width: `${((u.maximo - u.minimo) / (v.max - v.min)) * 100}%`,
                    }}
                  />
                  <span className={`marca-valor ${l?.estado}`} style={{ left: `${pos}%` }} />
                </span>
              )}
              <span className="detalle">
                {u ? `Umbral ${u.minimo}–${u.maximo} ${v.unidad}` : 'Sin umbral'}
                {l ? ` · ${haceCuanto(l.tsDispositivo)}` : ''}
              </span>
            </li>
          );
        })}
      </ul>
      {actuadores.length > 0 && (
        <div className="actuadores">
          {actuadores.map((a) => (
            <ControlActuador key={a.id} a={a} />
          ))}
        </div>
      )}
    </article>
  );
}

export function ControlActuador({ a, compacto = false }: { a: ActuadorPanel; compacto?: boolean }) {
  const { estado } = usePanel();
  const [duracion, setDuracion] = useState(a.tipo === 'riego' ? '60' : '300');
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  const ultimo = estado.comandos.find((c) => c.actuador === a.id);
  const manual = a.modo === 'manual';

  async function cambiarModo() {
    setAviso(null);
    try {
      await api.cambiarModo(a.id, manual ? 'automatico' : 'manual');
    } catch (e) {
      setAviso({ tipo: 'error', texto: (e as Error).message });
    }
  }

  async function ordenar(accion: 'ON' | 'OFF') {
    if (accion === 'ON') {
      const error = validarDuracion(duracion, a.duracionMaxS);
      if (error) return setAviso({ tipo: 'error', texto: error });
    }
    try {
      const c = await api.ordenar(a.id, accion, accion === 'ON' ? Number(duracion) : undefined);
      setAviso({ tipo: 'ok', texto: `Orden ${accion} ${ETIQUETA_COMANDO[c.estado].toLowerCase()}.` });
    } catch (e) {
      setAviso({ tipo: 'error', texto: (e as Error).message });
    }
  }

  return (
    <div className="actuador" data-testid={`act-${a.id}`}>
      <div className="act-fila">
        {!compacto && <span className="act-nombre">{NOMBRE_ACTUADOR[a.tipo]}</span>}
        <span className={`act-estado ${a.estado}`} data-testid={`act-estado-${a.id}`}>
          {a.estado === 'desconocido' ? '¿?' : a.estado === 'ON' ? 'Encendido' : 'Apagado'}
        </span>
        <BotonOperador className={`modo ${a.modo}`} onClick={cambiarModo} testid={`act-modo-${a.id}`} title="Alternar entre control automático y manual">
          {manual ? 'Manual' : 'Automático'}
        </BotonOperador>
      </div>
      {manual && (
        <div className="act-fila manual">
          <input
            inputMode="numeric"
            value={duracion}
            onChange={(e) => setDuracion(e.target.value)}
            aria-label={`Duración en segundos para ${a.nombre}`}
            data-testid={`act-duracion-${a.id}`}
          />
          <span className="unidad">s (máx. {a.duracionMaxS})</span>
          <BotonOperador className="encender" onClick={() => ordenar('ON')} testid={`act-on-${a.id}`}>
            Encender
          </BotonOperador>
          <BotonOperador className="apagar" onClick={() => ordenar('OFF')} testid={`act-off-${a.id}`}>
            Apagar
          </BotonOperador>
        </div>
      )}
      {aviso ? (
        <p className={`aviso ${aviso.tipo}`} data-testid={`act-msg-${a.id}`}>
          {aviso.texto}
        </p>
      ) : (
        ultimo &&
        !compacto && (
          <p className={`aviso ${ultimo.estado === 'rechazado' ? 'error' : 'tenue'}`}>
            Última orden: {ultimo.accion} {ETIQUETA_ORIGEN[ultimo.origen].toLowerCase()} · {ETIQUETA_COMANDO[ultimo.estado].toLowerCase()}
            {ultimo.estado === 'rechazado' && ultimo.motivo ? ` — ${ultimo.motivo}` : ''}
          </p>
        )
      )}
    </div>
  );
}

function PanelAlertas() {
  const { estado } = usePanel();
  const alertas = alertasOrdenadas(estado);
  const [error, setError] = useState<string | null>(null);
  async function reconocer(id: number) {
    setError(null);
    try {
      await api.reconocerAlerta(id);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Tarjeta
      className="alertas"
      testid="alertas"
      titulo={
        <>
          Alertas abiertas {alertas.length > 0 && <span className="contador">{alertas.length}</span>}
        </>
      }
      extra={<a href="#/alertas">Historial</a>}
    >
      {alertas.length === 0 && <Vacio>Sin alertas: todas las variables dentro de umbral.</Vacio>}
      <ul>
        {alertas.map((a) => (
          <li key={a.id} className={`alerta ${a.severidad} ${a.estado}`} data-testid={`alerta-${a.id}`}>
            <div className="alerta-cab">
              <span className="sev">{a.severidad === 'critica' ? 'Crítica' : 'Advertencia'}</span>
              <span className="cuando">{haceCuanto(a.tsCreacion)}</span>
            </div>
            <p>{a.mensaje}</p>
            {a.estado === 'activa' ? (
              <BotonOperador className="secundario" onClick={() => reconocer(a.id)} testid={`reconocer-${a.id}`}>
                Reconocer
              </BotonOperador>
            ) : (
              <span className="reconocida">
                Reconocida {a.reconocidaPor ? `por ${a.reconocidaPor} ` : ''}
                {a.tsReconocida ? haceCuanto(a.tsReconocida) : ''}
              </span>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="aviso error">{error}</p>}
    </Tarjeta>
  );
}
