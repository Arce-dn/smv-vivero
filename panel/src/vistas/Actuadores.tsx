import { useEffect, useState } from 'react';
import { api, type ReglaPanel } from '../api';
import { BotonOperador, Insignia, Tarjeta, usePanel, Vacio } from '../comun';
import { ETIQUETA_COMANDO, ETIQUETA_ORIGEN, fechaCorta, NOMBRE_ACTUADOR, type ComandoPanel } from '../logica';
import { ControlActuador } from './Resumen';

/** Actuadores con sus interlocks, reglas de acción y registro completo de órdenes (HU-07, HU-08). */
export function VistaActuadores() {
  const { estado, catalogo, pulso } = usePanel();
  const [reglas, setReglas] = useState<ReglaPanel[]>([]);
  const [comandos, setComandos] = useState<ComandoPanel[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.reglas().then(setReglas).catch(console.error);
    api.comandos(50).then(setComandos).catch(console.error);
  }, [pulso]);

  const actuadores = Object.values(estado.actuadores).sort((a, b) => a.id.localeCompare(b.id));
  const nombreVar = (c: string) => catalogo.variables.find((v) => v.codigo === c)?.nombre ?? c;

  async function cambiarRegla(r: ReglaPanel, datos: Partial<Pick<ReglaPanel, 'activa' | 'duracionS'>>) {
    setError(null);
    try {
      const nueva = await api.actualizarRegla(r.id, datos);
      setReglas((rs) => rs.map((x) => (x.id === r.id ? nueva : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="pila">
      <Tarjeta titulo="Actuadores" testid="vista-actuadores">
        <div className="tabla-envoltura">
          <table className="tabla">
            <thead>
              <tr>
                <th>Actuador</th>
                <th>Zona</th>
                <th>Límites de seguridad</th>
                <th>Último cambio</th>
                <th>Estado, modo y control manual</th>
              </tr>
            </thead>
            <tbody>
              {actuadores.map((a) => (
                <tr key={a.id}>
                  <td>
                    <strong>{NOMBRE_ACTUADOR[a.tipo]}</strong>
                    <small className="sub">{a.id}</small>
                  </td>
                  <td>{a.zona}</td>
                  <td className="limites">
                    Máx. {a.duracionMaxS} s · espera {a.esperaMinS} s · {a.maxActivacionesHora}/h
                  </td>
                  <td className="nowrap">{a.ultimoCambio ? fechaCorta(a.ultimoCambio) : '—'}</td>
                  <td>
                    <ControlActuador a={a} compacto />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Tarjeta>

      <Tarjeta titulo="Reglas de acción" extra={<small>Qué hace el sistema ante cada alerta</small>}>
        {error && <p className="aviso error">{error}</p>}
        <div className="tabla-envoltura">
          <table className="tabla">
            <thead>
              <tr>
                <th>Regla</th>
                <th>Condición</th>
                <th>Acción</th>
                <th>Al normalizarse</th>
                <th>Activa</th>
              </tr>
            </thead>
            <tbody>
              {reglas.map((r) => (
                <tr key={r.id}>
                  <td>
                    <strong>{r.id}</strong>
                  </td>
                  <td>
                    Zona {r.zona}: {nombreVar(r.variable)} {r.condicion === 'bajo' ? 'por debajo del mínimo' : 'por encima del máximo'}
                  </td>
                  <td>
                    Encender {r.actuador} por{' '}
                    <DuracionEditable valor={r.duracionS} alGuardar={(d) => cambiarRegla(r, { duracionS: d })} />
                  </td>
                  <td>{r.apagarAlNormalizar ? 'Se apaga' : 'Completa su duración'}</td>
                  <td>
                    <BotonOperador className={`interruptor ${r.activa ? 'si' : 'no'}`} onClick={() => cambiarRegla(r, { activa: !r.activa })}>
                      {r.activa ? 'Activa' : 'Inactiva'}
                    </BotonOperador>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Tarjeta>

      <Tarjeta titulo="Registro de órdenes" extra={<small>Últimas 50 · rechazos con su motivo</small>}>
        {comandos.length === 0 ? (
          <Vacio>Sin órdenes todavía.</Vacio>
        ) : (
          <div className="tabla-envoltura">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Emitida</th>
                  <th>Actuador</th>
                  <th>Orden</th>
                  <th>Origen</th>
                  <th>Resultado</th>
                  <th>Motivo / observación</th>
                </tr>
              </thead>
              <tbody>
                {comandos.map((c) => (
                  <tr key={c.cmdId}>
                    <td className="nowrap">{fechaCorta(c.tsEmision)}</td>
                    <td>{c.actuador}</td>
                    <td className="nowrap">
                      {c.accion}
                      {c.duracionS ? ` ${c.duracionS} s` : ''}
                    </td>
                    <td>
                      {ETIQUETA_ORIGEN[c.origen]}
                      {c.operador && <small className="sub">{c.operador}</small>}
                    </td>
                    <td>
                      <Insignia tono={c.estado === 'confirmado' ? 'verde' : c.estado === 'rechazado' || c.estado === 'fallido' ? 'rojo' : 'ambar'}>
                        {ETIQUETA_COMANDO[c.estado]}
                      </Insignia>
                    </td>
                    <td className="texto-largo">{c.motivo ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Tarjeta>
    </div>
  );
}

function DuracionEditable({ valor, alGuardar }: { valor: number; alGuardar: (d: number) => void }) {
  const { puedeOperar } = usePanel();
  const [texto, setTexto] = useState(String(valor));
  useEffect(() => setTexto(String(valor)), [valor]);
  if (!puedeOperar) return <strong>{valor} s</strong>;
  const cambiado = texto !== String(valor);
  return (
    <span className="duracion-editable">
      <input inputMode="numeric" value={texto} onChange={(e) => setTexto(e.target.value)} aria-label="Duración de la regla en segundos" /> s
      {cambiado && (
        <button type="button" className="secundario" onClick={() => alGuardar(Number(texto))}>
          Guardar
        </button>
      )}
    </span>
  );
}
