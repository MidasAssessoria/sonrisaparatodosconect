/**
 * Equipo sin WebGL (doc 12 regla 12): el 3D no se ofrece y el resumen 2D es la forma de marcar.
 */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  IDS_PACIENTES,
  montar,
  PERMISOS_ODONTOLOGO,
  ROL_ODONTOLOGO,
  pacienteDe,
  servidorOdontograma,
} from '../test/fabricas.js';

vi.mock('./motor/soporte.js', () => ({ hayWebGL: () => false, calidadSugerida: () => 'simple' }));

const { Odontograma3D } = await import('./motor/Odontograma3D.js');

describe('Sin WebGL', () => {
  it('la pestaña no ofrece el 3D y explica cómo marcar desde el 2D', async () => {
    const api = servidorOdontograma();
    montar(
      { 'GET /pacientes/:id': { cuerpo: pacienteDe() }, ...api.rutas },
      `/pacientes/${IDS_PACIENTES.ana}/odontograma`,
      { permisos: PERMISOS_ODONTOLOGO, rol: ROL_ODONTOLOGO },
    );
    await screen.findByRole('heading', { name: 'Odontograma resumido' });
    expect(screen.queryByRole('link', { name: 'Abrir odontograma 3D' })).toBeNull();
    expect(
      screen.getByText(
        'Este equipo no puede mostrar el 3D. Marcá desde acá: tocá un diente y elegí el hallazgo en la lista.',
      ),
    ).toBeInTheDocument();
    // los dientes siguen siendo botones para abrir la ficha y marcar
    const permanente = screen.getByRole('region', { name: 'Dentición permanente, 11 a 48' });
    expect(within(permanente).getAllByRole('button')).toHaveLength(32);
  });

  it('el visor, si igual se abre, no crea ningún lienzo y manda al 2D', () => {
    const { container } = render(
      <Odontograma3D
        denticion="adulto"
        estado={{}}
        herramienta="caries"
        estadoNuevo="por_realizar"
      />,
    );
    expect(container.querySelector('canvas')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent('Marcá desde el resumen 2D de la ficha');
  });
});
