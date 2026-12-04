import { useCallback, useEffect, useMemo, useState } from 'react';
import { alRechazarSesion, api, conectarEnVivo, sesionGuardada, type Catalogo, type Salud, type SesionOperador } from './api';
import { Contexto, InicioSesion } from './comun';
import { aplicarMensaje, estadoInicial, estadoVacio, indicadores, tiempoRestante, type EstadoPanel } from './logica';
import { VistaActuadores } from './vistas/Actuadores';
import { VistaAlertas } from './vistas/Alertas';
import { VistaAuditoria } from './vistas/Auditoria';
import { VistaBuzon } from './vistas/Buzon';
import { VistaConfiguracion } from './vistas/Configuracion';
import { VistaResumen } from './vistas/Resumen';

const VISTAS = [
  { id: 'resumen', nombre: 'Resumen' },
  { id: 'alertas', nombre: 'Alertas' },
  { id: 'actuadores', nombre: 'Actuadores y reglas' },
  { id: 'buzon', nombre: 'Buzón y notificaciones' },
  { id: 'configuracion', nombre: 'Umbrales e historial' },
  { id: 'auditoria', nombre: 'Auditoría' },
] as const;
type IdVista = (typeof VISTAS)[number]['id'];

const vistaDeHash = (): IdVista => {
  const h = location.hash.replace(/^#\/?/, '');
  return (VISTAS.find((v) => v.id === h)?.id ?? 'resumen') as IdVista;
};

export function App() {
  const [catalogo, setCatalogo] = useState<Catalogo | null>(null);
  const [estado, setEstado] = useState<EstadoPanel>(estadoVacio());
  const [conectado, setConectado] = useState(false);
  const [salud, setSalud] = useState<Salud | null>(null);
  const [requiereClave, setRequiereClave] = useState(false);
  const [sesion, setSesion] = useState<SesionOperador | null>(sesionGuardada());
  const [login, setLogin] = useState<{ motivo?: string } | null>(null);
  const [vista, setVista] = useState<IdVista>(vistaDeHash());
  const [pulso, setPulso] = useState(0);
  const [, setTic] = useState(0);

  const sincronizar = useCallback(async () => {
    const [e, comandos] = await Promise.all([api.estado(), api.comandos()]);
    setEstado(estadoInicial({ ...e, comandos }));
    setPulso((p) => p + 1);
  }, []);

  useEffect(() => {
    api.catalogo().then(setCatalogo).catch(console.error);
    api.sesion().then((s) => {
      setRequiereClave(s.requiereClave);
      if (s.requiereClave && !s.sesion) setSesion(null); // token guardado pero ya no válido en el servidor
    }).catch(console.error);
    const cerrar = conectarEnVivo(
      (m) => {
        setEstado((e) => aplicarMensaje(e, m));
        if (m.tipo === 'alerta' || m.tipo === 'comando' || m.tipo === 'notificacion' || m.tipo === 'umbral') setPulso((p) => p + 1);
      },
      (c) => {
        setConectado(c);
        if (c) sincronizar().catch(console.error); // re-sincroniza tras (re)conectar
      },
    );
    const leerSalud = () => api.salud().then(setSalud).catch(() => setSalud(null));
    leerSalud();
    const relojSalud = setInterval(leerSalud, 10_000);
    const reloj = setInterval(() => setTic((t) => t + 1), 1000);
    const quitar401 = alRechazarSesion(() => {
      setSesion(null);
      setLogin({ motivo: 'Su sesión de operador venció o no es válida. Inicie sesión de nuevo para continuar.' });
    });
    const alHash = () => setVista(vistaDeHash());
    window.addEventListener('hashchange', alHash);
    return () => {
      cerrar();
      clearInterval(relojSalud);
      clearInterval(reloj);
      quitar401();
      window.removeEventListener('hashchange', alHash);
    };
  }, [sincronizar]);

  // Cierra la sesión local al vencer.
  useEffect(() => {
    if (!sesion) return;
    const ms = Date.parse(sesion.expira) - Date.now();
    const t = setTimeout(() => {
      setSesion(null);
      setLogin({ motivo: 'Su sesión de operador venció. Inicie sesión de nuevo para continuar.' });
    }, Math.max(0, ms));
    return () => clearTimeout(t);
  }, [sesion]);

  const puedeOperar = !requiereClave || Boolean(sesion);
  const contexto = useMemo(
    () => (catalogo ? { catalogo, estado, puedeOperar, pulso, pedirSesion: () => setLogin({}) } : null),
    [catalogo, estado, puedeOperar, pulso],
  );

  if (!catalogo || !contexto) return <p className="cargando">Cargando…</p>;
  const k = indicadores(estado, catalogo.zonas);

  async function cerrarSesion() {
    await api.cerrarSesion().catch(() => undefined);
    setSesion(null);
  }

  async function alternarParada() {
    if (!puedeOperar) return setLogin({});
    if (!estado.parada && !window.confirm('¿Activar la parada de emergencia? Se apagarán todos los actuadores.')) return;
    try {
      await api.parada(!estado.parada);
    } catch (e) {
      window.alert((e as Error).message);
    }
  }

  return (
    <Contexto.Provider value={contexto}>
      <div className="aplicacion">
        <header className="barra">
          <div className="marca">
            <span className="logo" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22">
                <path d="M12 21c-4-3-7-6.5-7-10.5A7 7 0 0 1 12 3a7 7 0 0 1 7 7.5C19 14.5 16 18 12 21z" fill="#8fd19e" />
                <path d="M12 20V9M12 13l-3-2M12 11l3-2" stroke="#1f4d33" strokeWidth="1.6" fill="none" strokeLinecap="round" />
              </svg>
            </span>
            <div>
              <h1>SMV · Vivero</h1>
              <p>Monitoreo y control · Release 2</p>
            </div>
          </div>
          <div className="barra-acciones">
            <span className={`conexion ${conectado ? 'si' : 'no'}`} data-testid="conexion">
              {conectado ? 'En vivo' : 'Reconectando…'}
            </span>
            {requiereClave ? (
              sesion ? (
                <div className="operador" data-testid="operador">
                  <span className="operador-punto" aria-hidden="true" />
                  <span>
                    <strong data-testid="operador-nombre">{sesion.nombre}</strong>
                    <small>Operador · vence en {tiempoRestante(sesion.expira)}</small>
                  </span>
                  <button type="button" className="enlace" onClick={cerrarSesion} data-testid="cerrar-sesion">
                    Cerrar sesión
                  </button>
                </div>
              ) : (
                <div className="operador consulta">
                  <span>
                    <strong>Modo consulta</strong>
                    <small>Solo lectura</small>
                  </span>
                  <button type="button" className="claro" onClick={() => setLogin({})} data-testid="iniciar-sesion">
                    Iniciar sesión
                  </button>
                </div>
              )
            ) : (
              <div className="operador abierto" title="No hay clave de operador configurada (TOKEN_OPERADOR)">
                <span>
                  <strong>Acceso abierto</strong>
                  <small>Sin clave de operador</small>
                </span>
              </div>
            )}
            <button type="button" className={`parada ${estado.parada ? 'activa' : ''}`} onClick={alternarParada} data-testid="parada">
              {estado.parada ? 'Liberar parada' : 'Parada de emergencia'}
            </button>
          </div>
        </header>

        <nav className="pestanas" aria-label="Secciones">
          {VISTAS.map((v) => (
            <a
              key={v.id}
              href={`#/${v.id}`}
              className={vista === v.id ? 'activa' : ''}
              aria-current={vista === v.id ? 'page' : undefined}
              data-testid={`nav-${v.id}`}
            >
              {v.nombre}
              {v.id === 'alertas' && k.alertasAbiertas > 0 && <span className="contador">{k.alertasAbiertas}</span>}
            </a>
          ))}
        </nav>

        {estado.parada && (
          <div className="banda-parada" role="alert" data-testid="banda-parada">
            Parada de emergencia activa: todos los actuadores están apagados y no se permiten encendidos.
          </div>
        )}

        <section className="indicadores" aria-label="Indicadores">
          <Indicador titulo="Zonas en línea" valor={`${k.zonasEnLinea} / ${k.zonas}`} tono={k.zonasEnLinea === k.zonas ? 'verde' : 'rojo'} />
          <Indicador
            titulo="Alertas abiertas"
            valor={String(k.alertasAbiertas)}
            detalle={k.alertasAbiertas ? `${k.alertasCriticas} críticas · ${k.sinReconocer} sin reconocer` : 'Todo en rango'}
            tono={k.alertasCriticas ? 'rojo' : k.alertasAbiertas ? 'ambar' : 'verde'}
            testid="ind-alertas"
          />
          <Indicador
            titulo="Actuadores encendidos"
            valor={`${k.actuadoresEncendidos} / ${k.actuadores}`}
            detalle={k.enManual ? `${k.enManual} en modo manual` : 'Todos en automático'}
            tono={k.actuadoresEncendidos ? 'azul' : 'gris'}
          />
          <Indicador
            titulo="Lecturas almacenadas"
            valor={salud ? salud.lecturasAlmacenadas.toLocaleString('es-SV') : '—'}
            detalle={salud ? `${salud.ingesta.duplicadas} duplicadas descartadas` : ''}
            tono="gris"
          />
          <Indicador
            titulo="Broker MQTT"
            valor={salud ? (salud.broker === 'conectado' ? 'Conectado' : 'Desconectado') : '—'}
            tono={salud?.broker === 'conectado' ? 'verde' : 'rojo'}
          />
        </section>

        <main className="contenido-vista">
          {vista === 'resumen' && <VistaResumen />}
          {vista === 'alertas' && <VistaAlertas />}
          {vista === 'actuadores' && <VistaActuadores />}
          {vista === 'buzon' && <VistaBuzon />}
          {vista === 'configuracion' && <VistaConfiguracion />}
          {vista === 'auditoria' && <VistaAuditoria requiereClave={requiereClave} />}
        </main>

        <footer className="pie">
          SMV · Proyecto 2 · IGF115 · {requiereClave ? 'Acceso protegido por sesión de operador' : 'Acceso abierto'}
          {salud ? ` · v${salud.version}` : ''}
        </footer>

        {login && (
          <InicioSesion
            motivo={login.motivo}
            alEntrar={(s) => {
              setSesion(s);
              setLogin(null);
            }}
            alCerrar={() => setLogin(null)}
          />
        )}
      </div>
    </Contexto.Provider>
  );
}

function Indicador({ titulo, valor, detalle, tono, testid }: { titulo: string; valor: string; detalle?: string; tono: string; testid?: string }) {
  return (
    <div className={`indicador ${tono}`} data-testid={testid}>
      <span className="ind-titulo">{titulo}</span>
      <span className="ind-valor">{valor}</span>
      {detalle && <span className="ind-detalle">{detalle}</span>}
    </div>
  );
}
