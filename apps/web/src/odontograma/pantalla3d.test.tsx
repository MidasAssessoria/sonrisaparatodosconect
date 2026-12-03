/**
 * Pantalla 3D del paciente. El motor 3D se reemplaza por un doble (jsdom no tiene WebGL y armar 64
 * dientes es lento): recibe las mismas props y resuelve cada toque con las reglas reales
 * (`resolverToque`), como el componente de verdad. El resto es real: rutas, sesión, permisos,
 * cliente de API (contra el `fetch` falso que valida el contrato) y guardado optimista.
 */
import type { Hallazgo, Paciente } from '@conecta/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  cariesDe,
  diferida,
  entradaHistorialDe,
  hallazgoDe,
  IDS_PACIENTES,
  matriz,
  montar,
  odontogramaDe,
  pacienteDe,
  PERMISOS_ODONTOLOGO,
  PERMISOS_RECEPCION,
  ROL_ODONTOLOGO,
  ROL_RECEPCION,
  servidorOdontograma,
  type PedidoRegistrado,
  type RespuestaFalsa,
} from '../test/fabricas.js';
import type { PropsOdontograma3D } from './motor/Odontograma3D.js';
import type { PuntoCara } from './motor/reglas.js';

const doble = vi.hoisted(() => ({
  props: null as PropsOdontograma3D | null,
  montajes: 0,
}));

vi.mock('./motor/Odontograma3D.js', async () => {
  const { useEffect } = await import('react');
  function Odontograma3D(props: PropsOdontograma3D) {
    doble.props = props;
    useEffect(() => {
      doble.montajes++;
    }, []);
    return (
      <div
        data-testid="visor-3d"
        data-denticion={props.denticion}
        data-solo-lectura={String(!!props.soloLectura)}
      />
    );
  }
  return { Odontograma3D };
});

const { info } = await import('./motor/modelo.js');
const { resolverToque } = await import('./motor/reglas.js');

const OCLUSAL: PuntoCara = { reg: 0, t: 0.95, u: 0, w: 0 };

/** Un toque sobre el visor, resuelto como lo hace el componente real con las props del momento. */
function tocar(fdi: number, cara: PuntoCara | null = OCLUSAL) {
  const p = doble.props;
  if (!p) throw new Error('el visor no está montado');
  if (p.soloLectura) {
    act(() => p.onElegirDiente?.(String(fdi)));
    return;
  }
  const r = resolverToque(
    p.estado[String(fdi)],
    info(fdi),
    { fdi, cara },
    {
      herramienta: p.herramienta,
      estadoNuevo: p.estadoNuevo,
      clase: p.claseCaries ?? 'auto',
    },
  );
  act(() => {
    if (r.tipo === 'rechazo') p.onRechazo?.(r.mensaje, r.fdi);
    else p.onCambio?.(r.evento);
  });
}

/** Pulsación larga: abre la ficha del diente. */
function elegir(fdi: number) {
  act(() => doble.props?.onElegirDiente?.(String(fdi)));
}

const ODONTOLOGO = { permisos: PERMISOS_ODONTOLOGO, rol: ROL_ODONTOLOGO };
const RECEPCION = { permisos: PERMISOS_RECEPCION, rol: ROL_RECEPCION };
/** Asistente dental: ve la ficha clínica, no la edita (0005_alta_clinica.sql). */
const ASISTENTE = {
  rol: { ...ROL_ODONTOLOGO, codigo: 'asistente', nombre: 'Asistente dental' },
  permisos: matriz([
    ['inicio', ['ver']],
    ['agenda', ['ver', 'crear', 'editar']],
    ['pacientes', ['ver']],
    ['ficha_clinica', ['ver']],
  ]),
};
const RUTA_3D = `/pacientes/${IDS_PACIENTES.ana}/odontograma/3d`;

const ana = (parcial: Partial<Paciente> = {}) =>
  pacienteDe({
    conAlerta: true,
    alertas: [
      {
        id: IDS_PACIENTES.alerta,
        tipo: 'alergia',
        texto: 'Alergia a la penicilina',
        activa: true,
        creadaEn: '2026-11-10T12:30:00Z',
        creadaPor: 'Dra. Marta Acosta',
      },
    ],
    ...parcial,
  });

