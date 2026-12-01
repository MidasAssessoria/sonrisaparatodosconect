/**
 * Agenda (0031–0032), como app_api: bordes de horario (antes de abrir, después de cerrar, justo al
 * cierre, tramo partido, día sin horario, sede próxima o cerrada, bloqueo de un minuto), que crear y
 * la disponibilidad no diverjan, «no en el pasado» con la hora real y la zona de Asunción.
 */
import { agendaSchema } from '@conecta/shared';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  consultarAgenda,
  consultarDisponibilidad,
  crearTurno,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearAgendaDePrueba,
  crearBloqueoDePrueba,
  crearClinicaDePrueba,
  crearHorarioSedeDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearSedeDePrueba,
  crearTramoDePrueba,
  crearUsuarioDePrueba,
  type AgendaDePrueba,
} from '../src/pruebas/index.js';
import { como, enAsuncion, fallo, proximoDia, seCrea, sumarDias } from './agenda-ayudas.js';
import { nuevoPool, urls } from './ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = nuevoPool(urls().urlApi);

describe('bordes de horario', () => {
  let clinicaId: string;
  let recepcion: string;
  let sede: string;
  let profesional: string;
  let paciente: string;
  let L: string;
  const enS = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
    como(api, clinicaId, recepcion, fn);
  const intentar = (fecha: string, hora: string, duracionMin = 30) =>
    enAsuncion(admin, fecha, hora).then((inicio) =>
      enS((tx) =>
        crearTurno(tx, {
          pacienteId: paciente,
          profesionalId: profesional,
          inicio,
          duracionMin,
          sedeId: sede,
          confirmarPacienteOcupado: true,
        }),
      ),
    );

  beforeAll(async () => {
    const clinica = await crearClinicaDePrueba(admin);
    clinicaId = clinica.clinicaId;
    ({ sedeId: sede } = await crearSedeDePrueba(admin, clinicaId, { nombre: 'Centro' }));
    // Lunes a sábado de 08:00 a 18:00; el domingo no abre.
    await crearHorarioSedeDePrueba(admin, {
      clinicaId,
      sedeId: sede,
      dias: [1, 2, 3, 4, 5, 6],
      desde: '08:00',
      hasta: '18:00',
    });
    ({ profesionalId: profesional } = await crearProfesionalDePrueba(admin, {
      clinicaId,
      nombre: 'Dr. Partido',
    }));
    // Tramo partido: mañana y tarde. Y un tramo el domingo, aunque la sede no abra.
    for (const [desde, hasta] of [
      ['08:00', '12:00'],
      ['14:00', '18:00'],
    ] as const) {
      await crearTramoDePrueba(admin, {
        clinicaId,
        profesionalId: profesional,
        sedeId: sede,
        dias: [1, 2, 3, 4, 5, 6],
        desde,
        hasta,
      });
    }
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId: profesional,
      sedeId: sede,
      dias: [0],
      desde: '08:00',
      hasta: '12:00',
    });
    ({ pacienteId: paciente } = await crearPacienteDePrueba(admin, { clinicaId }));
    recepcion = (
      await crearUsuarioDePrueba(admin, { clinicaId, rol: 'recepcion', sedeIds: [sede] })
    ).usuarioId;
    L = await proximoDia(admin, 1);
    // Un bloqueo de UN minuto: de 09:29 a 09:30.
    await crearBloqueoDePrueba(admin, {
      clinicaId,
      profesionalId: profesional,
      desde: await enAsuncion(admin, L, '09:29'),
      hasta: await enAsuncion(admin, L, '09:30'),
      motivo: 'Llamada con el laboratorio',
    });
  });

  it('empieza antes de abrir o termina después de cerrar: fuera del horario de la sede', async () => {
    for (const [hora, duracion] of [
      ['07:45', 30],
      ['17:45', 30],
      ['17:00', 90],
      ['07:30', 15],
    ] as const) {
      const f = await fallo(intentar(L, hora, duracion));
      expect({ hora, codigo: f.codigo, restriccion: f.restriccion, campo: f.campo }).toEqual({
        hora,
        codigo: '22023',
        restriccion: 'turno_fuera_de_horario_sede',
        campo: 'inicio',
      });
      expect(f.mensaje).toBe('Ese horario está fuera del horario de Centro (ese día atiende de 08:00 a 18:00).');
    }
  });

  it('justo al cierre, sí', async () => {
    await intentar(L, '17:30', 30);
    await intentar(sumarDias(L, 1), '17:45', 15);
  });

  it('tramo partido: entra en la mañana o en la tarde, no en el medio', async () => {
    await intentar(L, '11:30', 30);
    await intentar(L, '14:00', 30);
    for (const [hora, duracion] of [
      ['11:45', 30],
      ['12:30', 30],
      ['13:45', 30],
      ['11:00', 240],
    ] as const) {
      const f = await fallo(intentar(L, hora, duracion));
      expect({ hora, restriccion: f.restriccion, campo: f.campo }).toEqual({
        hora,
        restriccion: 'turno_fuera_de_tramo',
        campo: 'inicio',
      });
      expect(f.mensaje).toBe(
        'Dr. Partido no atiende en Centro a esa hora (ese día atiende de 08:00 a 12:00 y 14:00 a 18:00).',
      );
    }
  });

  it('día sin horario: la sede no abre aunque el profesional tenga tramo', async () => {
    const domingo = sumarDias(L, -1);
    const f = await fallo(intentar(domingo, '09:00'));
    expect(f).toMatchObject({ restriccion: 'turno_fuera_de_horario_sede', campo: 'inicio' });
    expect(f.mensaje).toBe('Centro no atiende ese día.');
    const huecos = await enS((tx) =>
      consultarDisponibilidad(tx, { fecha: domingo, duracionMin: 30, sedeId: sede }),
    );
    expect(huecos.huecos).toEqual([]);
  });

  it('un bloqueo que toca un solo minuto impide el turno; pegado al bloqueo, sí', async () => {
    const f = await fallo(intentar(L, '09:00', 30));
    expect(f).toMatchObject({ codigo: '22023', restriccion: 'turno_en_bloqueo', campo: 'inicio' });
    expect(f.mensaje).toContain('(Llamada con el laboratorio)');
    await intentar(L, '09:30', 30);
    await intentar(L, '08:15', 15);
    const huecos = await enS((tx) =>
      consultarDisponibilidad(tx, { fecha: L, duracionMin: 30, profesionalId: profesional }),
    );
    const inicios = huecos.huecos.map((h) => h.inicio);
    expect(inicios).toContain(await enAsuncion(admin, L, '08:30'));
    expect(inicios).not.toContain(await enAsuncion(admin, L, '09:00'));
    expect(inicios).not.toContain(await enAsuncion(admin, L, '09:15'));
  });

  it('sede próxima o cerrada: no recibe turnos ni muestra huecos', async () => {
    for (const estado of ['proxima', 'cerrada'] as const) {
      const { sedeId } = await crearSedeDePrueba(admin, clinicaId, { estado });
      await crearHorarioSedeDePrueba(admin, { clinicaId, sedeId });
      const { profesionalId } = await crearProfesionalDePrueba(admin, { clinicaId });
      await crearTramoDePrueba(admin, { clinicaId, profesionalId, sedeId });
      const deEsaSede = await crearUsuarioDePrueba(admin, {
        clinicaId,
        rol: 'recepcion',
        sedeIds: [sedeId],
      });
      const inicio = await enAsuncion(admin, L, '10:00');
      const f = await fallo(
        como(api, clinicaId, deEsaSede.usuarioId, (tx) =>
          crearTurno(tx, { pacienteId: paciente, profesionalId, inicio, duracionMin: 30, sedeId }),
        ),
      );
      expect({ estado, restriccion: f.restriccion, campo: f.campo }).toEqual({
        estado,
        restriccion: 'turno_sede_no_abierta',
        campo: 'sedeId',
      });
      const huecos = await como(api, clinicaId, deEsaSede.usuarioId, (tx) =>
        consultarDisponibilidad(tx, { fecha: L, duracionMin: 30, sedeId }),
      );
      expect(huecos.huecos).toEqual([]);
    }
  });

  it('crear y la disponibilidad no divergen: cada inicio del día se crea si y solo si está libre', async () => {
    // Con lo de arriba: tramo partido, bloqueo de un minuto y turnos ya tomados.
    const medianoche = Date.parse(await enAsuncion(admin, L, '00:00'));
    for (const duracionMin of [15, 45]) {
      const diferencias = await enS(async (tx) => {
        const disponibles = await consultarDisponibilidad(tx, {
          fecha: L,
          duracionMin,
          sedeId: sede,
          profesionalId: profesional,
        });
        const libres = new Set(disponibles.huecos.map((h) => h.inicio));
        expect(libres.size).toBeGreaterThan(10);
        const distintos: string[] = [];
        for (let minuto = 0; minuto < 24 * 60; minuto += 15) {
          const inicio = new Date(medianoche + minuto * 60_000).toISOString();
          const creado = await seCrea(tx, {
            pacienteId: paciente,
            profesionalId: profesional,
            inicio,
            duracionMin,
            sedeId: sede,
            confirmarPacienteOcupado: true,
          });
          if (creado !== libres.has(inicio)) distintos.push(`${inicio}: crear ${String(creado)}`);
        }
        return distintos;
      });
      expect({ duracionMin, diferencias }).toEqual({ duracionMin, diferencias: [] });
    }
  });

  it('con «Todas» y un profesional en dos sedes el mismo día, tampoco divergen', async () => {
    const { sedeId: otra } = await crearSedeDePrueba(admin, clinicaId, { nombre: 'Norte' });
    await crearHorarioSedeDePrueba(admin, { clinicaId, sedeId: otra, desde: '07:00', hasta: '21:00' });
    const { profesionalId: viajero } = await crearProfesionalDePrueba(admin, { clinicaId });
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId: viajero,
      sedeId: sede,
      dias: [1],
      desde: '08:00',
      hasta: '11:00',
    });
    await crearTramoDePrueba(admin, {
      clinicaId,
      profesionalId: viajero,
      sedeId: otra,
      dias: [1],
      desde: '13:00',
      hasta: '20:00',
    });
    const ambas = (
      await crearUsuarioDePrueba(admin, { clinicaId, rol: 'recepcion', sedeIds: [sede, otra] })
    ).usuarioId;
    const medianoche = Date.parse(await enAsuncion(admin, L, '00:00'));
    const diferencias = await como(api, clinicaId, ambas, async (tx) => {
      await crearTurno(tx, {
        pacienteId: paciente,
        profesionalId: viajero,
        inicio: await enAsuncion(admin, L, '15:00'),
        duracionMin: 60,
        confirmarPacienteOcupado: true,
      });
      const disponibles = await consultarDisponibilidad(tx, {
        fecha: L,
        duracionMin: 30,
        profesionalId: viajero,
      });
      const libres = new Map(disponibles.huecos.map((h) => [h.inicio, h.sedeId]));
      expect(new Set(libres.values())).toEqual(new Set([sede, otra]));
      const distintos: string[] = [];
      for (let minuto = 0; minuto < 24 * 60; minuto += 15) {
        const inicio = new Date(medianoche + minuto * 60_000).toISOString();
        const creado = await seCrea(tx, {
          pacienteId: paciente,
          profesionalId: viajero,
          inicio,
          duracionMin: 30,
          confirmarPacienteOcupado: true,
        });
        if (creado !== libres.has(inicio)) distintos.push(`${inicio}: crear ${String(creado)}`);
      }
      return distintos;
    });
    expect(diferencias).toEqual([]);
  });
});

