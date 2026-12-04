/**
 * Datos iniciales del vivero (los mismos que siembra infra/db/init.sql).
 * Se usan en el modo demostración y en las pruebas con repositorios en memoria.
 */
import {
  idActuador,
  TIPOS_ACTUADOR,
  ZONAS_POR_DEFECTO,
} from '../../compartido/contrato.js';
import {
  RepositorioActuadoresMemoria,
  RepositorioAuditoriaMemoria,
  RepositorioAlertasMemoria,
  RepositorioComandosMemoria,
  RepositorioConsumidoresMemoria,
  RepositorioLecturasMemoria,
  RepositorioNotificacionesMemoria,
  RepositorioParametrosMemoria,
  RepositorioReglasAccionMemoria,
  RepositorioUmbralesMemoria,
  type Actuador,
  type Consumidor,
  type ReglaAccion,
  type Repositorios,
  type Umbral,
} from './repositorios.js';

const NOMBRES = { riego: 'Riego', ventilacion: 'Ventilación' } as const;

/** Interlocks por tipo de actuador: duración máxima, espera mínima y activaciones por hora. */
export const INTERLOCKS_POR_TIPO = {
  riego: { duracionMaxS: 600, esperaMinS: 60, maxActivacionesHora: 6 },
  ventilacion: { duracionMaxS: 1800, esperaMinS: 30, maxActivacionesHora: 12 },
} as const;

export function actuadoresIniciales(zonas = ZONAS_POR_DEFECTO): Actuador[] {
  return zonas.flatMap((zona) =>
    TIPOS_ACTUADOR.map((tipo) => ({
      id: idActuador(zona, tipo),
      zona,
      tipo,
      nombre: `${NOMBRES[tipo]} zona ${zona}`,
      modo: 'automatico' as const,
      estado: 'desconocido' as const,
      ...INTERLOCKS_POR_TIPO[tipo],
      ultimoCambio: null,
      ultimoApagado: null,
    })),
  );
}

/** Reglas de acción por zona: suelo seco → riego; calor → ventilación. */
export function reglasAccionIniciales(zonas = ZONAS_POR_DEFECTO): ReglaAccion[] {
  return zonas.flatMap((zona) => [
    {
      id: `${zona}-suelo-seco`,
      zona,
      variable: 'humedad_suelo',
      condicion: 'bajo' as const,
      actuador: idActuador(zona, 'riego'),
      duracionS: 120,
      apagarAlNormalizar: false, // el riego aplica su dosis completa
      activa: true,
    },
    {
      id: `${zona}-calor`,
      zona,
      variable: 'temperatura',
      condicion: 'alto' as const,
      actuador: idActuador(zona, 'ventilacion'),
      duracionS: 600,
      apagarAlNormalizar: true, // la ventilación se detiene al recuperar la temperatura
      activa: true,
    },
  ]);
}

export function umbralesIniciales(ahora = new Date().toISOString()): Umbral[] {
  const filas: [string, string, number, number, number][] = [
    ['A', 'temperatura', 18, 30, 0.5],
    ['A', 'humedad', 50, 85, 2],
    ['A', 'humedad_suelo', 30, 70, 2],
    ['B', 'temperatura', 16, 32, 0.5],
    ['B', 'humedad', 45, 90, 2],
    ['B', 'humedad_suelo', 25, 65, 2],
    ['C', 'temperatura', 15, 34, 0.5],
    ['C', 'humedad', 40, 90, 2],
    ['C', 'humedad_suelo', 20, 60, 2],
  ];
  return filas.map(([zona, variable, minimo, maximo, histeresis]) => ({
    zona,
    variable,
    minimo,
    maximo,
    histeresis,
    actualizado: ahora,
  }));
}

export function consumidoresIniciales(webhook?: string): Consumidor[] {
  const lista: Consumidor[] = [
    { id: 'panel', nombre: 'Panel de operación', canal: 'websocket', destino: '*', activo: true },
    {
      id: 'encargado',
      nombre: 'Encargado del vivero',
      canal: 'correo',
      destino: 'encargado@vivero.local',
      activo: true,
    },
  ];
  if (webhook) {
    lista.push({ id: 'sistema-externo', nombre: 'Sistema externo (webhook)', canal: 'webhook', destino: webhook, activo: true });
  }
  return lista;
}

/**
 * Repositorios en memoria. Con `sembrar` se cargan actuadores, reglas y consumidores;
 * los umbrales solo se siembran si se pide expresamente (las pruebas de R1 parten sin umbrales).
 */
export async function crearRepositoriosMemoria(
  opciones: { sembrar?: boolean; umbrales?: boolean; webhook?: string } = {},
): Promise<Repositorios> {
  const sembrar = opciones.sembrar ?? true;
  const umbrales = new RepositorioUmbralesMemoria();
  if (opciones.umbrales) for (const u of umbralesIniciales()) await umbrales.guardar(u);
  return {
    lecturas: new RepositorioLecturasMemoria(),
    umbrales,
    alertas: new RepositorioAlertasMemoria(),
    actuadores: new RepositorioActuadoresMemoria(sembrar ? actuadoresIniciales() : []),
    comandos: new RepositorioComandosMemoria(),
    reglasAccion: new RepositorioReglasAccionMemoria(sembrar ? reglasAccionIniciales() : []),
    consumidores: new RepositorioConsumidoresMemoria(sembrar ? consumidoresIniciales(opciones.webhook) : []),
    notificaciones: new RepositorioNotificacionesMemoria(),
    parametros: new RepositorioParametrosMemoria(),
    auditoria: new RepositorioAuditoriaMemoria(),
  };
}