type Rutas = Record<string, RespuestaFalsa | ((p: { url: URL; cuerpo: unknown }) => unknown)>;

function escenario(hallazgos: Hallazgo[] = [], extra: Rutas = {}) {
  const api = servidorOdontograma(hallazgos);
  const rutas = {
    'GET /pacientes/:id': { cuerpo: ana() },
    ...api.rutas,
    'GET /pacientes/:id/dientes/:fdi/historial': ({ url }: { url: URL }) => ({
      cuerpo: { fdi: Number(url.pathname.split('/').at(-2)), entradas: [] },
    }),
    'GET /odontograma/diagnosticos': {
      cuerpo: { diagnosticos: ['Caries oclusal profunda', 'Pulpitis irreversible'] },
    },
    ...extra,
  };
  return { api, rutas: rutas as Parameters<typeof montar>[0] };
}

const de = (pedidos: PedidoRegistrado[], metodo: string, patron: RegExp) =>
  pedidos.filter((p) => p.metodo === metodo && patron.test(p.url.pathname));
const CAMBIOS = /\/odontograma\/cambios$/;

async function abrir(e: ReturnType<typeof escenario>, sesion = ODONTOLOGO, ruta = RUTA_3D) {
  const f = montar(e.rutas, ruta, sesion);
  await screen.findByRole('heading', { name: 'Odontograma 3D', level: 1 });
  await screen.findByTestId('visor-3d');
  return f;
}

