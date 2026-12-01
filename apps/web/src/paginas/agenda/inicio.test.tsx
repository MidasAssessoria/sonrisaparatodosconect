import type { TurnoDetalle } from '@conecta/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  agendaDe,
  AHORA_AGENDA,
  IDS,
  IDS_AGENDA,
  montar,
  opcionesDe,
  PERMISOS_ADMINISTRACION,
  PERMISOS_LECTURA_SEDES,
  PERMISOS_RECEPCION,
  ROL_LECTURA_SEDES,
  ROL_RECEPCION,
  ROL_SESION_ADMINISTRACION,
  turnoDe,
  turnoDetalleDe,
  TURNO_LUCIA,
  TURNO_MATEO,
  type PedidoRegistrado,
} from '../../test/fabricas.js';

const RECEPCION = { permisos: PERMISOS_RECEPCION, rol: ROL_RECEPCION };

const pedidosAgenda = (pedidos: PedidoRegistrado[]) =>
  pedidos.filter((p) => p.metodo === 'GET' && p.url.pathname === '/api/v1/agenda');

afterEach(() => {
  vi.useRealTimers();
});

describe('Inicio v1: turnos de hoy', () => {
  it('cuenta atendidos y por atender y avanza un paso desde la fila', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AHORA_AGENDA);
    let turnos = [
      turnoDe(),
      TURNO_LUCIA,
      TURNO_MATEO,
      turnoDe({
        id: IDS_AGENDA.turnoNuevo,
        estado: 'atendida',
        inicio: '2026-12-01T11:00:00Z',
        fin: '2026-12-01T11:30:00Z',
      }),
      turnoDe({ id: IDS_AGENDA.limpieza, estado: 'cancelada' }),
    ];
    const f = montar(
      {
        'GET /agenda': () => ({ cuerpo: agendaDe({ turnos }) }),
        'POST /turnos/:id/estado': ({ cuerpo }) => {
          const estado = (cuerpo as { estado: TurnoDetalle['estado'] }).estado;
          turnos = turnos.map((t) => (t.id === IDS_AGENDA.turnoAna ? { ...t, estado } : t));
          return { cuerpo: turnoDetalleDe({ estado }) };
        },
      },
      '/',
      RECEPCION,
    );
    const seccion = within(await screen.findByRole('region', { name: 'Turnos de hoy' }));
    // Los cancelados no cuentan: 4 turnos, 1 atendido, 3 por atender.
    expect(await seccion.findByText('1 atendido · 3 por atender')).toBeInTheDocument();
    const lista = within(seccion.getByRole('list', { name: 'Turnos de hoy' }));
    expect(lista.getAllByRole('listitem').map((li) => li.textContent?.split(/[A-Z]/)[0])).toEqual([
      '8:00',
      '9:00',
      '10:00',
      '17:30',
    ]);
    expect(lista.getByText('Online')).toBeInTheDocument();
    // El atendido no tiene botón (no hay «Cobrar» hasta que llegue Caja).
    expect(lista.queryByRole('button', { name: /Cobrar/ })).toBeNull();
    expect(lista.getByRole('button', { name: 'Confirmar: Lucía Benítez' })).toBeInTheDocument();

    fireEvent.click(lista.getByRole('button', { name: 'Pasar a sala: Ana Giménez' }));
    expect(
      await lista.findByRole('button', { name: 'Marcar atendida: Ana Giménez' }),
    ).toBeInTheDocument();
    expect(f.pedidos.find((p) => p.metodo === 'POST')?.cuerpo).toEqual({
      estado: 'en sala',
      motivo: null,
    });
    // La agenda de hoy se pidió de la sede activa.
    expect(Object.fromEntries(pedidosAgenda(f.pedidos)[0]!.url.searchParams)).toEqual({
      desde: '2026-12-01',
      hasta: '2026-12-01',
      sedeId: IDS.sedeCentro,
    });
  });

  it('tocar el paciente abre el turno en la agenda', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AHORA_AGENDA);
    montar(
      {
        'GET /agenda': { cuerpo: agendaDe() },
        'GET /agenda/opciones': { cuerpo: opcionesDe() },
        'GET /turnos/:id': { cuerpo: turnoDetalleDe() },
      },
      '/',
      RECEPCION,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Ana Giménez' }));
    expect(await screen.findByRole('dialog', { name: 'Ana Giménez' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Agenda', level: 1 })).toBeInTheDocument();
  });

  it('sin agenda:editar no hay botón de avance; sin agenda:ver no aparece ni se pide', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(AHORA_AGENDA);
    montar({ 'GET /agenda': { cuerpo: agendaDe() } }, '/', {
      permisos: PERMISOS_ADMINISTRACION,
      rol: ROL_SESION_ADMINISTRACION,
    });
    const seccion = within(await screen.findByRole('region', { name: 'Turnos de hoy' }));
    await seccion.findByText('0 atendidos · 3 por atender');
    expect(seccion.queryByRole('button', { name: /Pasar a sala|Confirmar/ })).toBeNull();
  });

  it('sin agenda:ver no aparece ni se pide', async () => {
    const f = montar({}, '/', { permisos: PERMISOS_LECTURA_SEDES, rol: ROL_LECTURA_SEDES });
    await screen.findByRole('heading', { name: "Mba'éichapa, Lorena" });
    expect(screen.queryByRole('region', { name: 'Turnos de hoy' })).toBeNull();
    expect(pedidosAgenda(f.pedidos)).toHaveLength(0);
    // Tampoco en el menú.
    expect(screen.queryByRole('link', { name: 'Agenda' })).toBeNull();
  });

  it('hoy vacío: lo dice con una frase que orienta', async () => {
    montar({}, '/', RECEPCION);
    expect(await screen.findByText('Hoy no hay turnos.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Agenda' })[0]).toHaveAttribute('href', '/agenda');
  });
});

