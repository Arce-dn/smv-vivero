import { useEffect, useState } from 'react';
import { api, type EntradaAuditoria } from '../api';
import { BotonOperador, Insignia, Tarjeta, usePanel, Vacio } from '../comun';
import { fechaCorta } from '../logica';

/** Bitácora de acciones del operador e intentos de acceso (C8). Solo visible con sesión. */
export function VistaAuditoria({ requiereClave }: { requiereClave: boolean }) {
  const { puedeOperar, pulso } = usePanel();
  const [filas, setFilas] = useState<EntradaAuditoria[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!puedeOperar) return;
    api.auditoria(200).then(setFilas).catch((e) => setError((e as Error).message));
  }, [puedeOperar, pulso]);

  if (!puedeOperar) {
    return (
      <Tarjeta titulo="Auditoría">
        <Vacio>La bitácora de auditoría solo puede consultarla un operador con sesión iniciada.</Vacio>
        <BotonOperador className="primario" onClick={() => undefined}>
          Iniciar sesión
        </BotonOperador>
      </Tarjeta>
    );
  }

  const rechazos = filas.filter((f) => f.resultado >= 400).length;
  return (
    <Tarjeta
      titulo="Bitácora de auditoría"
      testid="auditoria"
      extra={
        <small>
          {filas.length} registros · {rechazos} rechazados{requiereClave ? '' : ' · acceso abierto (sin clave)'}
        </small>
      }
    >
      {error && <p className="aviso error">{error}</p>}
      {filas.length === 0 ? (
        <Vacio>Sin acciones registradas.</Vacio>
      ) : (
        <div className="tabla-envoltura">
          <table className="tabla">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Operador</th>
                <th>Acción</th>
                <th>Detalle</th>
                <th>Resultado</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => (
                <tr key={f.id}>
                  <td className="nowrap">{fechaCorta(f.ts)}</td>
                  <td>{f.operador ?? <span className="sub">—</span>}</td>
                  <td className="mono">{f.accion}</td>
                  <td className="texto-largo">{f.detalle ?? ''}</td>
                  <td>
                    <Insignia tono={f.resultado < 300 ? 'verde' : f.resultado === 409 ? 'ambar' : 'rojo'}>{f.resultado}</Insignia>
                  </td>
                  <td className="mono">{f.ip.replace('::ffff:', '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Tarjeta>
  );
}