describe('Odontograma 3D del paciente', () => {
  it('abre ese paciente: nombre, alerta médica, dentición por edad y herramientas', async () => {
    const f = await abrir(escenario([cariesDe(16, 'O', 'I')]));
    expect(screen.getByText(/Ana Giménez · 34 años/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Alertas clínicas' })).getByText(
        'Alergia a la penicilina',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('visor-3d')).toHaveAttribute('data-denticion', 'adulto');
    expect(screen.getByRole('radio', { name: 'Permanente 11–48' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const barra = screen.getByRole('toolbar', { name: 'Marcar en el odontograma' });
    expect(within(barra).getAllByRole('button')).toHaveLength(15);
    expect(within(barra).getByRole('button', { name: /Caries/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // lo vigente llega al motor traducido
    expect(doble.props?.estado['16']?.car).toEqual([{ cl: 'I', cara: 'O' }]);
    expect(doble.props?.soloLectura).toBe(false);
    expect(de(f.pedidos, 'GET', /\/odontograma$/)).toHaveLength(1);
    // la vuelta es a la pestaña del odontograma de la ficha
    expect(screen.getByRole('link', { name: 'Volver a la ficha' })).toHaveAttribute(
      'href',
      `/pacientes/${IDS_PACIENTES.ana}/odontograma`,
    );
  });

  it('dentición mixta: sugerida por edad, con las dos para elegir', async () => {
    const e = escenario();
    e.rutas['GET /pacientes/:id/odontograma'] = {
      cuerpo: odontogramaDe({ edad: 8, denticion: { sugerida: 'temporal', mixta: true } }),
    };
    await abrir(e);
    expect(screen.getByTestId('visor-3d')).toHaveAttribute('data-denticion', 'temporal');
    expect(screen.getByText(/Dentición mixta: revisá las dos/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Permanente 11–48' }));
    expect(screen.getByTestId('visor-3d')).toHaveAttribute('data-denticion', 'adulto');
  });

  it('cada toque se ve al instante y se guarda; al responder, «Todo guardado»', async () => {
    const respuesta = diferida<void>();
    const e = escenario();
    const original = e.rutas['POST /pacientes/:id/odontograma/cambios'] as (p: {
      cuerpo: unknown;
    }) => RespuestaFalsa;
    e.rutas['POST /pacientes/:id/odontograma/cambios'] = async (p) => {
      await respuesta.promesa;
      return original(p);
    };
    const f = await abrir(e);
    fireEvent.click(screen.getByRole('radio', { name: 'Realizado' }));
    tocar(36);
    // optimista: el motor ya recibe la caries, antes de que responda la API
    expect(doble.props?.estado['36']).toMatchObject({
      car: [{ cl: 'I', cara: 'O' }],
      rea: ['car:O'],
    });
    expect(screen.getByText('36 · caries clase I, cara oclusal (realizado)')).toBeInTheDocument();
    expect(await screen.findByText('Guardando 1 cambio…')).toBeInTheDocument();
    await waitFor(() => expect(de(f.pedidos, 'POST', CAMBIOS)).toHaveLength(1));
    expect(de(f.pedidos, 'POST', CAMBIOS)[0]?.cuerpo).toEqual({
      fdi: 36,
      cerrar: [],
      agregar: [
        {
          tipo: 'caries',
          cara: 'O',
          claseBlack: 'I',
          gradoMovilidad: null,
          estado: 'realizado',
          nota: null,
          reabre: null,
        },
      ],
      turnoId: null,
    });
    respuesta.resolver();
    expect(await screen.findByText('Todo guardado')).toBeInTheDocument();
    expect(e.api.estado.vigentes).toEqual([
      expect.objectContaining({ fdi: 36, tipo: 'caries', estado: 'realizado' }),
    ]);
  });

  it('un toque que la regla rechaza no manda nada y dice por qué', async () => {
    const f = await abrir(escenario());
    fireEvent.click(screen.getByRole('radio', { name: 'II' }));
    tocar(11, { reg: 1, t: 0.5, u: 0.5, w: 0 });
    expect(screen.getByText('La clase II es para premolares y molares')).toBeInTheDocument();
    expect(de(f.pedidos, 'POST', CAMBIOS)).toHaveLength(0);
  });

  it('409: el diente pasa a lo que guardó la otra persona y se avisa', async () => {
    const vieja = cariesDe(36, 'O', 'I');
    const e = escenario([vieja]);
    await abrir(e);
    // otra persona cerró la caries y marcó una fractura mientras tanto
    e.api.estado.vigentes = [hallazgoDe({ fdi: 36, tipo: 'fractura' })];
    tocar(36); // quita la caries que se ve
    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(
      'Otra persona cambió el diente 36 mientras marcabas: te mostramos lo que quedó guardado (tu último toque no se guardó). Revisalo y marcá de nuevo si hace falta.',
    );
    await waitFor(() => expect(doble.props?.estado['36']).toMatchObject({ mk: ['fractura'] }));
    expect(doble.props?.estado['36']?.car).toEqual([]);
    fireEvent.click(within(alerta).getByRole('button', { name: 'Cerrar aviso' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sin conexión: el diente vuelve a como estaba y se avisa (no se pierde callado)', async () => {
    const e = escenario([], {
      'POST /pacientes/:id/odontograma/cambios': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await abrir(e);
    fireEvent.click(screen.getByRole('button', { name: /Endodoncia/ }));
    tocar(46, null);
    expect(doble.props?.estado['46']).toMatchObject({ mk: ['endodoncia'] });
    const alerta = await screen.findByRole('alert');
    expect(alerta).toHaveTextContent(
      'No se guardó el cambio del diente 46 y volvió a como estaba.',
    );
    expect(alerta).toHaveTextContent('Revisá tu conexión');
    expect(doble.props?.estado['46']).toBeUndefined();
  });

  it('toques seguidos al mismo diente se encolan en orden (el segundo usa el id del primero)', async () => {
    const primera = diferida<void>();
    const e = escenario();
    const original = e.rutas['POST /pacientes/:id/odontograma/cambios'] as (p: {
      cuerpo: unknown;
    }) => RespuestaFalsa;
    let n = 0;
    e.rutas['POST /pacientes/:id/odontograma/cambios'] = async (p) => {
      if (n++ === 0) await primera.promesa;
      return original(p);
    };
    const f = await abrir(e);
    fireEvent.click(screen.getByRole('button', { name: /Movilidad/ }));
    tocar(31, null);
    tocar(31, null);
    expect(doble.props?.estado['31']).toMatchObject({ mk: ['movilidad'], mov: 2 });
    expect(await screen.findByText('Guardando 2 cambios…')).toBeInTheDocument();
    await waitFor(() => expect(de(f.pedidos, 'POST', CAMBIOS)).toHaveLength(1));
    primera.resolver();
    await waitFor(() => expect(de(f.pedidos, 'POST', CAMBIOS)).toHaveLength(2));
    const idGrado1 = (e.api.estado.cerrados[0] ?? e.api.estado.vigentes[0])?.id;
    expect(de(f.pedidos, 'POST', CAMBIOS)[1]?.cuerpo).toMatchObject({
      cerrar: [idGrado1],
      agregar: [{ tipo: 'movilidad', gradoMovilidad: 2 }],
    });
    expect(await screen.findByText('Todo guardado')).toBeInTheDocument();
    expect(e.api.estado.vigentes).toEqual([
      expect.objectContaining({ tipo: 'movilidad', gradoMovilidad: 2 }),
    ]);
  });

  it('«Deshacer» manda el cambio inverso del último toque', async () => {
    const caries = cariesDe(26, 'O', 'I');
    const e = escenario([caries]);
    const f = await abrir(e);
    const deshacer = screen.getByRole('button', { name: 'Deshacer' });
    expect(deshacer).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Extracción indicada/ }));
    tocar(26, null);
    await screen.findByText('Todo guardado');
    await waitFor(() => expect(deshacer).toBeEnabled());
    const ext = e.api.estado.vigentes.find((h) => h.tipo === 'extraccion_indicada') as Hallazgo;
    fireEvent.click(deshacer);
    expect(doble.props?.estado['26']).toMatchObject({ ext: false, car: [{ cl: 'I', cara: 'O' }] });
    await waitFor(() => expect(de(f.pedidos, 'POST', CAMBIOS)).toHaveLength(2));
    expect(de(f.pedidos, 'POST', CAMBIOS)[1]?.cuerpo).toMatchObject({
      fdi: 26,
      cerrar: [ext.id],
      agregar: [{ tipo: 'caries', cara: 'O', claseBlack: 'I', reabre: caries.id }],
    });
    expect(
      await screen.findByText('Se deshizo el último cambio del diente 26.'),
    ).toBeInTheDocument();
    expect(e.api.estado.vigentes.map((h) => h.tipo)).toEqual(['caries']);
  });

  it('el turno de la URL viaja con cada toque', async () => {
    const turno = '00000000-0000-4000-8000-000000000777';
    const f = await abrir(escenario(), ODONTOLOGO, `${RUTA_3D}?turno=${turno}`);
    tocar(36);
    await waitFor(() => expect(de(f.pedidos, 'POST', CAMBIOS)).toHaveLength(1));
    expect(de(f.pedidos, 'POST', CAMBIOS)[0]?.cuerpo).toMatchObject({ turnoId: turno });
  });
});

describe('Odontograma 3D: ficha del diente', () => {
  it('pulsación larga: hallazgos con su estado y el cambio de estado (PATCH)', async () => {
    const caries = cariesDe(36, 'O', 'I');
    const ausente = hallazgoDe({ fdi: 37, tipo: 'ausente' });
    const e = escenario([
      caries,
      ausente,
      hallazgoDe({ fdi: 36, tipo: 'fistula', estado: 'realizado' }),
    ]);
    const f = await abrir(e);
    elegir(36);
    const hoja = await screen.findByRole('dialog', {
      name: '36 · Primer molar inferior izquierdo',
    });
    const lista = within(hoja).getByRole('region', { name: 'Hallazgos vigentes' });
    expect(within(lista).getByText('Caries clase I, cara oclusal')).toBeInTheDocument();
    expect(within(lista).getByText('Por realizar')).toBeInTheDocument();
    expect(within(lista).getByText('Fístula')).toBeInTheDocument();
    expect(within(lista).getByText('Realizado')).toBeInTheDocument();
    fireEvent.click(
      within(lista).getByRole('button', { name: 'Marcar realizado: Caries clase I, cara oclusal' }),
    );
    await waitFor(() => expect(de(f.pedidos, 'PATCH', /\/hallazgos\/.+\/estado$/)).toHaveLength(1));
    const patch = de(f.pedidos, 'PATCH', /\/hallazgos\/.+\/estado$/)[0];
    expect(patch?.url.pathname).toBe(`/api/v1/hallazgos/${caries.id}/estado`);
    expect(patch?.cuerpo).toEqual({ estado: 'realizado' });
    await waitFor(() => expect(within(lista).getAllByText('Realizado')).toHaveLength(2));
    expect(doble.props?.seleccionado).toBe(36);
    // «ausente» no tiene estado para cambiar
    fireEvent.click(within(hoja).getByRole('button', { name: 'Cerrar' }));
    elegir(37);
    const hoja37 = await screen.findByRole('dialog', { name: /^37 ·/ });
    expect(within(hoja37).getByText('Sin estado')).toBeInTheDocument();
    expect(within(hoja37).queryByRole('button', { name: /Marcar realizado/ })).toBeNull();
  });

  it('historial: del más nuevo al más viejo, anuladas marcadas; agregar valida y anular pide motivo', async () => {
    const anulada = entradaHistorialDe({
      fecha: '2026-08-20',
      diagnostico: 'Caries oclusal',
      anulacion: {
        motivo: 'Cargada en el diente equivocado',
        por: 'Dra. Marta Acosta',
        en: '2026-08-21T12:00:00Z',
      },
    });
    const nueva = entradaHistorialDe({
      fecha: '2026-10-15',
      diagnostico: 'Endodoncia concluida',
      tratamiento: 'Corona metal-cerámica cementada',
      nota: 'Control a los 6 meses.',
    });
    const e = escenario([], {
      'GET /pacientes/:id/dientes/:fdi/historial': {
        cuerpo: { fdi: 36, entradas: [nueva, anulada] },
      },
      'POST /pacientes/:id/dientes/:fdi/historial': ({ cuerpo }: { cuerpo: unknown }) => ({
        estado: 201,
        cuerpo: entradaHistorialDe({
          ...(cuerpo as object),
          fecha: (cuerpo as { fecha: string }).fecha,
          registradaEn: '2026-12-03T13:00:00Z',
        }),
      }),
      'POST /historial-diente/:id/anular': ({ cuerpo }: { cuerpo: unknown }) => ({
        cuerpo: {
          ...nueva,
          anulacion: {
            motivo: (cuerpo as { motivo: string }).motivo,
            por: 'Dra. Marta Acosta',
            en: '2026-12-03T13:05:00Z',
          },
        },
      }),
    });
    const f = await abrir(e);
    elegir(36);
    const hoja = await screen.findByRole('dialog', { name: /^36 ·/ });
    const historial = within(hoja).getByRole('region', { name: /Historial/ });
    const entradas = await within(historial).findAllByRole('listitem');
    expect(entradas).toHaveLength(2);
    expect(
      within(entradas[0] as HTMLElement).getByText('Endodoncia concluida'),
    ).toBeInTheDocument();
    expect(within(entradas[1] as HTMLElement).getByText('Anulada')).toBeInTheDocument();
    expect(
      within(entradas[1] as HTMLElement).getByText(/Motivo: Cargada en el diente equivocado/),
    ).toBeInTheDocument();
    // una anulada no se vuelve a anular
    expect(within(entradas[1] as HTMLElement).queryByRole('button', { name: /Anular/ })).toBeNull();
    // sugerencias de diagnóstico del catálogo
    expect(hoja.querySelectorAll('datalist option')).toHaveLength(2);

    // agregar vacío: no sale nada
    fireEvent.click(within(hoja).getByRole('button', { name: 'Guardar entrada' }));
    expect(
      within(hoja).getByText('Escribí al menos el diagnóstico, el tratamiento o una nota.'),
    ).toBeInTheDocument();
    expect(de(f.pedidos, 'POST', /\/historial$/)).toHaveLength(0);
    // con diagnóstico, sale con el formato del contrato
    fireEvent.change(within(hoja).getByLabelText('Diagnóstico'), {
      target: { value: 'Pulpitis irreversible' },
    });
    fireEvent.change(within(hoja).getByLabelText('Tratamiento'), {
      target: { value: '  Endodoncia  ' },
    });
    fireEvent.click(within(hoja).getByRole('button', { name: 'Guardar entrada' }));
    await waitFor(() => expect(de(f.pedidos, 'POST', /\/historial$/)).toHaveLength(1));
    expect(de(f.pedidos, 'POST', /\/historial$/)[0]?.cuerpo).toMatchObject({
      diagnostico: 'Pulpitis irreversible',
      tratamiento: 'Endodoncia',
      nota: null,
      profesionalId: null,
      turnoId: null,
    });
    expect(await within(hoja).findByText('Entrada guardada en el historial.')).toBeInTheDocument();
    expect(within(historial).getByText('Pulpitis irreversible')).toBeInTheDocument();

    // anular: pide motivo
    const conEndodoncia = within(historial)
      .getAllByRole('listitem')
      .find((li) => within(li).queryByText('Endodoncia concluida')) as HTMLElement;
    fireEvent.click(within(conEndodoncia).getByRole('button', { name: /Anular la entrada del/ }));
    fireEvent.click(within(conEndodoncia).getByRole('button', { name: 'Anular entrada' }));
    expect(
      within(conEndodoncia).getByText('Contanos por qué se anula la entrada (al menos 3 letras).'),
    ).toBeInTheDocument();
    fireEvent.change(within(conEndodoncia).getByLabelText('Motivo de la anulación'), {
      target: { value: 'Era del 46' },
    });
    fireEvent.click(within(conEndodoncia).getByRole('button', { name: 'Anular entrada' }));
    await waitFor(() => expect(de(f.pedidos, 'POST', /\/anular$/)).toHaveLength(1));
    expect(de(f.pedidos, 'POST', /\/anular$/)[0]?.cuerpo).toEqual({ motivo: 'Era del 46' });
    expect(await within(conEndodoncia).findByText('Anulada')).toBeInTheDocument();
  });

  it('una fecha futura en el historial no se manda', async () => {
    const f = await abrir(escenario());
    elegir(11);
    const hoja = await screen.findByRole('dialog', { name: /^11 ·/ });
    fireEvent.change(within(hoja).getByLabelText('Fecha'), { target: { value: '2099-01-01' } });
    fireEvent.change(within(hoja).getByLabelText('Nota'), { target: { value: 'Control' } });
    fireEvent.click(within(hoja).getByRole('button', { name: 'Guardar entrada' }));
    expect(within(hoja).getByText('La fecha no puede ser posterior a hoy.')).toBeInTheDocument();
    expect(de(f.pedidos, 'POST', /\/historial$/)).toHaveLength(0);
  });
});

describe('Odontograma 3D: permisos', () => {
  it('asistente: solo lectura (sin herramientas ni cambios); tocar abre la ficha sin edición', async () => {
    const f = await abrir(escenario([cariesDe(16, 'O', 'I')]), ASISTENTE);
    expect(screen.getByTestId('visor-3d')).toHaveAttribute('data-solo-lectura', 'true');
    expect(screen.queryByRole('toolbar', { name: 'Marcar en el odontograma' })).toBeNull();
    expect(
      screen.getByText('Solo lectura: tu rol puede ver el odontograma, no marcarlo.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deshacer' })).toBeNull();
    tocar(16);
    const hoja = await screen.findByRole('dialog', { name: /^16 ·/ });
    expect(within(hoja).getByText('Caries clase I, cara oclusal')).toBeInTheDocument();
    expect(within(hoja).queryByRole('button', { name: /Marcar realizado/ })).toBeNull();
    expect(within(hoja).queryByRole('region', { name: 'Marcar en este diente' })).toBeNull();
    expect(within(hoja).queryByRole('button', { name: 'Guardar entrada' })).toBeNull();
    await within(hoja).findByText('Todavía no hay entradas para este diente.');
    expect(de(f.pedidos, 'POST', /./)).toHaveLength(0);
  });

  it('recepción: la ruta no abre y no se pide el odontograma', async () => {
    const f = montar(escenario().rutas, RUTA_3D, RECEPCION);
    expect(await screen.findByText('Tu rol no tiene acceso a esto')).toBeInTheDocument();
    expect(screen.queryByTestId('visor-3d')).toBeNull();
    expect(de(f.pedidos, 'GET', /\/odontograma$/)).toHaveLength(0);
  });
});
