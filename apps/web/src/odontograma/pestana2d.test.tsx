/**
 * Resumen 2D en la ficha (pestaña «Odontograma»): colores clínicos, conteos, sugerencia de
 * radiografía, dentición mixta, marcado accesible sin 3D y permisos. Sin three.js: la pestaña no
 * importa el motor.
 */
import type { Hallazgo } from '@conecta/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  cariesDe,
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
} from '../test/fabricas.js';

const ODONTOLOGO = { permisos: PERMISOS_ODONTOLOGO, rol: ROL_ODONTOLOGO };
const RECEPCION = { permisos: PERMISOS_RECEPCION, rol: ROL_RECEPCION };
const ASISTENTE = {
  rol: { ...ROL_ODONTOLOGO, codigo: 'asistente', nombre: 'Asistente dental' },
  permisos: matriz([
    ['inicio', ['ver']],
    ['pacientes', ['ver']],
    ['ficha_clinica', ['ver']],
  ]),
};
const RUTA = `/pacientes/${IDS_PACIENTES.ana}/odontograma`;

const LAURA = [
  cariesDe(16, 'O', 'I'),
  cariesDe(36, 'O', 'I'),
  cariesDe(36, 'V', 'V', { estado: 'realizado' }),
  hallazgoDe({ fdi: 36, tipo: 'fistula' }),
  hallazgoDe({ fdi: 28, tipo: 'extraccion_indicada' }),
  hallazgoDe({ fdi: 41, tipo: 'periodontal' }),
  hallazgoDe({ fdi: 31, tipo: 'movilidad', gradoMovilidad: 2 }),
  hallazgoDe({ fdi: 14, tipo: 'corona', estado: 'realizado' }),
  hallazgoDe({ fdi: 37, tipo: 'ausente' }),
];

function escenario(hallazgos: Hallazgo[] = LAURA, odontograma = {}) {
  const api = servidorOdontograma(hallazgos);
  const rutas = {
    'GET /pacientes/:id': { cuerpo: pacienteDe() },
    ...api.rutas,
    'GET /pacientes/:id/odontograma': () => ({
      cuerpo: odontogramaDe({ hallazgos: api.estado.vigentes, ...odontograma }),
    }),
    'GET /pacientes/:id/dientes/:fdi/historial': ({ url }: { url: URL }) => ({
      cuerpo: { fdi: Number(url.pathname.split('/').at(-2)), entradas: [] },
    }),
    'GET /odontograma/diagnosticos': { cuerpo: { diagnosticos: [] } },
  };
  return { api, rutas: rutas as Parameters<typeof montar>[0] };
}

const de = (pedidos: PedidoRegistrado[], metodo: string, patron: RegExp) =>
  pedidos.filter((p) => p.metodo === metodo && patron.test(p.url.pathname));

const diente = (fdi: number) => screen.getByRole('button', { name: new RegExp(`^${fdi}, `) });

async function abrir(e = escenario(), sesion = ODONTOLOGO) {
  const f = montar(e.rutas, RUTA, sesion);
  await screen.findByRole('heading', { name: 'Odontograma resumido' });
  return f;
}

