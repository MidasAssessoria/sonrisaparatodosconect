/**
 * Traducción de los errores del odontograma (Sprint 6) sin base: cada regla de
 * `RESTRICCIONES_ODONTOGRAMA` con su código del contrato (también por el traductor global), el 409
 * con `actual`, y que nunca salga un mensaje de Postgres. Los caminos reales están en
 * odontograma*.test.ts.
 */
import { RESTRICCIONES_ODONTOGRAMA, type RestriccionOdontograma } from '@conecta/db';
import { errorApiSchema, errorConflictoOdontogramaSchema } from '@conecta/shared';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';
import {
  ErrorConflictoOdontograma,
  errorDeOdontograma,
} from '../src/errores/restricciones/odontograma.js';
import { traducirError } from '../src/errores/traducir.js';

const MENSAJE_PG = 'duplicate key value violates unique constraint "x" Key (nota)=(Secreto)';

function errorPg(code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(MENSAJE_PG), { code, severity: 'ERROR', ...extra });
}

const envuelto = (causa: Error): Error =>
  new DrizzleQueryError('select app.aplicar_cambio_odontograma($1)', ['Dato privado'], causa);

/** SQLSTATE con el que la base lanza cada regla (0033–0034). */
const CODIGO: Record<RestriccionOdontograma, string> = {
  ficha_clinica_sin_permiso: '42501',
  hallazgo_no_encontrado: 'P0002',
  historial_no_encontrado: 'P0002',
  odontograma_fdi_invalido: '22023',
  odontograma_paciente_inactivo: '22023',
  odontograma_turno_invalido: '22023',
  odontograma_cambio_vacio: '22023',
  odontograma_cambio_invalido: '22023',
  hallazgo_invalido: '22023',
  hallazgo_tipo: '22023',
  hallazgo_cara: '22023',
  hallazgo_clase_black: '22023',
  hallazgo_grado_movilidad: '22023',
  hallazgo_estado: '22023',
  hallazgo_nota: '22023',
  hallazgo_repetido: '22023',
  hallazgo_ausente_incompatible: '22023',
  hallazgo_extraccion_incompatible: '22023',
  hallazgo_reabre: '22023',
  hallazgo_sin_estado: '22023',
  odontograma_conflicto: '40001',
  hallazgo_cerrado: '55000',
  hallazgo_inmutable: '55000',
  historial_vacio: '22023',
  historial_diagnostico: '22023',
  historial_tratamiento: '22023',
  historial_nota: '22023',
  historial_fecha_futura: '22023',
  historial_fecha_invalida: '22023',
  historial_profesional_invalido: '22023',
  historial_turno_invalido: '22023',
  historial_motivo: '22023',
  historial_ya_anulado: '55000',
  historial_inmutable: '55000',
};

const ESTADO_POR_CODIGO: Record<string, [number, string]> = {
  '42501': [403, 'sin_permiso'],
  P0002: [404, 'no_encontrado'],
  '22023': [400, 'datos_invalidos'],
  '40001': [409, 'conflicto'],
  '55000': [409, 'conflicto'],
};

describe('errores del odontograma', () => {
  it('cada regla de la base tiene su respuesta del contrato (también por el traductor global)', () => {
    expect(Object.keys(CODIGO).sort()).toEqual([...RESTRICCIONES_ODONTOGRAMA].sort());
    for (const restriccion of RESTRICCIONES_ODONTOGRAMA) {
      const codigo = CODIGO[restriccion];
      const error = envuelto(
        Object.assign(errorPg(codigo, { constraint: restriccion, column: 'agregar.0.cara' }), {
          message: 'Mensaje de la regla, en voseo.',
        }),
      );
      const traducido = errorDeOdontograma(error);
      const [estado, cuerpoCodigo] = ESTADO_POR_CODIGO[codigo] ?? [0, ''];
      expect({ restriccion, estado: traducido?.estado, codigo: traducido?.codigo }).toEqual({
        restriccion,
        estado,
        codigo: cuerpoCodigo,
      });
      const cuerpo = traducido?.cuerpo();
      errorApiSchema.parse(cuerpo);
      expect(JSON.stringify(cuerpo)).not.toMatch(/Secreto|Dato privado|violates|select /);
      if (codigo === '22023') {
        expect(cuerpo?.detalles).toEqual([
          { campo: 'agregar.0.cara', mensaje: 'Mensaje de la regla, en voseo.' },
        ]);
      }
      // Por el filtro global (red) da el mismo estado.
      expect(traducirError(error).estado, restriccion).toBe(estado);
    }
  });

  it('el mensaje de la clase de Black es el de la base (motivoClaseInvalida)', () => {
    const motivo = 'La clase III es para incisivos y caninos.';
    const t = errorDeOdontograma(
      Object.assign(
        errorPg('22023', { constraint: 'hallazgo_clase_black', column: 'agregar.1.claseBlack' }),
        { message: motivo },
      ),
    );
    expect(t?.cuerpo()).toEqual({
      codigo: 'datos_invalidos',
      mensaje: motivo,
      detalles: [{ campo: 'agregar.1.claseBlack', mensaje: motivo }],
    });
  });

  it('sin `column`, el campo por defecto de la regla', () => {
    const t = errorDeOdontograma(errorPg('22023', { constraint: 'historial_fecha_futura' }));
    expect(t?.cuerpo().detalles).toEqual([
      { campo: 'fecha', mensaje: expect.any(String) as string },
    ]);
  });

  it('paciente_no_encontrado (de la ruta) es 404', () => {
    const t = errorDeOdontograma(
      errorPg('P0002', { constraint: 'paciente_no_encontrado', column: 'pacienteId' }),
    );
    expect(t?.estado).toBe(404);
  });

  it('una regla con otro SQLSTATE no es un RAISE nuestro: no se usa su mensaje', () => {
    const error = envuelto(errorPg('23514', { constraint: 'historial_fecha_futura' }));
    expect(errorDeOdontograma(error)).toBeNull();
    const t = traducirError(error);
    expect(t.estado).toBe(400);
    expect(JSON.stringify(t.cuerpo)).not.toMatch(/Secreto|violates/);
  });

  it('el 409 con `actual` cumple errorConflictoOdontogramaSchema', () => {
    const e = new ErrorConflictoOdontograma(
      { mensaje: 'Otra persona ya quitó esa marca.', campo: 'cerrar.0', pacienteId: null, fdi: 16 },
      { fdi: 16, hallazgos: [] },
    );
    const cuerpo = errorConflictoOdontogramaSchema.strict().parse(traducirError(e).cuerpo);
    expect(cuerpo).toEqual({
      codigo: 'conflicto',
      mensaje: 'Otra persona ya quitó esa marca.',
      detalles: [{ campo: 'cerrar.0', mensaje: expect.any(String) as string }],
      actual: { fdi: 16, hallazgos: [] },
    });
    expect(traducirError(e).estado).toBe(409);
    // Sin mensaje ni campo de la base: mensaje propio y sin detalles.
    const sinDatos = new ErrorConflictoOdontograma(
      { mensaje: '', campo: null, pacienteId: null, fdi: null },
      { fdi: 16, hallazgos: [] },
    ).cuerpo();
    expect(sinDatos.mensaje).toMatch(/Otra persona/);
    expect(sinDatos).not.toHaveProperty('detalles');
  });
});