describe('«no en el pasado» con la hora real', () => {
  it('se agenda desde el comienzo del tramo de 15 minutos en curso; antes, no', async () => {
    // Abierta todo el día, todos los días: el «ahora» de la prueba siempre cae adentro.
    const A = await crearAgendaDePrueba(admin, { desde: '00:00', hasta: '24:00' });
    await como(api, A.clinica.clinicaId, A.recepcion.usuarioId, async (tx) => {
      const { rows } = await tx.execute<{ piso: string }>(
        sql`select date_bin('15 minutes', now(), timestamptz '2000-01-01 00:00:00+00')::text as piso`,
      );
      const piso = new Date(rows[0]!.piso);
      const datos = {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        duracionMin: 15,
        sedeId: A.sedeId,
      };
      expect(await seCrea(tx, { ...datos, inicio: piso })).toBe(true);
      const f = await fallo(
        tx.transaction((sp) =>
          crearTurno(sp, { ...datos, inicio: new Date(piso.getTime() - 15 * 60_000) }),
        ),
      );
      expect(f).toMatchObject({ restriccion: 'turno_en_el_pasado', campo: 'inicio' });
    });
  });
});

describe('zona horaria (America/Asuncion)', () => {
  let A: AgendaDePrueba;
  let D: string;
  const enA = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
    como(api, A.clinica.clinicaId, A.recepcion.usuarioId, fn);

  beforeAll(async () => {
    A = await crearAgendaDePrueba(admin, { desde: '06:00', hasta: '23:45' });
    D = await proximoDia(admin, 4);
  });

  it('un turno a las 23:00 de Asunción es del día D aunque en UTC ya sea el día siguiente', async () => {
    const inicio = await enAsuncion(admin, D, '23:00');
    expect(inicio.slice(0, 10)).toBe(sumarDias(D, 1));
    const id = await enA((tx) =>
      crearTurno(tx, {
        pacienteId: A.pacienteId,
        profesionalId: A.profesionalId,
        inicio,
        duracionMin: 30,
        sedeId: A.sedeId,
      }),
    );
    const delDia = await enA((tx) => consultarAgenda(tx, { desde: D, hasta: D }));
    expect(agendaSchema.parse(delDia)).toEqual(delDia);
    expect(delDia.turnos.map((t) => t.id)).toEqual([id]);
    expect(delDia.turnos[0]?.inicio).toBe(inicio);
    expect(delDia.horarios).toEqual([
      { sedeId: A.sedeId, fecha: D, horaInicio: '06:00', horaFin: '23:45', intervaloMin: 30 },
    ]);
    expect(delDia.profesionales[0]?.tramos).toEqual([
      { fecha: D, sedeId: A.sedeId, horaInicio: '06:00', horaFin: '23:45', sillon: null },
    ]);
    const siguiente = await enA((tx) =>
      consultarAgenda(tx, { desde: sumarDias(D, 1), hasta: sumarDias(D, 1) }),
    );
    expect(siguiente.turnos).toEqual([]);
    // Disponibilidad de D: el último hueco libre de 30 es el pegado (22:30); la de D + 1 empieza a
    // las 06:00 de Asunción.
    const huecosD = await enA((tx) => consultarDisponibilidad(tx, { fecha: D, duracionMin: 30 }));
    expect(huecosD.huecos.at(-1)?.inicio).toBe(await enAsuncion(admin, D, '22:30'));
    const huecosSiguiente = await enA((tx) =>
      consultarDisponibilidad(tx, { fecha: sumarDias(D, 1), duracionMin: 30 }),
    );
    expect(huecosSiguiente.huecos[0]?.inicio).toBe(
      await enAsuncion(admin, sumarDias(D, 1), '06:00'),
    );
  });

  it('«hoy» y «pasado» se cortan en el tramo de 15 minutos en curso de Asunción', async () => {
    const dia = sumarDias(D, 1);
    const ahora = new Date(await enAsuncion(admin, dia, '22:50'));
    const hoy = await enA((tx) =>
      consultarDisponibilidad(tx, { fecha: dia, duracionMin: 30 }, { ahora }),
    );
    expect(hoy.huecos.map((h) => h.inicio)).toEqual([
      await enAsuncion(admin, dia, '22:45'),
      await enAsuncion(admin, dia, '23:00'),
      await enAsuncion(admin, dia, '23:15'),
    ]);
    const ayer = await enA((tx) =>
      consultarDisponibilidad(tx, { fecha: D, duracionMin: 30 }, { ahora }),
    );
    expect(ayer.huecos).toEqual([]);
    const manana = await enA((tx) =>
      consultarDisponibilidad(tx, { fecha: sumarDias(dia, 1), duracionMin: 30 }, { ahora }),
    );
    expect(manana.huecos[0]?.inicio).toBe(await enAsuncion(admin, sumarDias(dia, 1), '06:00'));
  });
});
