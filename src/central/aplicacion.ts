import type { BusMensajes } from '../compartido/bus.js';
import { ServidorApi } from './api/servidor.js';
import { GestorSesiones } from './api/sesiones.js';
import { ControlAutomatico } from './control/controlAutomatico.js';
import { ServicioControl } from './control/servicioControl.js';
import { MonitorNodos } from './disponibilidad/monitorNodos.js';
import { BusEventos } from './eventos.js';
import { ReceptorIdempotente } from './ingesta/receptorIdempotente.js';
import { ServicioIngesta } from './ingesta/servicioIngesta.js';
import { ValidadorLecturas } from './ingesta/validador.js';
import {
  CanalCorreoSimulado,
  CanalWebhook,
  CanalWebSocket,
  type CanalNotificacion,
} from './notificaciones/canales.js';
import { ServicioNotificaciones } from './notificaciones/servicioNotificaciones.js';
import type { Catalogo, Repositorios } from './persistencia/repositorios.js';
import { MotorReglas } from './reglas/motorReglas.js';
import { ServicioUmbrales } from './umbrales/servicioUmbrales.js';

export interface ConfiguracionApp {
  bus: BusMensajes;
  repos: Repositorios;
  catalogo: Catalogo;
  dirPanel?: string;
  dirBuzon?: string;
  /** Clave del operador para las operaciones que modifican el sistema (C8). Sin clave: acceso abierto. */
  tokenOperador?: string;
  /** Canales adicionales (punto de extensión ASR-6). */
  canalesExtra?: CanalNotificacion[];
  reloj?: () => Date;
  opcionesControl?: { confirmacionMs?: number; margenVigilanciaS?: number };
  opcionesNotificacion?: { reintentos?: number; esperaBaseMs?: number };
  opcionesSesion?: { duracionMin?: number; maxIntentos?: number; ventanaMin?: number; bloqueoMin?: number };
}

/**
 * Ensambla los módulos del servicio central (monolito modular, decisión D3).
 * Flujo (tuberías y filtros sobre eventos):
 *   MQTT → ingesta → persistencia → motor de reglas → alertas → notificaciones
 *                                                   ↘ control automático → interlocks → MQTT
 */
export async function crearAplicacion(c: ConfiguracionApp) {
  const reloj = c.reloj ?? (() => new Date());
  const r = c.repos;
  const eventos = new BusEventos();

  const umbrales = new ServicioUmbrales(r.umbrales, c.catalogo, eventos, reloj);
  const motor = new MotorReglas(umbrales, r.alertas, eventos, reloj);
  const control = new ServicioControl(
    c.bus,
    r.actuadores,
    r.comandos,
    r.parametros,
    eventos,
    reloj,
    c.opcionesControl,
  );
  const automatico = new ControlAutomatico(r.reglasAccion, control, motor, eventos);
  const ingesta = new ServicioIngesta(
    c.bus,
    new ValidadorLecturas(() => c.catalogo.variables(), () => c.catalogo.zonas()),
    new ReceptorIdempotente(r.lecturas),
    umbrales,
    eventos,
    reloj,
  );
  const monitor = new MonitorNodos(c.bus, motor, eventos, reloj);

  // La API se crea antes que las notificaciones porque el canal WebSocket difunde por ella.
  let api!: ServidorApi;
  const correo = new CanalCorreoSimulado(c.dirBuzon);
  await correo.cargar();
  const notificaciones = new ServicioNotificaciones(
    r.consumidores,
    r.notificaciones,
    eventos,
    [new CanalWebSocket((m) => api.difundir(m)), new CanalWebhook(), correo, ...(c.canalesExtra ?? [])],
    reloj,
    c.opcionesNotificacion?.reintentos,
    c.opcionesNotificacion?.esperaBaseMs,
  );

  api = new ServidorApi({
    repos: r,
    umbrales,
    motor,
    control,
    automatico,
    notificaciones,
    correo,
    monitor,
    catalogo: c.catalogo,
    eventos,
    metricas: () => ({ ...ingesta.metricas }),
    brokerConectado: () => c.bus.estaConectado(),
    dirPanel: c.dirPanel,
    sesiones: new GestorSesiones(c.tokenOperador, reloj, c.opcionesSesion),
  });

  // Orden de arranque: primero los consumidores de eventos, al final la ingesta.
  notificaciones.iniciar();
  await motor.iniciar();
  await control.iniciar();
  automatico.iniciar();
  await monitor.iniciar();
  await ingesta.iniciar();

  const detener = () => {
    motor.detener();
    control.detener();
  };
  return { eventos, umbrales, motor, control, automatico, notificaciones, correo, monitor, ingesta, api, detener };
}

export type Aplicacion = Awaited<ReturnType<typeof crearAplicacion>>;