describe('Zona horaria: la de la clínica, no la del navegador', () => {
  const tzPrevia = process.env['TZ'];
  afterEach(() => {
    if (tzPrevia === undefined) delete process.env['TZ'];
    else process.env['TZ'] = tzPrevia;
  });

  it('un turno de las 23:00 de Asunción con la tablet en Tokio', async () => {
    process.env['TZ'] = 'Asia/Tokyo';
    vi.useFakeTimers({ toFake: ['Date'] });
    // 19:00 del 1/12 en Asunción; en Tokio ya son las 7:00 del 2/12.
    vi.setSystemTime(new Date('2026-12-01T22:00:00Z'));
    expect(new Date().getHours()).toBe(7);
    expect(new Date().getDate()).toBe(2);

    const tarde = turnoDe({
      inicio: '2026-12-02T02:00:00Z',
      fin: '2026-12-02T02:30:00Z',
    });
    const f = montar(
      {
        'GET /agenda': {
          cuerpo: agendaDe({
            horarios: [
              {
                sedeId: IDS.sedeCentro,
                fecha: '2026-12-01',
                horaInicio: '18:00',
                horaFin: '23:30',
                intervaloMin: 30,
              },
            ],
            profesionales: [
              {
                ...agendaDe().profesionales[0]!,
                tramos: [
                  {
                    fecha: '2026-12-01',
                    sedeId: IDS.sedeCentro,
                    horaInicio: '18:00',
                    horaFin: '23:30',
                    sillon: { id: IDS_AGENDA.sillon1, nombre: 'Sillón 1' },
                  },
                ],
              },
            ],
            turnos: [tarde],
          }),
        },
        'GET /agenda/opciones': { cuerpo: opcionesDe() },
      },
      '/',
      RECEPCION,
    );
    const seccion = within(await screen.findByRole('region', { name: 'Turnos de hoy' }));
    expect(await seccion.findByText('23:00')).toBeInTheDocument();
    expect(pedidosAgenda(f.pedidos)[0]!.url.searchParams.get('desde')).toBe('2026-12-01');

    // En la agenda del día: el turno va a las 23:00 del 1/12 y la línea de ahora a las 19:00.
    fireEvent.click(seccion.getByRole('button', { name: 'Ver agenda' }));
    const turno = await screen.findByRole('button', { name: /^Ana Giménez, 23:00 a 23:30/ });
    // 23:00 son 300 minutos después de las 18:00.
    expect(turno).toHaveStyle({ top: '900px' });
    await waitFor(() => expect(screen.getByRole('note')).toHaveTextContent('Ahora, 19:00'));
  });
});
