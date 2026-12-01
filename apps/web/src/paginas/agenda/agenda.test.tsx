import type { CrearTurno, TurnoDetalle } from '@conecta/shared';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACOSTA_AGENDA,
  agendaDe,
  AHORA_AGENDA,
  IDS,
  IDS_AGENDA,
  IDS_PACIENTES,
  matriz,
  montar,
  opcionesDe,
  PERMISOS_ODONTOLOGO,
  PERMISOS_RECEPCION,
  resumenDe,
  ROJAS_AGENDA,
  ROL_ODONTOLOGO,
  ROL_RECEPCION,
  simularPantalla,
  turnoDe,
  turnoDetalleDe,
  TURNO_LUCIA,
  TURNO_MATEO,
  type PedidoRegistrado,
  type RespuestaFalsa,
} from '../../test/fabricas.js';

type Manejador = (p: { url: URL; cuerpo: unknown }) => RespuestaFalsa | undefined;

const RECEPCION = { permisos: PERMISOS_RECEPCION, rol: ROL_RECEPCION };

/** Agenda del rango pedido (con los datos del 1/12) y las opciones del formulario. */
function rutasAgenda(extra: Record<string, Manejador | RespuestaFalsa> = {}) {
  return {
    // Un día: el horario y los tramos de ese día. Una semana: solo el martes 1/12 abre.
    'GET /agenda': (({ url }) => {
      const desde = url.searchParams.get('desde') ?? '';
      const hasta = url.searchParams.get('hasta') ?? '';
      return {
        cuerpo:
          desde === hasta
            ? agendaDe({ desde, hasta })
            : agendaDe({
                desde,
                hasta,
                horarios: agendaDe().horarios,
                profesionales: agendaDe().profesionales,
              }),
      };
    }) as Manejador,
    'GET /agenda/opciones': { cuerpo: opcionesDe() },
    'GET /disponibilidad': { cuerpo: { huecos: [] } },
    'GET /buscar': { cuerpo: { pacientes: [resumenDe()] } },
    ...extra,
  };
}

const pedidosA = (pedidos: PedidoRegistrado[], metodo: string, ruta: RegExp) =>
  pedidos.filter((p) => p.metodo === metodo && ruta.test(p.url.pathname));

async function grilla() {
  return screen.findByRole('region', { name: 'Turnos de Dra. Marta Acosta' });
}