describe('Resumen 2D del odontograma', () => {
  it('arcadas con los colores clínicos: caries negra, X azul, arco rojo; sano sin marca', async () => {
    await abrir();
    const permanente = screen.getByRole('region', { name: 'Dentición permanente, 11 a 48' });
    expect(within(permanente).getAllByRole('button')).toHaveLength(32);
    const caries16 = diente(16);
    expect(caries16).toHaveAccessibleName(
      '16, Primer molar superior derecho: Caries clase I, cara oclusal (por realizar)',
    );
    expect(caries16.querySelectorAll('.w-od-glifo__caries')).toHaveLength(1);
    // 36: dos caries, una realizada (círculo vacío)
    expect(diente(36).querySelectorAll('.w-od-glifo__caries')).toHaveLength(2);
    expect(diente(36).querySelectorAll('.w-od-glifo__caries.is-realizada')).toHaveLength(1);
    expect(diente(28).querySelector('.w-od-glifo__extraccion')).not.toBeNull();
    expect(diente(41).querySelector('.w-od-glifo__periodontal')).not.toBeNull();
    expect(diente(37).querySelector('.w-od-glifo__corona.is-ausente')).not.toBeNull();
    // los demás, con su color de catálogo
    expect(diente(14).querySelector('circle[fill="#E0A100"]')).not.toBeNull();
    // sano: sin marcas
    const sano = diente(15);
    expect(sano).toHaveAccessibleName('15, Segundo premolar superior derecho: sano');
    expect(sano.querySelectorAll('circle, path')).toHaveLength(0);
  });

  it('conteos por tipo y «N por realizar · N realizados»', async () => {
    await abrir();
    const resumen = screen.getByRole('region', { name: 'Hallazgos por tipo' });
    // 9 hallazgos: 6 por realizar, 2 realizados y el ausente sin estado
    expect(within(resumen).getByText('6 por realizar · 2 realizados')).toBeInTheDocument();
    const tipos = within(resumen).getAllByRole('listitem');
    expect(tipos.map((li) => li.querySelector('.w-od-tipo__nombre')?.textContent)).toEqual([
      'Caries3',
      'Extracción indicada1',
      'Periodontal1',
      'Corona1',
      'Ausente1',
      'Movilidad1',
      'Fístula1',
    ]);
    // dentro de cada tipo, por estado con texto
    const caries = tipos[0] as HTMLElement;
    expect(within(caries).getByText('Por realizar')).toBeInTheDocument();
    expect(within(caries).getByText('Realizado')).toBeInTheDocument();
    expect(
      within(caries).getByRole('button', {
        name: '36: Caries clase V, cara vestibular, realizado',
      }),
    ).toHaveTextContent('36 V vestibular');
    // tocar un diente de la lista abre su ficha
    fireEvent.click(within(caries).getByRole('button', { name: /^16: / }));
    expect(await screen.findByRole('dialog', { name: /^16 · Primer molar/ })).toBeInTheDocument();
  });

  it('movilidad, fístula y lesión periapical resaltan el diente y sugieren radiografía', async () => {
    await abrir(escenario([...LAURA, hallazgoDe({ fdi: 46, tipo: 'lesion_periapical' })]));
    for (const f of [31, 36, 46]) {
      expect(diente(f)).toHaveClass('is-rx');
      expect(diente(f).getAttribute('aria-label')).toMatch(/Sugiere radiografía$/);
    }
    expect(diente(16)).not.toHaveClass('is-rx');
    expect(screen.getByText('Sugiere radiografía')).toBeInTheDocument();
    expect(
      screen.getByText('Movilidad, fístula o lesión periapical en 31, 36, 46.'),
    ).toBeInTheDocument();
  });

  it('dentición mixta: se ven las dos arcadas; elegir una sola avisa si la otra tiene hallazgos', async () => {
    await abrir(
      escenario([hallazgoDe({ fdi: 55, tipo: 'sellante' }), cariesDe(16, 'O', 'I')], {
        edad: 8,
        denticion: { sugerida: 'temporal', mixta: true },
      }),
    );
    expect(screen.getByRole('radio', { name: 'Las dos' })).toHaveAttribute('aria-checked', 'true');
    expect(
      screen.getByText(/Sugerida por la edad \(8 años\): temporal\. Dentición mixta/),
    ).toBeInTheDocument();
    const temporal = screen.getByRole('region', { name: 'Dentición temporal, 51 a 85' });
    expect(within(temporal).getAllByRole('button')).toHaveLength(20);
    expect(
      screen.getByRole('region', { name: 'Dentición permanente, 11 a 48' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Temporal 51–85' }));
    expect(screen.queryByRole('region', { name: 'Dentición permanente, 11 a 48' })).toBeNull();
    expect(
      screen.getByText('Permanente 11–48: 1 hallazgo. Elegí «Las dos» para verlos.'),
    ).toBeInTheDocument();
  });

  it('por edad, sin mixta: solo la sugerida, con cambio manual', async () => {
    await abrir(escenario([], { edad: 5, denticion: { sugerida: 'temporal', mixta: false } }));
    expect(screen.getByRole('region', { name: 'Dentición temporal, 51 a 85' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Dentición permanente, 11 a 48' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Permanente 11–48' }));
    expect(
      screen.getByRole('region', { name: 'Dentición permanente, 11 a 48' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Sin hallazgos vigentes: todos los dientes están sanos.'),
    ).toBeInTheDocument();
  });

  it('«Abrir odontograma 3D» lleva al 3D de ese paciente', async () => {
    await abrir();
    expect(screen.getByRole('link', { name: 'Abrir odontograma 3D' })).toHaveAttribute(
      'href',
      `${RUTA}/3d`,
    );
  });

  it('marcado sin 3D: tocar un diente, elegir el hallazgo en la lista (teclado) y aplicar', async () => {
    const e = escenario([]);
    const f = await abrir(e);
    fireEvent.click(diente(26));
    const hoja = await screen.findByRole('dialog', {
      name: '26 · Primer molar superior izquierdo',
    });
    const marcar = within(hoja).getByRole('region', { name: 'Marcar en este diente' });
    // caries por defecto: cara y clase como radios (solo las combinaciones válidas)
    const clases = within(marcar).getByRole('group', { name: 'Clase de Black' });
    expect(
      within(clases)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['I']);
    fireEvent.click(within(marcar).getByRole('radio', { name: 'mesial' }));
    const clasesM = within(marcar).getByRole('group', { name: 'Clase de Black' });
    expect(
      within(clasesM)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['II']);
    fireEvent.click(within(marcar).getByRole('radio', { name: 'Realizado' }));
    expect(
      within(marcar).getByText('Va a quedar: 26 · caries clase II, cara mesial (realizado)'),
    ).toBeInTheDocument();
    fireEvent.click(within(marcar).getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(de(f.pedidos, 'POST', /\/odontograma\/cambios$/)).toHaveLength(1));
    expect(de(f.pedidos, 'POST', /\/odontograma\/cambios$/)[0]?.cuerpo).toEqual({
      fdi: 26,
      cerrar: [],
      agregar: [
        {
          tipo: 'caries',
          cara: 'M',
          claseBlack: 'II',
          gradoMovilidad: null,
          estado: 'realizado',
          nota: null,
          reabre: null,
        },
      ],
      turnoId: null,
    });
    // el diente del resumen ya muestra la caries
    await waitFor(() =>
      expect(diente(26)).toHaveAccessibleName(
        '26, Primer molar superior izquierdo: Caries clase II, cara mesial (realizado)',
      ),
    );
    // otro hallazgo, elegido con la lista: movilidad
    fireEvent.click(within(marcar).getByRole('radio', { name: 'Movilidad' }));
    expect(within(marcar).queryByRole('group', { name: 'Cara' })).toBeNull();
    fireEvent.click(within(marcar).getByRole('button', { name: 'Aplicar' }));
    await waitFor(() => expect(e.api.estado.vigentes).toHaveLength(2));
  });

  it('en anteriores solo se ofrecen las caras y clases que corresponden', async () => {
    await abrir(escenario([]));
    fireEvent.click(diente(11));
    const hoja = await screen.findByRole('dialog', { name: /^11 ·/ });
    const caras = within(hoja).getByRole('group', { name: 'Cara' });
    // la incisal no admite ninguna clase en un incisivo
    expect(
      within(caras)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['M', 'D', 'V', 'L']);
    expect(within(hoja).getByRole('radio', { name: 'palatina' })).toBeInTheDocument();
    const clases = within(hoja).getByRole('group', { name: 'Clase de Black' });
    expect(
      within(clases)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['III', 'IV']);
  });

  it('un toque que la regla rechaza lo dice y no deja aplicar', async () => {
    await abrir(escenario([hallazgoDe({ fdi: 37, tipo: 'ausente' })]));
    fireEvent.click(diente(37));
    const hoja = await screen.findByRole('dialog', { name: /^37 ·/ });
    expect(within(hoja).getByText('37: diente ausente')).toBeInTheDocument();
    expect(within(hoja).getByRole('button', { name: 'Aplicar' })).toBeDisabled();
  });
});

describe('Resumen 2D: permisos', () => {
  it('asistente: ve el resumen y la ficha del diente, sin marcar ni cambiar estados', async () => {
    const f = await abrir(escenario(), ASISTENTE);
    fireEvent.click(diente(16));
    const hoja = await screen.findByRole('dialog', { name: /^16 ·/ });
    expect(within(hoja).queryByRole('region', { name: 'Marcar en este diente' })).toBeNull();
    expect(within(hoja).queryByRole('button', { name: /Marcar realizado/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deshacer' })).toBeNull();
    await within(hoja).findByText('Todavía no hay entradas para este diente.');
    expect(f.pedidos.filter((p) => p.metodo !== 'GET')).toHaveLength(0);
  });

  it('recepción: sin pestaña «Odontograma» y la ruta vuelve a Datos sin pedir nada clínico', async () => {
    const f = montar(escenario().rutas, RUTA, RECEPCION);
    await screen.findByRole('heading', { name: 'Ana Giménez', level: 1 });
    const pestanas = within(screen.getByRole('navigation', { name: 'Secciones de la ficha' }));
    expect(pestanas.queryByRole('link', { name: 'Odontograma' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Odontograma resumido' })).toBeNull();
    expect(de(f.pedidos, 'GET', /\/odontograma$/)).toHaveLength(0);
  });

  it('odontólogo: la pestaña aparece después de Datos', async () => {
    await abrir();
    const pestanas = within(screen.getByRole('navigation', { name: 'Secciones de la ficha' }));
    expect(pestanas.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Datos',
      'Odontograma',
      'Anamnesis',
      'Historial',
    ]);
    expect(pestanas.getByRole('link', { name: 'Odontograma' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
