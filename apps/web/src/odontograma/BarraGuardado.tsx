/**
 * Estado del guardado del odontograma (3D y 2D): «Guardando N cambios…» o «Todo guardado», el
 * último aviso (conflicto, error, deshecho) y «Deshacer». Los errores se anuncian como alerta y
 * quedan hasta que la persona los cierra: un toque que no se guardó nunca pasa callado.
 */
import { Boton, Icono } from '@conecta/ui';
import type { ReactElement, ReactNode } from 'react';
import { useTextos } from '../i18n/idioma.js';
import type { GuardadoOdontograma, Instantanea } from './guardado.js';

export function BarraGuardado({
  guardado,
  estado,
  editar,
  mensaje,
}: {
  guardado: GuardadoOdontograma;
  estado: Instantanea;
  editar: boolean;
  /** Respuesta al último toque («36 · caries clase I, cara oclusal») o la ayuda. */
  mensaje?: ReactNode;
}): ReactElement {
  const t = useTextos().odontograma;
  const a = estado.aviso;
  let textoAviso: string | null = null;
  if (a?.tipo === 'conflicto') textoAviso = t.conflicto(a.fdi, a.descartados);
  else if (a?.tipo === 'error') textoAviso = t.errorGuardar(a.fdi, a.descartados, a.mensaje);
  else if (a?.tipo === 'deshecho') textoAviso = t.deshecho(a.fdi);
  else if (a?.tipo === 'estado') textoAviso = t.estadoCambiado(a.fdi, a.estado === 'realizado');
  const grave = a?.tipo === 'conflicto' || a?.tipo === 'error';
  return (
    <div className="w-od-guardado">
      <div className="w-od-guardado__fila">
        <p className="w-od-guardado__mensaje" role="status" aria-live="polite">
          {mensaje}
        </p>
        {editar ? (
          <>
            <p className="w-od-guardado__estado" role="status">
              <Icono nombre={estado.pendientes ? 'sincronizar' : 'check'} tamano={18} />
              <span>{estado.pendientes ? t.guardando(estado.pendientes) : t.guardado}</span>
            </p>
            <Boton
              variante="secundario"
              icono="deshacer"
              disabled={!estado.puedeDeshacer}
              onClick={() => guardado.deshacer()}
            >
              {t.deshacer}
            </Boton>
          </>
        ) : null}
      </div>
      {textoAviso && a ? (
        <div
          key={a.id}
          className={grave ? 'w-od-aviso is-grave' : 'w-od-aviso'}
          role={grave ? 'alert' : 'status'}
        >
          <Icono nombre={grave ? 'alerta' : 'info'} tamano={20} />
          <p className="w-od-aviso__texto">{textoAviso}</p>
          <button
            type="button"
            className="w-od-aviso__cerrar"
            aria-label={t.cerrarAviso}
            onClick={() => guardado.descartarAviso()}
          >
            <Icono nombre="cerrar" tamano={20} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
