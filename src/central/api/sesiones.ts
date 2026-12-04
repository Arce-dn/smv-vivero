import { randomBytes, timingSafeEqual } from 'node:crypto';

export interface Sesion {
  token: string;
  nombre: string;
  inicio: string;
  expira: string;
  ip: string;
}

export type ResultadoInicio =
  | { ok: true; sesion: Sesion }
  | { ok: false; codigo: 401 | 422 | 429; error: string; reintentarEnS?: number };

interface Fallos {
  cantidad: number;
  primero: number;
  bloqueadoHasta: number;
}

/**
 * Sesiones del operador (C8). El operador inicia sesión con su nombre y la clave
 * configurada (TOKEN_OPERADOR); recibe un token aleatorio con vencimiento, de modo
 * que la clave no viaja en cada petición ni queda guardada en el navegador.
 *  - La sesión vence a las `duracionMin` minutos (por defecto 8 h).
 *  - Tras `maxIntentos` claves incorrectas desde la misma IP en `ventanaMin`
 *    minutos, esa IP queda bloqueada `bloqueoMin` minutos (fuerza bruta).
 *  - La clave misma sigue siendo válida como token para scripts (API).
 */
export class GestorSesiones {
  private sesiones = new Map<string, Sesion>();
  private fallos = new Map<string, Fallos>();

  constructor(
    private readonly clave: string | undefined,
    private readonly reloj: () => Date = () => new Date(),
    private readonly opciones: { duracionMin?: number; maxIntentos?: number; ventanaMin?: number; bloqueoMin?: number } = {},
  ) {}

  get requiereClave(): boolean {
    return Boolean(this.clave);
  }

  private ahora(): number {
    return this.reloj().getTime();
  }

  private claveCorrecta(recibida: string): boolean {
    if (!this.clave) return true;
    const a = Buffer.from(recibida);
    const b = Buffer.from(this.clave);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Segundos que faltan para desbloquear una IP (0 si no está bloqueada). */
  bloqueo(ip: string): number {
    const f = this.fallos.get(ip);
    if (!f) return 0;
    return Math.max(0, Math.ceil((f.bloqueadoHasta - this.ahora()) / 1000));
  }

  iniciar(nombre: unknown, clave: unknown, ip: string): ResultadoInicio {
    const espera = this.bloqueo(ip);
    if (espera > 0) {
      return { ok: false, codigo: 429, error: `Demasiados intentos fallidos. Intente de nuevo en ${espera} s.`, reintentarEnS: espera };
    }
    const n = typeof nombre === 'string' ? nombre.trim() : '';
    if (n.length < 2 || n.length > 40) {
      return { ok: false, codigo: 422, error: 'Ingrese su nombre (2 a 40 caracteres) para el registro de auditoría.' };
    }
    if (typeof clave !== 'string' || !this.claveCorrecta(clave)) {
      this.registrarFallo(ip);
      const restantes = (this.opciones.maxIntentos ?? 5) - (this.fallos.get(ip)?.cantidad ?? 0);
      const bloqueada = this.bloqueo(ip);
      return bloqueada > 0
        ? { ok: false, codigo: 429, error: `Demasiados intentos fallidos. Intente de nuevo en ${bloqueada} s.`, reintentarEnS: bloqueada }
        : { ok: false, codigo: 401, error: `Clave incorrecta. Le quedan ${restantes} intento(s).` };
    }
    this.fallos.delete(ip);
    const inicio = this.ahora();
    const sesion: Sesion = {
      token: randomBytes(24).toString('base64url'),
      nombre: n,
      inicio: new Date(inicio).toISOString(),
      expira: new Date(inicio + (this.opciones.duracionMin ?? 480) * 60_000).toISOString(),
      ip,
    };
    this.sesiones.set(sesion.token, sesion);
    return { ok: true, sesion };
  }

  private registrarFallo(ip: string): void {
    const ahora = this.ahora();
    const ventana = (this.opciones.ventanaMin ?? 5) * 60_000;
    const f = this.fallos.get(ip);
    const actual = f && ahora - f.primero <= ventana ? f : { cantidad: 0, primero: ahora, bloqueadoHasta: 0 };
    actual.cantidad++;
    if (actual.cantidad >= (this.opciones.maxIntentos ?? 5)) {
      actual.bloqueadoHasta = ahora + (this.opciones.bloqueoMin ?? 5) * 60_000;
      actual.cantidad = 0;
      actual.primero = ahora;
    }
    this.fallos.set(ip, actual);
  }

  /** Devuelve el nombre del operador para un token válido, o null. */
  validar(token: string | undefined): { nombre: string; sesion: Sesion | null } | null {
    if (!this.clave) return { nombre: 'operador', sesion: null };
    if (!token) return null;
    const s = this.sesiones.get(token);
    if (s) {
      if (Date.parse(s.expira) <= this.ahora()) {
        this.sesiones.delete(token);
        return null;
      }
      return { nombre: s.nombre, sesion: s };
    }
    // Compatibilidad con scripts: la clave misma como token.
    return this.claveCorrecta(token) ? { nombre: 'api', sesion: null } : null;
  }

  cerrar(token: string | undefined): boolean {
    return token ? this.sesiones.delete(token) : false;
  }

  activas(): number {
    const ahora = this.ahora();
    for (const [t, s] of this.sesiones) if (Date.parse(s.expira) <= ahora) this.sesiones.delete(t);
    return this.sesiones.size;
  }
}