async function abrirTurno(nombre: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: nombre }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(AHORA_AGENDA);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Agenda: día', () => {
  it('una columna por profesional, turnos por hora y duración, franjas, bloqueos y «ahora»', async () => {
    const f = montar(rutasAgenda(), '/agenda', RECEPCION);
    const acosta = within(await grilla());
    const rojas = within(screen.getByRole('region', { name: 'Turnos de Dr. Esteban Rojas' }));

    // Cabecera con el sillón del tramo.
    expect(screen.getByText(/Sillón 1 · 8:00 a 12:00/)).toBeInTheDocument();

    const ana = acosta.getByRole('button', { name: /^Ana Giménez, 9:00 a 9:30, Confirmada/ });
    expect(ana).toHaveStyle({ top: '180px', height: '90px' });
    expect(within(ana).getByText('Confirmada')).toBeInTheDocument();
    expect(within(ana).getByText('9:00 · Limpieza dental')).toBeInTheDocument();

    const lucia = rojas.getByRole('button', { name: /^Lucía Benítez, 10:00 a 11:00, Agendada/ });
    expect(lucia).toHaveStyle({ top: '360px', height: '180px' });
    expect(lucia).toHaveAccessibleName(/Tiene alertas clínicas, Online/);
    expect(within(lucia).getByText('Online')).toBeInTheDocument();
    expect(within(lucia).getByRole('img', { name: 'Tiene alertas clínicas' })).toBeInTheDocument();

    // Pegado al cierre: termina al pie de la grilla (10 horas = 1800 px).
    const mateo = acosta.getByRole('button', { name: /^Mateo Giménez, 17:30 a 18:00/ });
    expect(mateo).toHaveStyle({ top: '1710px', height: '90px' });

    // Fuera del tramo (Acosta, 12 a 14) y bloqueo (Rojas, 13 a 14).
    const fueraAcosta = (await grilla()).querySelectorAll('[data-franja="fuera"]');
    expect(fueraAcosta).toHaveLength(1);
    expect(fueraAcosta[0]).toHaveStyle({ top: '720px', height: '360px' });
    const bloqueo = rojas.getByText('Bloqueado: Curso').closest('[data-franja="bloqueo"]');
    expect(bloqueo).toHaveStyle({ top: '900px', height: '180px' });

    // Hoy: línea de ahora a las 10:10.
    expect(screen.getByRole('note')).toHaveTextContent('Ahora, 10:10');
    // 10:10 son 130 minutos después de las 8:00.
    expect(screen.getByRole('note')).toHaveStyle({ top: '390px' });

    // Sin «Todas», la agenda se pide con la sede activa y sin cancelados.
    const [pedido] = pedidosA(f.pedidos, 'GET', /\/agenda$/);
    expect(Object.fromEntries(pedido!.url.searchParams)).toEqual({
      desde: '2026-12-01',
      hasta: '2026-12-01',
      sedeId: IDS.sedeCentro,
    });
  });

  it('otro día: sin línea de «ahora»; ‹ › y Hoy navegan', async () => {
    const f = montar(rutasAgenda(), '/agenda?fecha=2026-12-02', RECEPCION);
    await grilla();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('heading', { name: 'miércoles 2 de diciembre de 2026' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Día siguiente' }));
    await waitFor(() =>
      expect(
        pedidosA(f.pedidos, 'GET', /\/agenda$/).some(
          (p) => p.url.searchParams.get('desde') === '2026-12-03',
        ),
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hoy' }));
    expect(await screen.findByRole('note')).toHaveTextContent('Ahora, 10:10');
  });

  it('un día sin horario muestra que la sede no abre', async () => {
    montar(
      rutasAgenda({
        'GET /agenda': {
          cuerpo: agendaDe({ horarios: [], profesionales: [], turnos: [] }),
        },
      }),
      '/agenda',
      RECEPCION,
    );
    expect(await screen.findByText('La sede no abre este día.')).toBeInTheDocument();
  });
});

describe('Agenda: nuevo turno', () => {
  it('tocar un hueco abre el formulario con profesional, sede y hora; propone la duración y muestra los libres', async () => {
    const f = montar(
      rutasAgenda({
        'GET /disponibilidad': ({ url }) => ({
          cuerpo: {
            huecos: ['14:00', '14:15', '14:30'].map((h) => {
              const [hh, mm] = h.split(':').map(Number) as [number, number];
              const inicio = new Date(Date.UTC(2026, 11, 1, hh + 3, mm));
              const dur = Number(url.searchParams.get('duracionMin'));
              return {
                profesionalId: IDS_AGENDA.rojas,
                sedeId: IDS.sedeCentro,
                sillonId: IDS_AGENDA.sillon2,
                inicio: inicio.toISOString(),
                fin: new Date(inicio.getTime() + dur * 60_000).toISOString(),
              };
            }),
          },
        }),
        'POST /turnos': ({ cuerpo }) => {
          const c = cuerpo as CrearTurno;
          return {
            estado: 201,
            cuerpo: turnoDe({
              id: IDS_AGENDA.turnoNuevo,
              profesional: ROJAS_AGENDA,
              inicio: c.inicio,
              fin: new Date(Date.parse(c.inicio) + c.duracionMin * 60_000).toISOString(),
              duracionMin: c.duracionMin,
            }),
          };
        },
      }),
      '/agenda',
      RECEPCION,
    );
    await grilla();
    fireEvent.click(
      screen.getByRole('button', { name: 'Agendar con Dr. Esteban Rojas a las 14:00' }),
    );
    const hoja = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    expect(hoja.getByLabelText(/^Profesional/)).toHaveValue(IDS_AGENDA.rojas);
    expect(hoja.getByLabelText(/^Sede/)).toHaveValue(IDS.sedeCentro);
    expect(hoja.getByLabelText(/^Fecha/)).toHaveValue('2026-12-01');
    expect(hoja.getByLabelText(/^Hora(?!rios)/)).toHaveValue('14:00');

    // Disponibilidad del día para ese profesional; la hora elegida está libre.
    expect(await hoja.findByRole('button', { name: 'Elegir las 14:15' })).toBeInTheDocument();
    expect(hoja.getByText('Ese horario está libre.')).toBeInTheDocument();
    const [consulta] = pedidosA(f.pedidos, 'GET', /\/disponibilidad$/);
    expect(Object.fromEntries(consulta!.url.searchParams)).toEqual({
      fecha: '2026-12-01',
      duracionMin: '30',
      sedeId: IDS.sedeCentro,
      profesionalId: IDS_AGENDA.rojas,
    });

    // El tratamiento propone su duración redondeada hacia arriba a 15 (50 → 60).
    fireEvent.change(hoja.getByLabelText(/^Tratamiento/), {
      target: { value: IDS_AGENDA.conducto },
    });
    expect(hoja.getByLabelText(/^Duración/)).toHaveValue('60');
    expect(hoja.getByText('Propuesta del tratamiento: 1 h')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        pedidosA(f.pedidos, 'GET', /\/disponibilidad$/).some(
          (p) => p.url.searchParams.get('duracionMin') === '60',
        ),
      ).toBe(true),
    );

    // Una hora sin lugar avisa antes de mandar.
    fireEvent.change(hoja.getByLabelText(/^Hora(?!rios)/), { target: { value: '15:00' } });
    expect(
      await hoja.findByText(
        'A esa hora no hay lugar según la agenda. Elegí uno de los horarios libres.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(hoja.getByRole('button', { name: 'Elegir las 14:00' }));
    expect(hoja.getByLabelText(/^Hora(?!rios)/)).toHaveValue('14:00');

    // Sin paciente no manda nada.
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar turno' }));
    expect(await hoja.findByText('Elegí el paciente.')).toBeInTheDocument();
    expect(pedidosA(f.pedidos, 'POST', /\/turnos$/)).toHaveLength(0);

    fireEvent.change(hoja.getByLabelText(/^Paciente/), { target: { value: 'ana' } });
    fireEvent.click(await hoja.findByRole('button', { name: 'Elegir a Ana Giménez' }));
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar turno' }));

    expect(await screen.findByText('Turno agendado.')).toBeInTheDocument();
    const [alta] = pedidosA(f.pedidos, 'POST', /\/turnos$/);
    expect(alta!.cuerpo).toEqual({
      sedeId: IDS.sedeCentro,
      pacienteId: IDS_PACIENTES.ana,
      profesionalId: IDS_AGENDA.rojas,
      tratamientoId: IDS_AGENDA.conducto,
      sillonId: null,
      inicio: '2026-12-01T17:00:00Z',
      duracionMin: 60,
      nota: null,
      confirmarPacienteOcupado: false,
    });
    expect(screen.queryByRole('dialog', { name: 'Nuevo turno' })).toBeNull();
  });

  async function completarYEnviar() {
    await grilla();
    fireEvent.click(
      screen.getByRole('button', { name: 'Agendar con Dr. Esteban Rojas a las 14:00' }),
    );
    const hoja = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    fireEvent.change(hoja.getByLabelText(/^Paciente/), { target: { value: 'ana' } });
    fireEvent.click(await hoja.findByRole('button', { name: 'Elegir a Ana Giménez' }));
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar turno' }));
    return hoja;
  }

  it('409 de superposición: muestra el mensaje de la API', async () => {
    montar(
      rutasAgenda({
        'POST /turnos': {
          estado: 409,
          cuerpo: {
            codigo: 'conflicto',
            mensaje: 'Ese horario ya está ocupado: Dr. Rojas atiende de 14:00 a 14:30.',
          },
        },
      }),
      '/agenda',
      RECEPCION,
    );
    const hoja = await completarYEnviar();
    expect(
      await hoja.findByText('Ese horario ya está ocupado: Dr. Rojas atiende de 14:00 a 14:30.'),
    ).toBeInTheDocument();
    expect(hoja.queryByRole('button', { name: 'Agendar igual' })).toBeNull();
  });

  it('409 de paciente ocupado: muestra el otro turno y «Agendar igual» confirma', async () => {
    const f = montar(
      rutasAgenda({
        'POST /turnos': ({ cuerpo }) =>
          (cuerpo as CrearTurno).confirmarPacienteOcupado
            ? { estado: 201, cuerpo: turnoDe({ id: IDS_AGENDA.turnoNuevo }) }
            : {
                estado: 409,
                cuerpo: {
                  codigo: 'conflicto',
                  mensaje: 'Ana ya tiene un turno que se pisa con este.',
                  detalles: [
                    { campo: 'confirmarPacienteOcupado', mensaje: 'Confirmá para agendar igual.' },
                  ],
                  existente: turnoDe(),
                },
              },
      }),
      '/agenda',
      RECEPCION,
    );
    const hoja = await completarYEnviar();
    expect(await hoja.findByText('Ana ya tiene un turno que se pisa con este.')).toBeVisible();
    expect(
      hoja.getByText('Ana Giménez ya tiene turno con Dra. Marta Acosta de 9:00 a 9:30.'),
    ).toBeInTheDocument();
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar igual' }));
    expect(await screen.findByText('Turno agendado.')).toBeInTheDocument();
    const altas = pedidosA(f.pedidos, 'POST', /\/turnos$/);
    expect(altas.map((p) => (p.cuerpo as CrearTurno).confirmarPacienteOcupado)).toEqual([
      false,
      true,
    ]);
  });

  it('400 por campo: el error queda en su campo', async () => {
    montar(
      rutasAgenda({
        'POST /turnos': {
          estado: 400,
          cuerpo: {
            codigo: 'datos_invalidos',
            mensaje: 'Revisá los datos.',
            detalles: [{ campo: 'inicio', mensaje: 'A esa hora la sede está cerrada.' }],
          },
        },
      }),
      '/agenda',
      RECEPCION,
    );
    const hoja = await completarYEnviar();
    expect(await hoja.findByText('A esa hora la sede está cerrada.')).toBeInTheDocument();
    expect(hoja.getByLabelText(/^Hora(?!rios)/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('no deja elegir una hora pasada', async () => {
    const f = montar(rutasAgenda(), '/agenda', RECEPCION);
    await grilla();
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo turno' }));
    const hoja = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    fireEvent.change(hoja.getByLabelText(/^Paciente/), { target: { value: 'ana' } });
    fireEvent.click(await hoja.findByRole('button', { name: 'Elegir a Ana Giménez' }));
    fireEvent.change(hoja.getByLabelText(/^Profesional/), {
      target: { value: IDS_AGENDA.acosta },
    });
    fireEvent.change(hoja.getByLabelText(/^Hora(?!rios)/), { target: { value: '09:45' } });
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar turno' }));
    expect(await hoja.findByText('Ese horario ya pasó. Elegí uno desde ahora.')).toBeVisible();
    // 10:00 es el tramo de 15 minutos en curso (10:10): se puede.
    fireEvent.change(hoja.getByLabelText(/^Hora(?!rios)/), { target: { value: '10:07' } });
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar turno' }));
    expect(await hoja.findByText('La hora va en pasos de 15 minutos.')).toBeVisible();
    expect(pedidosA(f.pedidos, 'POST', /\/turnos$/)).toHaveLength(0);
  });

  it('con «Todas las sedes»: pide sin sede, diferencia la sede de cada turno y crea sin sedeId', async () => {
    const f = montar(
      rutasAgenda({
        'POST /turnos': { estado: 201, cuerpo: turnoDe({ id: IDS_AGENDA.turnoNuevo }) },
      }),
      '/agenda',
      {
        ...RECEPCION,
        sedes: [
          { id: IDS.sedeCentro, nombre: 'Centro', estado: 'abierta', color: null },
          { id: IDS.sedeNorte, nombre: 'Norte', estado: 'abierta', color: null },
        ],
        sedeDefectoId: null,
        puedeVerTodasLasSedes: true,
      },
    );
    const acosta = within(await grilla());
    expect(
      acosta.getByRole('button', { name: /^Ana Giménez, 9:00 a 9:30, .*Centro$/ }),
    ).toBeInTheDocument();
    for (const ruta of [/\/agenda$/, /\/agenda\/opciones$/]) {
      expect(pedidosA(f.pedidos, 'GET', ruta)[0]!.url.searchParams.has('sedeId')).toBe(false);
    }

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo turno' }));
    const hoja = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    expect(hoja.getByLabelText(/^Sede/)).toHaveValue('');
    expect(hoja.getByRole('option', { name: 'Donde atienda ese día' })).toBeInTheDocument();
    expect(hoja.getByLabelText(/^Sillón/)).toBeDisabled();
    fireEvent.change(hoja.getByLabelText(/^Paciente/), { target: { value: 'ana' } });
    fireEvent.click(await hoja.findByRole('button', { name: 'Elegir a Ana Giménez' }));
    fireEvent.change(hoja.getByLabelText(/^Profesional/), {
      target: { value: IDS_AGENDA.acosta },
    });
    fireEvent.change(hoja.getByLabelText(/^Hora(?!rios)/), { target: { value: '15:00' } });
    // La disponibilidad tampoco lleva sede.
    await waitFor(() =>
      expect(pedidosA(f.pedidos, 'GET', /\/disponibilidad$/)).not.toHaveLength(0),
    );
    expect(pedidosA(f.pedidos, 'GET', /\/disponibilidad$/)[0]!.url.searchParams.has('sedeId')).toBe(
      false,
    );
    fireEvent.click(hoja.getByRole('button', { name: 'Agendar turno' }));
    expect(await screen.findByText('Turno agendado.')).toBeInTheDocument();
    const [alta] = pedidosA(f.pedidos, 'POST', /\/turnos$/);
    expect(alta!.cuerpo).toMatchObject({
      sedeId: null,
      sillonId: null,
      inicio: '2026-12-01T18:00:00Z',
    });
  });

  it('sin agenda:crear no hay huecos ni «Nuevo turno»', async () => {
    montar(rutasAgenda(), '/agenda', {
      permisos: matriz([
        ['inicio', ['ver']],
        ['agenda', ['ver']],
      ]),
      rol: ROL_RECEPCION,
    });
    await grilla();
    expect(screen.queryByRole('button', { name: /^Agendar con/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nuevo turno' })).toBeNull();
  });
});

describe('Agenda: detalle y estados', () => {
  /** Detalle que responde la API con el estado como quedó. */
  function rutasDetalle(inicial: TurnoDetalle) {
    let actual = inicial;
    return rutasAgenda({
      'GET /turnos/:id': () => ({ cuerpo: actual }),
      'POST /turnos/:id/estado': ({ cuerpo }) => {
        const c = cuerpo as { estado: TurnoDetalle['estado']; motivo: string | null };
        actual = {
          ...actual,
          estado: c.estado,
          estados: [
            ...actual.estados,
            {
              estadoAnterior: actual.estado,
              estadoNuevo: c.estado,
              por: 'Lorena Fretes',
              en: AHORA_AGENDA.toISOString(),
              motivo: c.motivo,
            },
          ],
        };
        return { cuerpo: actual };
      },
      'PATCH /turnos/:id': ({ cuerpo }) => {
        const c = cuerpo as { inicio?: string };
        const inicio = c.inicio ?? actual.inicio;
        actual = {
          ...actual,
          inicio,
          fin: new Date(Date.parse(inicio) + actual.duracionMin * 60_000).toISOString(),
        };
        return { cuerpo: turnoDe({ inicio: actual.inicio, fin: actual.fin }) };
      },
      'POST /turnos/:id/cancelar': ({ cuerpo }) => {
        actual = {
          ...actual,
          estado: 'cancelada',
          cancelacion: {
            motivo: (cuerpo as { motivo: string }).motivo,
            por: 'Lorena Fretes',
            en: AHORA_AGENDA.toISOString(),
          },
        };
        return { cuerpo: actual };
      },
    });
  }

  it('muestra datos, alertas del paciente y registro; el avance rápido sigue el recorrido', async () => {
    const f = montar(
      rutasDetalle(
        turnoDetalleDe({
          alertas: [
            { origen: 'manual', texto: 'Hipertensión', tipo: 'condicion', detalle: null },
            {
              origen: 'anamnesis',
              texto: 'Alergia a la penicilina',
              tipo: 'alergia',
              detalle: 'urticaria con amoxicilina',
            },
          ],
        }),
      ),
      '/agenda',
      RECEPCION,
    );
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    expect(await hoja.findByText('mar 1 de dic · 9:00 a 9:30 (30 min)')).toBeInTheDocument();
    expect(hoja.getByText('Hipertensión')).toBeInTheDocument();
    expect(
      hoja.getByText('Alergia a la penicilina (urticaria con amoxicilina)'),
    ).toBeInTheDocument();
    expect(hoja.getByText(/De la anamnesis/)).toBeInTheDocument();
    expect(hoja.getByText('Se agendó como agendada')).toBeInTheDocument();
    // Atendida no cobra todavía: no hay «Cobrar».
    expect(hoja.queryByRole('button', { name: /Cobrar/ })).toBeNull();

    fireEvent.click(hoja.getByRole('button', { name: 'Pasar a sala' }));
    expect(await hoja.findByRole('button', { name: 'Marcar atendida' })).toBeInTheDocument();
    expect(hoja.getByText('Confirmada → En sala')).toBeInTheDocument();
    fireEvent.click(hoja.getByRole('button', { name: 'Marcar atendida' }));
    await waitFor(() => expect(hoja.queryByRole('button', { name: 'Marcar atendida' })).toBeNull());
    expect(hoja.queryByRole('button', { name: /Cobrar/ })).toBeNull();
    expect(pedidosA(f.pedidos, 'POST', /\/estado$/).map((p) => p.cuerpo)).toEqual([
      { estado: 'en sala', motivo: null },
      { estado: 'atendida', motivo: null },
    ]);
    // En sala o atendida ya no se mueve ni se cancela.
    expect(hoja.queryByRole('button', { name: 'Mover' })).toBeNull();
    expect(hoja.queryByRole('button', { name: 'Cancelar turno' })).toBeNull();
  });

  it('volver a un estado anterior pide motivo', async () => {
    const f = montar(rutasDetalle(turnoDetalleDe()), '/agenda', RECEPCION);
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    fireEvent.click(await hoja.findByRole('button', { name: 'Cambiar estado' }));
    // Avanzar más de un paso no pide motivo; volver atrás sí.
    fireEvent.click(hoja.getByRole('radio', { name: 'Atendida' }));
    expect(hoja.queryByLabelText(/^Motivo del cambio/)).toBeNull();
    fireEvent.click(hoja.getByRole('radio', { name: 'Agendada' }));
    expect(hoja.getByLabelText(/^Motivo del cambio/)).toBeInTheDocument();
    fireEvent.click(hoja.getByRole('button', { name: 'Guardar estado' }));
    expect(await hoja.findByText('Contanos el motivo (al menos 3 letras).')).toBeVisible();
    expect(pedidosA(f.pedidos, 'POST', /\/estado$/)).toHaveLength(0);
    fireEvent.change(hoja.getByLabelText(/^Motivo del cambio/), {
      target: { value: 'Se confirmó por error' },
    });
    fireEvent.click(hoja.getByRole('button', { name: 'Guardar estado' }));
    expect(await hoja.findByText('Confirmada → Agendada')).toBeInTheDocument();
    expect(hoja.getByText('Motivo: Se confirmó por error')).toBeInTheDocument();
    expect(pedidosA(f.pedidos, 'POST', /\/estado$/)[0]!.cuerpo).toEqual({
      estado: 'agendada',
      motivo: 'Se confirmó por error',
    });
  });

  it('«Ausente» solo pasada la hora de inicio', async () => {
    const f = montar(
      rutasAgenda({
        'GET /turnos/:id': ({ url }) => ({
          cuerpo: url.pathname.endsWith(IDS_AGENDA.turnoMateo)
            ? turnoDetalleDe(TURNO_MATEO)
            : turnoDetalleDe(),
        }),
        'POST /turnos/:id/estado': {
          cuerpo: turnoDetalleDe({ estado: 'ausente' }),
        },
      }),
      '/agenda',
      RECEPCION,
    );
    // Mateo es a las 17:30 (son las 10:10): todavía no.
    await abrirTurno(/^Mateo Giménez, 17:30/);
    let hoja = within(await screen.findByRole('dialog', { name: 'Mateo Giménez' }));
    await hoja.findByRole('button', { name: 'Confirmar' });
    expect(hoja.queryByRole('button', { name: 'Marcar ausente' })).toBeNull();
    fireEvent.click(hoja.getByRole('button', { name: 'Cerrar' }));

    // Ana era a las 9:00: ya se puede, con confirmación.
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    fireEvent.click(await hoja.findByRole('button', { name: 'Marcar ausente' }));
    fireEvent.click(hoja.getByRole('button', { name: 'Confirmar ausencia' }));
    await waitFor(() => expect(pedidosA(f.pedidos, 'POST', /\/estado$/)).toHaveLength(1));
    expect(pedidosA(f.pedidos, 'POST', /\/estado$/)[0]!.cuerpo).toEqual({
      estado: 'ausente',
      motivo: null,
    });
    expect(await hoja.findByText('Ausente')).toBeInTheDocument();
  });

  it('cancelar pide motivo y no borra: queda cancelado', async () => {
    const f = montar(rutasDetalle(turnoDetalleDe()), '/agenda', RECEPCION);
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    fireEvent.click(await hoja.findByRole('button', { name: 'Cancelar turno' }));
    fireEvent.click(hoja.getByRole('button', { name: 'Cancelar turno' }));
    expect(await hoja.findByText('Contanos por qué se cancela el turno.')).toBeVisible();
    expect(pedidosA(f.pedidos, 'POST', /\/cancelar$/)).toHaveLength(0);
    fireEvent.change(hoja.getByLabelText(/^Motivo de la cancelación/), {
      target: { value: 'Avisó que viaja' },
    });
    fireEvent.click(hoja.getByRole('button', { name: 'Cancelar turno' }));
    expect(await hoja.findByText('Cancelado: Avisó que viaja')).toBeInTheDocument();
    expect(pedidosA(f.pedidos, 'POST', /\/cancelar$/)[0]!.cuerpo).toEqual({
      motivo: 'Avisó que viaja',
    });
  });

  it('sin permisos los botones no aparecen', async () => {
    // Odontólogo: edita la agenda pero no anula (no cancela).
    montar(rutasDetalle(turnoDetalleDe()), '/agenda', {
      permisos: PERMISOS_ODONTOLOGO,
      rol: ROL_ODONTOLOGO,
    });
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    expect(await hoja.findByRole('button', { name: 'Pasar a sala' })).toBeInTheDocument();
    expect(hoja.getByRole('button', { name: 'Mover' })).toBeInTheDocument();
    expect(hoja.queryByRole('button', { name: 'Cancelar turno' })).toBeNull();
    expect(hoja.getByRole('button', { name: 'Ir a la ficha' })).toBeInTheDocument();
  });

  it('solo con agenda:ver no se cambia nada', async () => {
    montar(rutasDetalle(turnoDetalleDe()), '/agenda', {
      permisos: matriz([
        ['inicio', ['ver']],
        ['agenda', ['ver']],
      ]),
      rol: ROL_RECEPCION,
    });
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    await hoja.findByText('Registro de estados');
    for (const boton of [
      'Pasar a sala',
      'Cambiar estado',
      'Marcar ausente',
      'Mover',
      'Cancelar turno',
      'Ir a la ficha',
    ]) {
      expect(hoja.queryByRole('button', { name: boton })).toBeNull();
    }
  });

  it('mover usa el mismo formulario, excluye el propio turno de la disponibilidad y manda solo lo que cambió', async () => {
    // Son las 7:00: el turno de Ana (9:00) todavía no pasó.
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    /** Como la API: sin `excluirTurnoId`, el turno de Ana (9:00 a 9:30) ocupa su propio hueco. */
    const hueco = (h: number, m: number) => ({
      profesionalId: IDS_AGENDA.acosta,
      sedeId: IDS.sedeCentro,
      sillonId: IDS_AGENDA.sillon1,
      inicio: new Date(Date.UTC(2026, 11, 1, h + 3, m)).toISOString(),
      fin: new Date(Date.UTC(2026, 11, 1, h + 3, m + 30)).toISOString(),
    });
    const f = montar(
      {
        ...rutasDetalle(turnoDetalleDe()),
        'GET /disponibilidad': ({ url }) => ({
          cuerpo: {
            huecos:
              url.searchParams.get('excluirTurnoId') === IDS_AGENDA.turnoAna
                ? [hueco(9, 0), hueco(9, 15), hueco(11, 0)]
                : [hueco(11, 0)],
          },
        }),
      },
      '/agenda',
      RECEPCION,
    );
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);
    const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
    fireEvent.click(await hoja.findByRole('button', { name: 'Mover' }));
    const form = within(await screen.findByRole('dialog', { name: 'Mover turno' }));
    expect(form.getByLabelText(/^Hora(?!rios)/)).toHaveValue('09:00');
    expect(form.getByLabelText(/^Profesional/)).toHaveValue(ACOSTA_AGENDA.id);

    // Correrlo 15 minutos dentro de su propio hueco: está libre, no «no hay lugar».
    fireEvent.change(form.getByLabelText(/^Hora(?!rios)/), { target: { value: '09:15' } });
    expect(await form.findByText('Ese horario está libre.')).toBeInTheDocument();
    expect(form.queryByText(/no hay lugar/)).toBeNull();
    const consultas = pedidosA(f.pedidos, 'GET', /\/disponibilidad$/);
    expect(consultas.length).toBeGreaterThan(0);
    for (const c of consultas) {
      expect(c.url.searchParams.get('excluirTurnoId')).toBe(IDS_AGENDA.turnoAna);
    }

    fireEvent.click(form.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(pedidosA(f.pedidos, 'PATCH', /\/turnos\//)).toHaveLength(1));
    expect(pedidosA(f.pedidos, 'PATCH', /\/turnos\//)[0]!.cuerpo).toEqual({
      inicio: '2026-12-01T12:15:00Z',
    });
  });

  it('409 de paciente ocupado sin el otro turno (sede que no ve): solo el mensaje y «Agendar igual»', async () => {
    montar(
      rutasAgenda({
        'POST /turnos': {
          estado: 409,
          cuerpo: {
            codigo: 'conflicto',
            mensaje: 'El paciente ya tiene un turno a esa hora en otra sede.',
            detalles: [
              { campo: 'confirmarPacienteOcupado', mensaje: 'Confirmá para agendar igual.' },
            ],
            existente: null,
          },
        },
      }),
      '/agenda',
      RECEPCION,
    );
    await grilla();
    fireEvent.click(
      screen.getByRole('button', { name: 'Agendar con Dr. Esteban Rojas a las 14:00' }),
    );
    const form = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    fireEvent.change(form.getByLabelText(/^Paciente/), { target: { value: 'ana' } });
    fireEvent.click(await form.findByRole('button', { name: 'Elegir a Ana Giménez' }));
    fireEvent.click(form.getByRole('button', { name: 'Agendar turno' }));
    expect(
      await form.findByText('El paciente ya tiene un turno a esa hora en otra sede.'),
    ).toBeVisible();
    expect(form.getByRole('button', { name: 'Agendar igual' })).toBeInTheDocument();
    expect(form.queryByText(/ya tiene turno con/)).toBeNull();
  });
});

describe('Agenda: semana y celular', () => {
  it('semana de lunes a sábado con los turnos de cada día; tocar uno abre el detalle', async () => {
    const f = montar(
      rutasAgenda({
        'GET /turnos/:id': { cuerpo: turnoDetalleDe({ ...TURNO_LUCIA, estados: [], alertas: [] }) },
      }),
      '/agenda?vista=semana',
      RECEPCION,
    );
    const martes = within(await screen.findByRole('region', { name: 'mar 1 de dic' }));
    expect(screen.getByRole('region', { name: 'lun 30 de nov' })).toHaveTextContent('Cerrado');
    expect(screen.getByRole('region', { name: 'sáb 5 de dic' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'dom 6 de dic' })).toBeNull();
    const botones = martes.getAllByRole('button', { name: /, \d+:\d\d a / });
    expect(
      botones.map((b) => b.getAttribute('aria-label')?.split(',').slice(0, 2).join(',')),
    ).toEqual([
      'Ana Giménez, 9:00 a 9:30',
      'Lucía Benítez, 10:00 a 11:00',
      'Mateo Giménez, 17:30 a 18:00',
    ]);
    const [pedido] = pedidosA(f.pedidos, 'GET', /\/agenda$/);
    expect(pedido!.url.searchParams.get('desde')).toBe('2026-11-30');
    expect(pedido!.url.searchParams.get('hasta')).toBe('2026-12-06');
    fireEvent.click(martes.getByRole('button', { name: /^Lucía Benítez/ }));
    expect(await screen.findByRole('dialog', { name: 'Lucía Benítez' })).toBeInTheDocument();
  });

  it('el domingo aparece si alguna sede abre', async () => {
    montar(
      rutasAgenda({
        'GET /agenda': {
          cuerpo: agendaDe({
            desde: '2026-11-30',
            hasta: '2026-12-06',
            horarios: [
              {
                sedeId: IDS.sedeCentro,
                fecha: '2026-12-06',
                horaInicio: '08:00',
                horaFin: '12:00',
                intervaloMin: 30,
              },
            ],
          }),
        },
      }),
      '/agenda?vista=semana',
      RECEPCION,
    );
    expect(await screen.findByRole('region', { name: 'dom 6 de dic' })).toHaveTextContent(
      'Sin turnos',
    );
  });

  it('a 375 px: una columna a la vez con selector de profesional', async () => {
    const restaurar = simularPantalla(375);
    try {
      montar(rutasAgenda(), '/agenda', RECEPCION);
      await grilla();
      expect(screen.queryByRole('region', { name: 'Turnos de Dr. Esteban Rojas' })).toBeNull();
      expect(document.querySelector('.w-grilla')).toHaveStyle({ '--w-columnas': '1' });
      fireEvent.change(screen.getByLabelText(/^Profesional/), {
        target: { value: IDS_AGENDA.rojas },
      });
      expect(
        await screen.findByRole('region', { name: 'Turnos de Dr. Esteban Rojas' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Turnos de Dra. Marta Acosta' })).toBeNull();
      // Los turnos siguen siendo botones de al menos 44 px (15 min = 45 px).
      const lucia = screen.getByRole('button', { name: /^Lucía Benítez/ });
      expect(parseInt(lucia.style.height, 10)).toBeGreaterThanOrEqual(44);
    } finally {
      restaurar();
    }
  });
});

describe('Agenda: tras las revisiones', () => {
  const SEDES_DOS = opcionesDe({
    sedes: [
      ...opcionesDe().sedes,
      {
        id: IDS.sedeNorte,
        nombre: 'Norte',
        color: null,
        sillones: [{ id: IDS_AGENDA.sillonNorte, nombre: 'Sillón Norte' }],
      },
    ],
  });

  it('mover: sin tocar el sillón no se manda la clave; «El del profesional» elegido manda null', async () => {
    // Son las 7:00: el turno de Ana (9:00) todavía no pasó.
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const f = montar(
      rutasAgenda({
        'GET /agenda/opciones': { cuerpo: SEDES_DOS },
        'GET /turnos/:id': { cuerpo: turnoDetalleDe() },
        'PATCH /turnos/:id': { cuerpo: turnoDe() },
      }),
      '/agenda',
      RECEPCION,
    );
    const patches = () => pedidosA(f.pedidos, 'PATCH', /\/turnos\//).map((p) => p.cuerpo);
    const mover = async () => {
      const hoja = within(await screen.findByRole('dialog', { name: 'Ana Giménez' }));
      fireEvent.click(await hoja.findByRole('button', { name: 'Mover' }));
      return within(await screen.findByRole('dialog', { name: 'Mover turno' }));
    };
    await abrirTurno(/^Ana Giménez, 9:00 a 9:30/);

    // Cambiar de sede: el sillón se ajusta solo (sin la clave).
    let form = await mover();
    expect(form.getByLabelText(/^Sillón/)).toHaveValue(IDS_AGENDA.sillon1);
    fireEvent.change(form.getByLabelText(/^Sede/), { target: { value: IDS.sedeNorte } });
    expect(form.getByLabelText(/^Sillón/)).toHaveValue('');
    fireEvent.click(form.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]).toEqual({ sedeId: IDS.sedeNorte });

    // Cambiar de profesional: tampoco.
    form = await mover();
    fireEvent.change(form.getByLabelText(/^Profesional/), { target: { value: IDS_AGENDA.rojas } });
    fireEvent.click(form.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]).toEqual({ profesionalId: IDS_AGENDA.rojas });

    // Elegir «El del profesional» a mano, con otro sillón antes: null (el fijo del tramo).
    form = await mover();
    fireEvent.change(form.getByLabelText(/^Sillón/), { target: { value: '' } });
    fireEvent.click(form.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(patches()).toHaveLength(3));
    expect(patches()[2]).toEqual({ sillonId: null });

    // Elegir otro sillón a mano: ese.
    form = await mover();
    fireEvent.change(form.getByLabelText(/^Sillón/), { target: { value: IDS_AGENDA.sillon2 } });
    fireEvent.click(form.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(patches()).toHaveLength(4));
    expect(patches()[3]).toEqual({ sillonId: IDS_AGENDA.sillon2 });
  });

  it('con un sillón elegido a mano, la disponibilidad lo resta (`sillonId`)', async () => {
    const f = montar(rutasAgenda(), '/agenda', RECEPCION);
    await grilla();
    fireEvent.click(
      screen.getByRole('button', { name: 'Agendar con Dr. Esteban Rojas a las 14:00' }),
    );
    const form = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    const consultas = () => pedidosA(f.pedidos, 'GET', /\/disponibilidad$/);
    await waitFor(() => expect(consultas()).not.toHaveLength(0));
    expect(consultas()[0]!.url.searchParams.has('sillonId')).toBe(false);
    fireEvent.change(form.getByLabelText(/^Sillón/), { target: { value: IDS_AGENDA.sillon1 } });
    await waitFor(() =>
      expect(consultas().at(-1)!.url.searchParams.get('sillonId')).toBe(IDS_AGENDA.sillon1),
    );
  });

  it('un ausente no tapa al turno activo del mismo horario ni al hueco liberado', async () => {
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    const ausente = turnoDe({ estado: 'ausente' });
    const rosa = turnoDe({
      id: IDS_AGENDA.turnoNuevo,
      paciente: {
        id: IDS_AGENDA.turnoNuevo,
        nombre: 'Rosa Duarte',
        telefono: null,
        conAlerta: false,
      },
    });
    for (const turnos of [
      [ausente, rosa],
      [rosa, ausente],
    ]) {
      montar(
        rutasAgenda({ 'GET /agenda': { cuerpo: agendaDe({ turnos }) } }),
        '/agenda',
        RECEPCION,
      );
      const acosta = within(await grilla());
      const activo = acosta.getByRole('button', { name: /^Rosa Duarte, 9:00 a 9:30/ });
      const inactivo = acosta.getByRole('button', { name: /^Ana Giménez, 9:00 a 9:30, Ausente/ });
      expect(activo).toHaveStyle({ left: '4px', right: '38%' });
      expect(inactivo).toHaveStyle({ left: '64%', right: '4px' });
      cleanup();
    }

    // Solo el ausente: el hueco de las 9:00 se puede tocar, al lado.
    montar(
      rutasAgenda({ 'GET /agenda': { cuerpo: agendaDe({ turnos: [ausente] }) } }),
      '/agenda',
      RECEPCION,
    );
    const acosta = within(await grilla());
    const hueco = acosta.getByRole('button', { name: 'Agendar con Dra. Marta Acosta a las 9:00' });
    expect(hueco).toHaveStyle({ left: '4px', right: '38%', zIndex: '1' });
    expect(acosta.getByRole('button', { name: /^Ana Giménez, 9:00 a 9:30, Ausente/ })).toHaveStyle({
      left: '64%',
      zIndex: '3',
    });
    fireEvent.click(hueco);
    const form = within(await screen.findByRole('dialog', { name: 'Nuevo turno' }));
    expect(form.getByLabelText(/^Hora(?!rios)/)).toHaveValue('09:00');
  });

  it('un bloqueo sin motivo (sin personal:ver) dice «No disponible»', async () => {
    const agenda = agendaDe();
    agenda.profesionales[1]!.bloqueos = [
      { desde: '2026-12-01T16:00:00Z', hasta: '2026-12-01T17:00:00Z', motivo: null },
    ];
    montar(rutasAgenda({ 'GET /agenda': { cuerpo: agenda } }), '/agenda', RECEPCION);
    const rojas = within(
      await screen.findByRole('region', { name: 'Turnos de Dr. Esteban Rojas' }),
    );
    expect(rojas.getByText('No disponible')).toBeInTheDocument();
    expect(rojas.queryByText(/Bloqueado/)).toBeNull();
  });

  it('la grilla es su propio contenedor de scroll (cabecera fija) y se puede enfocar', async () => {
    montar(rutasAgenda(), '/agenda', RECEPCION);
    await grilla();
    const contenedor = screen.getByRole('region', { name: 'Agenda del día' });
    expect(contenedor).toHaveAttribute('tabindex', '0');
    expect(contenedor).toContainElement(
      screen.getByText('Dra. Marta Acosta', { selector: 'span' }),
    );
  });
});
