/**
 * Traducción de los errores de la agenda (Sprint 5) sin base: cada regla de `RESTRICCIONES_AGENDA`
 * con su código del contrato, el 55000 genérico, y que nunca salga un mensaje de Postgres. Los
 * caminos reales (con la base) están en turnos.test.ts.
 */
import { RESTRICCIONES_AGENDA, type RestriccionAgenda } from '@conecta/db';
import { errorApiSchema, errorPacienteOcupadoSchema } from '@conecta/shared';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';
import { errorDeAgenda } from '../src/errores/restricciones/agenda.js';
import { traducirError } from '../src/errores/traducir.js';

const MENSAJE_PG =
  'conflicting key value violates exclusion constraint "turno_x" Key (rango)=(Secreto)';

function errorPg(code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(MENSAJE_PG), { code, severity: 'ERROR', ...extra });
}

const envuelto = (causa: Error): Error =>
  new DrizzleQueryError('select app.crear_turno($1)', ['Dato privado'], causa);

/** SQLSTATE con el que la base lanza cada regla (0032). */
const CODIGO: Record<RestriccionAgenda, string> = {
  agenda_sin_permiso: '42501',
  sede_no_permitida: '42501',
  turno_no_encontrado: 'P0002',
  profesional_no_encontrado: 'P0002',
  turno_duracion: '22023',
  turno_inicio_paso: '22023',
  turno_en_el_pasado: '22023',
  turno_fuera_de_horario_sede: '22023',
  turno_fuera_de_tramo: '22023',
  turno_en_bloqueo: '22023',
  turno_cruza_tramo: '22023',
  turno_fuera_de_horario: '22023',
  turno_sin_tramo: '22023',
  turno_sede_no_abierta: '22023',
  turno_sillon_invalido: '22023',
  turno_tratamiento_invalido: '22023',
  turno_paciente_inactivo: '22023',
  turno_profesional_inactivo: '22023',
  turno_nota: '22023',
  turno_origen: '22023',
  turno_cambios_invalidos: '22023',
  turno_estado_invalido: '22023',
  turno_motivo: '22023',
  turno_retroceso_sin_motivo: '22023',
  turno_cancelacion_sin_motivo: '22023',
  agenda_rango: '22023',
  turno_no_editable: '55000',
  turno_terminado: '55000',
  turno_estado_final: '55000',
  turno_transicion_invalida: '55000',
  turno_ausente_antes_de_hora: '55000',
  turno_profesional_superpuesto: '23P01',
  turno_sillon_superpuesto: '23P01',
  turno_paciente_ocupado: '23505',
};

const ESTADO_POR_CODIGO: Record<string, [number, string]> = {
  '42501': [403, 'sin_permiso'],
  P0002: [404, 'no_encontrado'],
  '22023': [400, 'datos_invalidos'],
  '55000': [409, 'conflicto'],
  '23P01': [409, 'conflicto'],
  '23505': [409, 'conflicto'],
};

describe('errores de la agenda', () => {
  it('cada regla de la base tiene su respuesta del contrato (también por el traductor global)', () => {
    for (const restriccion of RESTRICCIONES_AGENDA) {
      const codigo = CODIGO[restriccion];
      const mensajeBase = 'Mensaje de la regla, en voseo.';
      const error = envuelto(
        Object.assign(errorPg(codigo, { constraint: restriccion, column: 'inicio' }), {
          message: mensajeBase,
        }),
      );
      const traducido = errorDeAgenda(error);
      const esperado = ESTADO_POR_CODIGO[codigo] ?? [0, ''];
      let [estado, cuerpoCodigo] = esperado;
      if (restriccion === 'sede_no_permitida') cuerpoCodigo = 'sede_no_permitida';
      if (restriccion === 'profesional_no_encontrado')
        [estado, cuerpoCodigo] = [400, 'datos_invalidos'];
      expect({ restriccion, estado: traducido?.estado, codigo: traducido?.codigo }).toEqual({
        restriccion,
        estado,
        codigo: cuerpoCodigo,
      });
      const cuerpo = traducido?.cuerpo();
      errorApiSchema.parse(cuerpo);
      expect(JSON.stringify(cuerpo)).not.toMatch(/Secreto|Dato privado|violates|select /);
      // Por el filtro global (red) da el mismo estado.
      expect(traducirError(error).estado, restriccion).toBe(estado);
    }
  });

  it('sede_no_permitida: 403 en las rutas de agenda, 404 en las de un turno', () => {
    const error = errorPg('42501', { constraint: 'sede_no_permitida', column: 'sedeId' });
    expect(errorDeAgenda(error)?.cuerpo().codigo).toBe('sede_no_permitida');
    expect(errorDeAgenda(error, { enTurno: true })?.cuerpo()).toEqual(
      errorDeAgenda(errorPg('P0002', { constraint: 'turno_no_encontrado' }))?.cuerpo(),
    );
  });

  it('una regla con otro SQLSTATE no es un RAISE nuestro: no se usa su mensaje', () => {
    const t = traducirError(envuelto(errorPg('23514', { constraint: 'turno_en_el_pasado' })));
    expect(JSON.stringify(t.cuerpo)).not.toMatch(/Secreto|violates/);
  });

  it('superposición sin el turno en `detail` (la restricción tal cual): 409 sin el texto de Postgres', () => {
    const t = traducirError(
      envuelto(errorPg('23P01', { constraint: 'turno_profesional_superpuesto', column: 'inicio' })),
    );
    expect(t.estado).toBe(409);
    expect(t.cuerpo.mensaje).toBe('Ese horario ya está ocupado: elegí otro.');
  });

  it('superposición y paciente ocupado con `detail`: el mensaje de la base y `existente` según la sede', () => {
    const detalle = {
      turnoId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      sedeId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      sedePermitida: false,
      existente: null,
    };
    const ocupado = errorDeAgenda(
      errorPg('23505', {
        constraint: 'turno_paciente_ocupado',
        column: 'confirmarPacienteOcupado',
        detail: JSON.stringify(detalle),
        message:
          'El paciente ya tiene otro turno a esa hora en otra sede. Si querés agendarlo igual, confirmalo.',
      }),
    );
    const cuerpo = errorPacienteOcupadoSchema.parse(ocupado?.cuerpo());
    expect(cuerpo).toEqual({
      codigo: 'conflicto',
      mensaje:
        'El paciente ya tiene otro turno a esa hora en otra sede. Si querés agendarlo igual, confirmalo.',
      detalles: [{ campo: 'confirmarPacienteOcupado', mensaje: 'Confirmá para agendar igual.' }],
      existente: null,
    });
  });

  it('55000 sin regla conocida → 409 conflicto genérico (antes era 500)', () => {
    const t = traducirError(envuelto(errorPg('55000')));
    expect(t.estado).toBe(409);
    expect(t.cuerpo.codigo).toBe('conflicto');
    expect(t.cuerpo.mensaje).not.toMatch(/Secreto|violates/);
    expect(t.registrar).toBeUndefined();
  });

  it('sede_no_permitida por el traductor global (red): 403 sede_no_permitida', () => {
    const t = traducirError(errorPg('42501', { constraint: 'sede_no_permitida' }));
    expect(t.estado).toBe(403);
    expect(t.cuerpo.codigo).toBe('sede_no_permitida');
  });
});
