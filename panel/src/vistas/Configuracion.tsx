import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { BotonOperador, Tarjeta, usePanel } from '../comun';
import { clave, ETIQUETA_ESTADO, fechaCorta, validarUmbral, type LecturaPanel } from '../logica';

/** Umbrales de todas las zonas, formulario de edición e historial de lecturas (HU-02, HU-04). */
export function VistaConfiguracion() {
  const { catalogo } = usePanel();
  const [seleccion, setSeleccion] = useState<{ zona: string; variable: string }>({ zona: catalogo.zonas[0], variable: catalogo.variables[0].codigo });
  return (
    <div className="rejilla-config">
      <MatrizUmbrales alElegir={(zona, variable) => setSeleccion({ zona, variable })} seleccion={seleccion} />
      <div className="pila">
        <FormularioUmbral seleccion={seleccion} alCambiar={setSeleccion} />
        <Historial seleccion={seleccion} alCambiar={setSeleccion} />
      </div>
    </div>
  );
}

function MatrizUmbrales({ alElegir, seleccion }: { alElegir: (z: string, v: string) => void; seleccion: { zona: string; variable: string } }) {
  const { catalogo, estado } = usePanel();
  return (
    <Tarjeta titulo="Umbrales por zona y variable" extra={<small>Pulse una celda para editarla</small>} testid="matriz-umbrales">
      <div className="tabla-envoltura">
        <table className="tabla matriz">
          <thead>
            <tr>
              <th>Variable</th>
              {catalogo.zonas.map((z) => (
                <th key={z}>Zona {z}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {catalogo.variables.map((v) => (
              <tr key={v.codigo}>
                <td>
                  <strong>{v.nombre}</strong>
                  <small className="sub">{v.unidad}</small>
                </td>
                {catalogo.zonas.map((z) => {
                  const u = estado.umbrales[clave(z, v.codigo)];
                  const l = estado.lecturas[clave(z, v.codigo)];
                  const sel = seleccion.zona === z && seleccion.variable === v.codigo;
                  return (
                    <td key={z}>
                      <button type="button" className={`celda-umbral ${sel ? 'seleccionada' : ''}`} onClick={() => alElegir(z, v.codigo)}>
                        <span className="rango">{u ? `${u.minimo} – ${u.maximo}` : 'Sin umbral'}</span>
                        <small>
                          {u?.histeresis !== undefined ? `h ${u.histeresis}` : ''}
                          {l ? ` · ahora ${l.valor.toFixed(1)} (${ETIQUETA_ESTADO[l.estado].toLowerCase()})` : ''}
                        </small>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Tarjeta>
  );
}

type Sel = { zona: string; variable: string };

function FormularioUmbral({ seleccion, alCambiar }: { seleccion: Sel; alCambiar: (s: Sel) => void }) {
  const { catalogo, estado } = usePanel();
  const { zona, variable } = seleccion;
  const [minimo, setMinimo] = useState('');
  const [maximo, setMaximo] = useState('');
  const [histeresis, setHisteresis] = useState('');
  const [mensaje, setMensaje] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);

  const umbralActual = estado.umbrales[clave(zona, variable)];
  useEffect(() => {
    setMinimo(umbralActual ? String(umbralActual.minimo) : '');
    setMaximo(umbralActual ? String(umbralActual.maximo) : '');
    setHisteresis(umbralActual?.histeresis !== undefined ? String(umbralActual.histeresis) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zona, variable, umbralActual?.actualizado]);
  useEffect(() => setMensaje(null), [zona, variable]);

  const def = catalogo.variables.find((v) => v.codigo === variable);

  async function guardar(e?: FormEvent) {
    e?.preventDefault();
    const error = validarUmbral(minimo, maximo, histeresis);
    if (error) return setMensaje({ tipo: 'error', texto: error });
    try {
      await api.guardarUmbral(zona, variable, Number(minimo), Number(maximo), histeresis.trim() === '' ? undefined : Number(histeresis));
      setMensaje({ tipo: 'ok', texto: `Umbral guardado para zona ${zona}.` });
    } catch (err) {
      setMensaje({ tipo: 'error', texto: (err as Error).message });
    }
  }

  return (
    <Tarjeta titulo="Configurar umbral">
      <form onSubmit={guardar} data-testid="form-umbral">
        <div className="fila">
          <label>
            Zona
            <select value={zona} onChange={(e) => alCambiar({ zona: e.target.value, variable })} data-testid="umbral-zona">
              {catalogo.zonas.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </label>
          <label>
            Variable
            <select value={variable} onChange={(e) => alCambiar({ zona, variable: e.target.value })} data-testid="umbral-variable">
              {catalogo.variables.map((v) => (
                <option key={v.codigo} value={v.codigo}>
                  {v.nombre}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="fila tres">
          <label>
            Mínimo ({def?.unidad})
            <input inputMode="decimal" value={minimo} onChange={(e) => setMinimo(e.target.value)} data-testid="umbral-min" />
          </label>
          <label>
            Máximo ({def?.unidad})
            <input inputMode="decimal" value={maximo} onChange={(e) => setMaximo(e.target.value)} data-testid="umbral-max" />
          </label>
          <label title="Banda para rearmar la alerta y evitar avisos intermitentes">
            Histéresis
            <input inputMode="decimal" value={histeresis} onChange={(e) => setHisteresis(e.target.value)} placeholder="auto" data-testid="umbral-hist" />
          </label>
        </div>
        <p className="ayuda">
          Rango físico válido: {def?.min} a {def?.max} {def?.unidad}. La alerta se cierra cuando el valor vuelve a [mínimo + h, máximo − h].
          {umbralActual && ` Última modificación: ${fechaCorta(umbralActual.actualizado)}.`}
        </p>
        <BotonOperador className="primario ancho" onClick={() => void guardar()} testid="umbral-guardar">
          Guardar umbral
        </BotonOperador>
        {mensaje && (
          <p className={`aviso ${mensaje.tipo}`} role="status" data-testid="umbral-mensaje">
            {mensaje.texto}
          </p>
        )}
      </form>
    </Tarjeta>
  );
}

function Historial({ seleccion, alCambiar }: { seleccion: Sel; alCambiar: (s: Sel) => void }) {
  const { catalogo, estado } = usePanel();
  const { zona, variable } = seleccion;
  const [filas, setFilas] = useState<LecturaPanel[]>([]);
  const ultima = estado.lecturas[clave(zona, variable)];

  useEffect(() => {
    api.historial(zona, variable, 12).then(setFilas).catch(console.error);
  }, [zona, variable, ultima?.seq]);

  return (
    <Tarjeta titulo={`Historial reciente · Zona ${zona}`} testid="historial">
      <div className="fila">
        <select value={zona} onChange={(e) => alCambiar({ zona: e.target.value, variable })} aria-label="Zona del historial">
          {catalogo.zonas.map((z) => (
            <option key={z}>{z}</option>
          ))}
        </select>
        <select value={variable} onChange={(e) => alCambiar({ zona, variable: e.target.value })} aria-label="Variable del historial">
          {catalogo.variables.map((v) => (
            <option key={v.codigo} value={v.codigo}>
              {v.nombre}
            </option>
          ))}
        </select>
      </div>
      <table className="tabla compacta">
        <thead>
          <tr>
            <th>Hora</th>
            <th>Valor</th>
            <th>Dispositivo</th>
            <th>Seq</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={`${f.dispositivo}-${f.seq}-${f.tsDispositivo}`}>
              <td>{new Date(f.tsDispositivo).toLocaleTimeString()}</td>
              <td>
                {f.valor.toFixed(1)} {f.unidad}
              </td>
              <td>{f.dispositivo}</td>
              <td className="num">{f.seq}</td>
            </tr>
          ))}
          {filas.length === 0 && (
            <tr>
              <td colSpan={4}>Sin lecturas todavía.</td>
            </tr>
          )}
        </tbody>
      </table>
    </Tarjeta>
  );
}
