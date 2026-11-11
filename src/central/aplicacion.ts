import type { BusMensajes } from '../compartido/bus.js';
import { ServidorApi } from './api/servidor.js';
import { BusEventos } from './eventos.js';
import { ReceptorIdempotente } from './ingesta/receptorIdempotente.js';
import { ServicioIngesta } from './ingesta/servicioIngesta.js';
import { ValidadorLecturas } from './ingesta/validador.js';
import type { Catalogo, RepositorioLecturas, RepositorioUmbrales } from './persistencia/repositorios.js';
import { ServicioUmbrales } from './umbrales/servicioUmbrales.js';

export interface ConfiguracionApp {
  bus: BusMensajes;
  lecturas: RepositorioLecturas;
  umbrales: RepositorioUmbrales;
  catalogo: Catalogo;
  dirPanel?: string;
  reloj?: () => Date;
}

/** Ensambla los módulos del servicio central (monolito modular, decisión D3). */
export async function crearAplicacion(c: ConfiguracionApp) {
  const reloj = c.reloj ?? (() => new Date());
  const eventos = new BusEventos();
  const umbrales = new ServicioUmbrales(c.umbrales, c.catalogo, eventos, reloj);
  const ingesta = new ServicioIngesta(
    c.bus,
    new ValidadorLecturas(() => c.catalogo.variables(), () => c.catalogo.zonas()),
    new ReceptorIdempotente(c.lecturas),
    umbrales,
    eventos,
    reloj,
  );
  await ingesta.iniciar();
  const api = new ServidorApi({
    lecturas: c.lecturas,
    umbrales,
    catalogo: c.catalogo,
    eventos,
    metricas: () => ({ ...ingesta.metricas }),
    brokerConectado: () => c.bus.estaConectado(),
    dirPanel: c.dirPanel,
  });
  return { eventos, umbrales, ingesta, api };
}

export type Aplicacion = Awaited<ReturnType<typeof crearAplicacion>>;
