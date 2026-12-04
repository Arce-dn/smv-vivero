import { createContext, useContext, useState, type FormEvent, type ReactNode } from 'react';
import { api, ErrorApi, type Catalogo, type SesionOperador } from './api';
import type { EstadoPanel } from './logica';

export interface ContextoPanel {
  catalogo: Catalogo;
  estado: EstadoPanel;
  /** Verdadero si hay sesión de operador o el sistema no exige clave. */
  puedeOperar: boolean;
  /** Se incrementa con cada alerta, orden o notificación nueva (las vistas recargan sus listas). */
  pulso: number;
  pedirSesion: () => void;
}

export const Contexto = createContext<ContextoPanel | null>(null);

export function usePanel(): ContextoPanel {
  const c = useContext(Contexto);
  if (!c) throw new Error('Contexto del panel no disponible');
  return c;
}

export function Tarjeta({ titulo, extra, children, className = '', testid }: { titulo?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string; testid?: string }) {
  return (
    <section className={`tarjeta ${className}`} data-testid={testid}>
      {(titulo || extra) && (
        <header className="tarjeta-cab">
          {titulo && <h3>{titulo}</h3>}
          {extra && <div className="tarjeta-extra">{extra}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Insignia({ tono, children, testid }: { tono: 'verde' | 'rojo' | 'ambar' | 'azul' | 'gris'; children: ReactNode; testid?: string }) {
  return (
    <span className={`insignia ${tono}`} data-testid={testid}>
      {children}
    </span>
  );
}

/** Botón que solo se habilita con sesión de operador; sin ella muestra un candado y abre el inicio de sesión. */
export function BotonOperador(
  props: { onClick: () => void; children: ReactNode; className?: string; testid?: string; title?: string; deshabilitado?: boolean },
) {
  const { puedeOperar, pedirSesion } = usePanel();
  return (
    <button
      type="button"
      className={`${props.className ?? ''} ${puedeOperar ? '' : 'bloqueado'}`}
      onClick={puedeOperar ? props.onClick : pedirSesion}
      disabled={props.deshabilitado}
      data-testid={props.testid}
      title={puedeOperar ? props.title : 'Requiere sesión de operador'}
    >
      {!puedeOperar && <Candado />}
      {props.children}
    </button>
  );
}

export function Vacio({ children }: { children: ReactNode }) {
  return <p className="vacio">{children}</p>;
}

/** Ventana de inicio de sesión del operador: nombre (para auditoría) + clave. */
export function InicioSesion({ motivo, alEntrar, alCerrar }: { motivo?: string; alEntrar: (s: SesionOperador) => void; alCerrar: () => void }) {
  const [nombre, setNombre] = useState('');
  const [clave, setClave] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function entrar(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setEnviando(true);
    try {
      alEntrar(await api.iniciarSesion(nombre, clave));
    } catch (err) {
      setError(err instanceof ErrorApi ? err.message : 'No se pudo conectar con el servidor.');
      setClave('');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="velo" role="dialog" aria-modal="true" aria-labelledby="titulo-sesion" onClick={alCerrar}>
      <form className="modal" onSubmit={entrar} onClick={(e) => e.stopPropagation()} data-testid="sesion-form">
        <h2 id="titulo-sesion">Sesión de operador</h2>
        <p className="modal-sub">
          {motivo ?? 'Las acciones que modifican el sistema (umbrales, actuadores, parada) requieren identificarse. Cada acción queda en la bitácora con su nombre.'}
        </p>
        <label>
          Nombre
          <input value={nombre} onChange={(e) => setNombre(e.target.value)} autoFocus autoComplete="username" data-testid="sesion-nombre" />
        </label>
        <label>
          Clave de operador
          <input type="password" value={clave} onChange={(e) => setClave(e.target.value)} autoComplete="current-password" data-testid="sesion-clave" />
        </label>
        {error && (
          <p className="aviso error" role="alert" data-testid="sesion-error">
            {error}
          </p>
        )}
        <div className="modal-acciones">
          <button type="button" className="secundario" onClick={alCerrar}>
            Cancelar
          </button>
          <button type="submit" disabled={enviando || !nombre.trim() || !clave} data-testid="sesion-entrar">
            {enviando ? 'Verificando…' : 'Iniciar sesión'}
          </button>
        </div>
        <p className="modal-nota">La sesión vence a las 8 horas o al cerrar la pestaña. Tras 5 claves incorrectas el acceso se bloquea 5 minutos.</p>
      </form>
    </div>
  );
}

export function Candado() {
  return (
    <svg className="candado" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}
