import { useEffect, useState } from 'react';
import { api } from '../api';
import { BotonOperador, Insignia, Tarjeta, usePanel, Vacio } from '../comun';
import { fechaCorta, type AlertaPanel } from '../logica';

const ESTADO: Record<AlertaPanel['estado'], { texto: string; tono: 'rojo' | 'ambar' | 'verde' }> = {
  activa: { texto: 'Activa', tono: 'rojo' },
  reconocida: { texto: 'Reconocida', tono: 'ambar' },
  resuelta: { texto: 'Resuelta', tono: 'verde' },
};

/** Historial de alertas con filtro y reconocimiento (HU-05). */
export function VistaAlertas() {
  const { pulso } = usePanel();
  const [filtro, setFiltro] = useState<'abiertas' | 'todas'>('abiertas');
  const [filas, setFilas] = useState<AlertaPanel[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.alertas(filtro === 'abiertas', 200).then(setFilas).catch((e) => setError((e as Error).message));
  }, [filtro, pulso]);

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
      titulo="Alertas"
      testid="vista-alertas"
      extra={
        <div className="segmentos" role="tablist">
          {(['abiertas', 'todas'] as const).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={filtro === f} className={filtro === f ? 'activo' : ''} onClick={() => setFiltro(f)}>
              {f === 'abiertas' ? 'Abiertas' : 'Historial completo'}
            </button>
          ))}
        </div>
      }
    >
      {error && <p className="aviso error">{error}</p>}
      {filas.length === 0 ? (
        <Vacio>{filtro === 'abiertas' ? 'No hay alertas abiertas.' : 'Aún no se han generado alertas.'}</Vacio>
      ) : (
        <div className="tabla-envoltura">
          <table className="tabla">
            <thead>
              <tr>
                <th>#</th>
                <th>Severidad</th>
                <th>Zona</th>
                <th>Descripción</th>
                <th>Estado</th>
                <th>Detectada</th>
                <th>Reconocida</th>
                <th>Resuelta</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filas.map((a) => (
                <tr key={a.id}>
                  <td className="num">{a.id}</td>
                  <td>
                    <Insignia tono={a.severidad === 'critica' ? 'rojo' : 'ambar'}>{a.severidad === 'critica' ? 'Crítica' : 'Advertencia'}</Insignia>
                  </td>
                  <td>{a.zona}</td>
                  <td className="texto-largo">{a.mensaje}</td>
                  <td>
                    <Insignia tono={ESTADO[a.estado].tono}>{ESTADO[a.estado].texto}</Insignia>
                  </td>
                  <td className="nowrap">{fechaCorta(a.tsCreacion)}</td>
                  <td className="nowrap">
                    {a.tsReconocida ? fechaCorta(a.tsReconocida) : '—'}
                    {a.reconocidaPor && <small className="sub">por {a.reconocidaPor}</small>}
                  </td>
                  <td className="nowrap">{a.tsResolucion ? fechaCorta(a.tsResolucion) : '—'}</td>
                  <td>
                    {a.estado === 'activa' && (
                      <BotonOperador className="secundario" onClick={() => reconocer(a.id)}>
                        Reconocer
                      </BotonOperador>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Tarjeta>
  );
}
