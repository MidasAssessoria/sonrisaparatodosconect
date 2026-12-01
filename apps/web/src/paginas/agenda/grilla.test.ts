import { describe, expect, it } from 'vitest';
import {
  agendaDe,
  AHORA_AGENDA,
  DIA_AGENDA,
  IDS,
  IDS_AGENDA,
  turnoDe,
} from '../../test/fabricas.js';
import { alto, armarDia, arriba, complemento, PX_POR_MINUTO } from './grilla.js';
import { diaDe, instanteDe, lunesDe, minutosDelDia, redondearA15, textoDia } from './tiempo.js';

const ZONA = 'America/Asuncion';
const AYER = new Date('2026-11-30T13:00:00Z');

describe('agenda: cuentas de la grilla del día', () => {
  it('una columna por profesional que atiende ese día, con el horario de la sede', () => {
    const dia = armarDia(agendaDe(), DIA_AGENDA, ZONA, AYER);
    expect(dia.inicio).toBe(8 * 60);
    expect(dia.fin).toBe(18 * 60);
    expect(dia.intervalo).toBe(30);
    expect(dia.columnas.map((c) => c.profesional.nombre)).toEqual([
      'Dra. Marta Acosta',
      'Dr. Esteban Rojas',
    ]);
  });

  it('quien no tiene tramo ni turnos ese día no tiene columna', () => {
    const agenda = agendaDe();
    agenda.profesionales[1]!.tramos = [];
    agenda.turnos = agenda.turnos.filter((t) => t.profesional.id !== IDS_AGENDA.rojas);
    const dia = armarDia(agenda, DIA_AGENDA, ZONA, AYER);
    expect(dia.columnas.map((c) => c.profesional.id)).toEqual([IDS_AGENDA.acosta]);
  });

  it('posición y alto de cada turno por hora de inicio y duración', () => {
    const dia = armarDia(agendaDe(), DIA_AGENDA, ZONA, AYER);
    const [acosta, rojas] = dia.columnas;
    const ana = acosta!.turnos.find((t) => t.id === IDS_AGENDA.turnoAna)!;
    // 9:00 a 9:30: una hora después del inicio de la grilla, 30 minutos de alto.
    expect(arriba(dia, ana.desde)).toBe(60 * PX_POR_MINUTO);
    expect(alto(ana.desde, ana.hasta)).toBe(30 * PX_POR_MINUTO);
    const lucia = rojas!.turnos[0]!;
    expect(arriba(dia, lucia.desde)).toBe(120 * PX_POR_MINUTO);
    expect(alto(lucia.desde, lucia.hasta)).toBe(60 * PX_POR_MINUTO);
  });

  it('el turno pegado al cierre termina justo al pie de la grilla', () => {
    const dia = armarDia(agendaDe(), DIA_AGENDA, ZONA, AYER);
    const mateo = dia.columnas[0]!.turnos.find((t) => t.id === IDS_AGENDA.turnoMateo)!;
    expect(arriba(dia, mateo.desde) + alto(mateo.desde, mateo.hasta)).toBe(
      alto(dia.inicio, dia.fin),
    );
  });

  it('las franjas fuera del tramo del profesional y sus bloqueos quedan marcadas', () => {
    const dia = armarDia(agendaDe(), DIA_AGENDA, ZONA, AYER);
    const [acosta, rojas] = dia.columnas;
    // Acosta atiende de 8 a 12 y de 14 a 18: fuera, de 12 a 14.
    expect(acosta!.fuera).toEqual([{ desde: 12 * 60, hasta: 14 * 60 }]);
    // Rojas de 9 a 18: fuera, de 8 a 9; bloqueo de 13 a 14 (16:00Z a 17:00Z).
    expect(rojas!.fuera).toEqual([{ desde: 8 * 60, hasta: 9 * 60 }]);
    expect(rojas!.bloqueos).toEqual([{ desde: 13 * 60, hasta: 14 * 60, motivo: 'Curso' }]);
  });

  it('los huecos libres respetan tramos, bloqueos, turnos y la hora actual', () => {
    const dia = armarDia(agendaDe(), DIA_AGENDA, ZONA, AYER);
    const [acosta, rojas] = dia.columnas;
    const inicios = (c: typeof acosta) => c!.huecos.map((h) => h.inicio / 60);
    // Acosta: 8:00, 8:30, (9:00 ocupado por Ana), 9:30 … 11:30, 14:00 … 17:00 (17:30 Mateo).
    expect(inicios(acosta)).toEqual([
      8, 8.5, 9.5, 10, 10.5, 11, 11.5, 14, 14.5, 15, 15.5, 16, 16.5, 17,
    ]);
    // Rojas: desde las 9, sin 10 a 11 (Lucía) ni 13 a 14 (bloqueo).
    expect(inicios(rojas)).not.toContain(10);
    expect(inicios(rojas)).not.toContain(10.5);
    expect(inicios(rojas)).not.toContain(13);
    expect(inicios(rojas)).toContain(9);
    expect(acosta!.huecos[0]).toMatchObject({
      sedeId: IDS.sedeCentro,
      sillonId: IDS_AGENDA.sillon1,
    });
    // Hoy a las 10:10: el primer hueco es el tramo en curso (10:00) y no antes.
    const hoy = armarDia(agendaDe(), DIA_AGENDA, ZONA, AHORA_AGENDA);
    expect(hoy.columnas[0]!.huecos[0]!.inicio).toBe(10 * 60);
  });

  it('un turno a media hora corre el hueco del renglón al cuarto libre', () => {
    const agenda = agendaDe({
      turnos: [
        turnoDe({ inicio: '2026-12-01T11:00:00Z', fin: '2026-12-01T11:15:00Z', duracionMin: 15 }),
      ],
    });
    const dia = armarDia(agenda, DIA_AGENDA, ZONA, AYER);
    const h = dia.columnas[0]!.huecos.find((x) => x.bloque === 8 * 60)!;
    expect(h.inicio).toBe(8 * 60 + 15);
  });

  it('los cancelados y ausentes no ocupan el hueco', () => {
    const agenda = agendaDe({ turnos: [turnoDe({ estado: 'ausente' })] });
    const dia = armarDia(agenda, DIA_AGENDA, ZONA, AYER);
    expect(dia.columnas[0]!.huecos.map((h) => h.inicio)).toContain(9 * 60);
  });

  it('un turno inactivo no tapa al activo del mismo horario ni al hueco que liberó (en cualquier orden)', () => {
    const ausente = turnoDe({ estado: 'ausente' });
    const activo = turnoDe({
      id: IDS_AGENDA.turnoNuevo,
      paciente: {
        id: IDS_AGENDA.turnoNuevo,
        nombre: 'Rosa Duarte',
        telefono: null,
        conAlerta: false,
      },
    });
    for (const turnos of [
      [ausente, activo],
      [activo, ausente],
    ]) {
      const dia = armarDia(agendaDe({ turnos }), DIA_AGENDA, ZONA, AYER);
      const col = dia.columnas[0]!;
      expect(col.turnos.find((t) => t.id === activo.id)!.carril).toBe('principal');
      expect(col.turnos.find((t) => t.id === ausente.id)!.carril).toBe('lateral');
    }
    // Solo el ausente: el hueco de las 9:00 queda libre y en el carril principal.
    const dia = armarDia(agendaDe({ turnos: [ausente] }), DIA_AGENDA, ZONA, AYER);
    const col = dia.columnas[0]!;
    expect(col.huecos.find((h) => h.bloque === 9 * 60)).toMatchObject({
      inicio: 9 * 60,
      carril: 'principal',
    });
    expect(col.turnos[0]!.carril).toBe('lateral');
    // Sin nada encima, todo a lo ancho.
    expect(col.huecos.find((h) => h.bloque === 8 * 60)!.carril).toBe('completo');
  });

  it('con un intervalo que no es múltiplo de 15, los huecos igual empiezan en pasos de 15', () => {
    const agenda = agendaDe({ turnos: [] });
    agenda.horarios = agenda.horarios.map((h) => ({ ...h, intervaloMin: 20 }));
    const dia = armarDia(agenda, DIA_AGENDA, ZONA, AYER);
    expect(dia.intervalo).toBe(20);
    expect(dia.pasoHueco).toBe(15);
    const inicios = dia.columnas[0]!.huecos.map((h) => h.inicio);
    expect(inicios.length).toBeGreaterThan(0);
    expect(inicios.every((m) => m % 15 === 0)).toBe(true);
    expect(inicios.slice(0, 3)).toEqual([8 * 60, 8 * 60 + 15, 8 * 60 + 30]);
  });

  it('un tramo más largo que el horario de la sede se recorta: sin huecos fuera de horario', () => {
    const agenda = agendaDe({ turnos: [] });
    agenda.profesionales = [
      {
        ...agenda.profesionales[0]!,
        tramos: [
          {
            fecha: DIA_AGENDA,
            sedeId: IDS.sedeCentro,
            horaInicio: '07:00',
            horaFin: '19:00',
            sillon: null,
          },
        ],
      },
    ];
    const dia = armarDia(agenda, DIA_AGENDA, ZONA, AYER);
    const col = dia.columnas[0]!;
    const inicios = col.huecos.map((h) => h.inicio);
    expect(Math.min(...inicios)).toBe(8 * 60);
    expect(Math.max(...inicios)).toBe(17 * 60 + 30);
    expect(col.fuera).toEqual([
      { desde: 7 * 60, hasta: 8 * 60 },
      { desde: 18 * 60, hasta: 19 * 60 },
    ]);
  });

  it('sin horario ese día: la sede no abre', () => {
    const dia = armarDia(
      agendaDe({ horarios: [], profesionales: [], turnos: [] }),
      DIA_AGENDA,
      ZONA,
      AYER,
    );
    expect(dia.abierto).toBe(false);
    expect(dia.columnas).toEqual([]);
  });

  it('complemento de franjas', () => {
    expect(
      complemento(0, 100, [
        { desde: 10, hasta: 20 },
        { desde: 15, hasta: 30 },
      ]),
    ).toEqual([
      { desde: 0, hasta: 10 },
      { desde: 30, hasta: 100 },
    ]);
    expect(complemento(0, 100, [])).toEqual([{ desde: 0, hasta: 100 }]);
  });
});

describe('agenda: fechas en la zona de la clínica', () => {
  it('un turno de las 23:00 de Asunción es de ese día, aunque en UTC ya sea mañana', () => {
    expect(diaDe('2026-12-02T02:00:00Z', ZONA)).toBe('2026-12-01');
    expect(minutosDelDia('2026-12-02T02:00:00Z', ZONA)).toBe(23 * 60);
    expect(instanteDe('2026-12-01', 23 * 60, ZONA)).toBe('2026-12-02T02:00:00Z');
    expect(instanteDe('2026-12-01', 9 * 60 + 15, ZONA)).toBe('2026-12-01T12:15:00Z');
  });

  it('semana desde el lunes, duración redondeada a 15 y textos de día', () => {
    expect(lunesDe('2026-12-01')).toBe('2026-11-30');
    expect(lunesDe('2026-12-06')).toBe('2026-11-30');
    expect(lunesDe('2026-11-30')).toBe('2026-11-30');
    expect(redondearA15(50)).toBe(60);
    expect(redondearA15(45)).toBe(45);
    expect(redondearA15(5)).toBe(15);
    expect(redondearA15(600)).toBe(480);
    expect(textoDia('2026-12-01')).toBe('mar 1 de dic');
  });
});
