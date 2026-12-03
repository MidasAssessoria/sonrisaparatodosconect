/**
 * Concurrencia del odontograma contra Postgres real: muchos cambios simultáneos sobre el mismo
 * diente que agregan la misma caries o el mismo tipo dejan exactamente uno; los demás reciben el
 * conflicto tipado (40001 odontograma_conflicto), nunca un deadlock ni un error genérico. «Ausente»
 * y extracción contra caries a la vez, cerrar dos veces el mismo hallazgo, y las restricciones de la tabla solas
 * (dos sesiones que escriben directo, sin las funciones ni su bloqueo).
 */
import type { HallazgosDiente } from '@conecta/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  aplicarCambioOdontograma,
  conflictoOdontograma,
  crearPool,
  obtenerOdontograma,
  type DatosCambioOdontograma,
} from '../src/index.js';
import { crearPacienteDePrueba } from '../src/pruebas/index.js';
import { enTransaccion, nuevoPool, urls, valor } from './ayudas.js';
import {
  caries,
  como,
  crearFichaDePrueba,
  nuevo,
  type FichaDePrueba,
} from './odontograma-ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const PEDIDOS = 20;
const api = crearPool(urls().urlApi, { max: PEDIDOS });

let F: FichaDePrueba;

afterAll(async () => {
  await api.end();
});

beforeAll(async () => {
  F = await crearFichaDePrueba(admin);
  // Las conexiones abiertas antes, así los pedidos salen de verdad juntos.
  const clientes = await Promise.all(Array.from({ length: PEDIDOS }, () => api.connect()));
  for (const cliente of clientes) cliente.release();
});

const cambiar = (pacienteId: string, cambio: DatosCambioOdontograma) =>
  como(api, F.clinicaId, F.odontologo.usuarioId, (tx) =>
    aplicarCambioOdontograma(tx, pacienteId, cambio),
  );

async function paciente(): Promise<string> {
  return (await crearPacienteDePrueba(admin, { clinicaId: F.clinicaId })).pacienteId;
}

interface Resumen {
  ok: HallazgosDiente[];
  conflictos: (string | null)[];
  otros: unknown[];
}

async function aLaVez(pedidos: (() => Promise<HallazgosDiente>)[]): Promise<Resumen> {
  const resultados = await Promise.allSettled(pedidos.map((p) => p()));
  const resumen: Resumen = { ok: [], conflictos: [], otros: [] };
  for (const r of resultados) {
    if (r.status === 'fulfilled') resumen.ok.push(r.value);
    else {
      const c = conflictoOdontograma(r.reason);
      if (c) resumen.conflictos.push(c.campo);
      else resumen.otros.push(r.reason);
    }
  }
  return resumen;
}

const vigentes = (pacienteId: string) =>
  como(api, F.clinicaId, F.odontologo.usuarioId, (tx) => obtenerOdontograma(tx, pacienteId));

describe('dos (o veinte) personas marcan el mismo diente a la vez', () => {
  it('la misma caries: una gana, las demás reciben el conflicto en agregar.0.cara', async () => {
    const p = await paciente();
    const r = await aLaVez(
      Array.from(
        { length: PEDIDOS },
        () => () => cambiar(p, { fdi: 16, agregar: [caries('O', 'I')] }),
      ),
    );
    expect(r.otros).toEqual([]);
    expect(r.ok).toHaveLength(1);
    expect(r.conflictos).toEqual(Array.from({ length: PEDIDOS - 1 }, () => 'agregar.0.cara'));
    expect((await vigentes(p)).hallazgos).toHaveLength(1);
  });

  it('el mismo tipo (corona): una gana', async () => {
    const p = await paciente();
    const r = await aLaVez(
      Array.from(
        { length: PEDIDOS },
        () => () => cambiar(p, { fdi: 46, agregar: [nuevo({ tipo: 'corona' })] }),
      ),
    );
    expect(r.otros).toEqual([]);
    expect(r.ok).toHaveLength(1);
    expect(r.conflictos).toHaveLength(PEDIDOS - 1);
    expect((await vigentes(p)).hallazgos.map((h) => h.tipo)).toEqual(['corona']);
  });

  it('«ausente» contra caries a la vez: queda uno solo de los dos, nunca los dos', async () => {
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const p = await paciente();
      const r = await aLaVez(
        Array.from(
          { length: PEDIDOS },
          (_, i) => () =>
            cambiar(p, {
              fdi: 36,
              agregar: [
                i % 2 === 0
                  ? nuevo({ tipo: 'ausente' })
                  : caries(i % 4 === 1 ? 'O' : 'V', i % 4 === 1 ? 'I' : 'V'),
              ],
            }),
        ),
      );
      expect(r.otros).toEqual([]);
      const tipos = (await vigentes(p)).hallazgos.map((h) => h.tipo);
      // Ausente solo, o caries (de una o de las dos caras) sin ausente.
      if (tipos.includes('ausente')) expect(tipos).toEqual(['ausente']);
      else expect(tipos.length > 0 && tipos.every((t) => t === 'caries')).toBe(true);
      expect(r.ok.length + r.conflictos.length).toBe(PEDIDOS);
    }
  });

  it('extracción indicada contra caries a la vez: nunca quedan las dos', async () => {
    for (let vuelta = 0; vuelta < 3; vuelta++) {
      const p = await paciente();
      const r = await aLaVez(
        Array.from(
          { length: PEDIDOS },
          (_, i) => () =>
            cambiar(p, {
              fdi: 46,
              agregar: [i % 2 === 0 ? nuevo({ tipo: 'extraccion_indicada' }) : caries('O', 'I')],
            }),
        ),
      );
      expect(r.otros).toEqual([]);
      expect(r.ok).toHaveLength(1);
      expect((await vigentes(p)).hallazgos).toHaveLength(1);
    }
  });

  it('cerrar dos veces el mismo hallazgo: uno lo cierra, el otro recibe el conflicto en cerrar.0', async () => {
    const p = await paciente();
    const d = await cambiar(p, {
      fdi: 21,
      agregar: [nuevo({ tipo: 'implante', estado: 'realizado' })],
    });
    const id = d.hallazgos[0]!.id;
    const r = await aLaVez(
      Array.from({ length: PEDIDOS }, () => () => cambiar(p, { fdi: 21, cerrar: [id] })),
    );
    expect(r.otros).toEqual([]);
    expect(r.ok).toHaveLength(1);
    expect(r.conflictos).toEqual(Array.from({ length: PEDIDOS - 1 }, () => 'cerrar.0'));
    const cerrado = await enTransaccion(admin, { clinica: F.clinicaId }, (c) =>
      valor<boolean>(c, 'select vigente_hasta is not null from app.hallazgo_dental where id = $1', [
        id,
      ]),
    );
    expect(cerrado).toBe(true);
  });

  it('dientes distintos no se esperan entre sí: todos se guardan', async () => {
    const p = await paciente();
    const dientes = [
      11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28, 31, 32, 33, 34,
    ];
    const r = await aLaVez(
      dientes.map((fdi) => () => cambiar(p, { fdi, agregar: [nuevo({ tipo: 'sellante' })] })),
    );
    expect(r.otros).toEqual([]);
    expect(r.ok).toHaveLength(dientes.length);
    expect((await vigentes(p)).hallazgos).toHaveLength(dientes.length);
  });
});

describe('las restricciones de la tabla solas, con dos sesiones (sin las funciones ni su bloqueo)', () => {
  /** Dos transacciones del dueño: la segunda espera a la primera y falla cuando ella confirma. */
  async function segundaFalla(primera: string, segunda: string, parametros: unknown[]) {
    const a = await admin.connect();
    const b = await admin.connect();
    try {
      for (const c of [a, b]) {
        await c.query('begin');
        await c.query("select set_config('app.clinica_id', $1, true)", [F.clinicaId]);
      }
      await a.query(primera, parametros);
      let termino = false;
      const pendiente = b.query(segunda, parametros).then(
        () => {
          termino = true;
          return null;
        },
        (e: { code?: string; constraint?: string }) => {
          termino = true;
          return { codigo: e.code, restriccion: e.constraint };
        },
      );
      await new Promise((r) => setTimeout(r, 300));
      expect(termino).toBe(false); // espera a la primera
      await a.query('commit');
      const error = await pendiente;
      await b.query('rollback');
      return error;
    } finally {
      a.release();
      b.release();
    }
  }

  const insertar = (
    tipo: string,
    cara: string | null,
    clase: string | null,
    estado: string | null,
  ) =>
    `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, cara, clase_black, estado)
     values ($1, $2, 37, '${tipo}', ${cara ? `'${cara}'` : 'null'}, ${clase ? `'${clase}'` : 'null'}, ${estado ? `'${estado}'` : 'null'})`;

  it('la misma caries vigente: 23505 hallazgo_dental_caries_vigente_key', async () => {
    const p = await paciente();
    const sql = insertar('caries', 'O', 'I', 'por_realizar');
    expect(await segundaFalla(sql, sql, [F.clinicaId, p])).toEqual({
      codigo: '23505',
      restriccion: 'hallazgo_dental_caries_vigente_key',
    });
  });

  it('el mismo tipo vigente: 23505 hallazgo_dental_tipo_vigente_key', async () => {
    const p = await paciente();
    const sql = insertar('periodontal', null, null, 'por_realizar');
    expect(await segundaFalla(sql, sql, [F.clinicaId, p])).toEqual({
      codigo: '23505',
      restriccion: 'hallazgo_dental_tipo_vigente_key',
    });
  });

  it('«ausente» contra caries y caries contra «ausente»: 23P01 hallazgo_dental_ausente_excluye', async () => {
    const p = await paciente();
    expect(
      await segundaFalla(
        insertar('ausente', null, null, null),
        insertar('caries', 'O', 'I', 'por_realizar'),
        [F.clinicaId, p],
      ),
    ).toEqual({ codigo: '23P01', restriccion: 'hallazgo_dental_ausente_excluye' });
    const q = await paciente();
    expect(
      await segundaFalla(
        insertar('extraccion_indicada', null, null, 'por_realizar'),
        insertar('ausente', null, null, null),
        [F.clinicaId, q],
      ),
    ).toEqual({ codigo: '23P01', restriccion: 'hallazgo_dental_ausente_excluye' });
  });

  it('extracción indicada contra caries, en los dos sentidos: 23P01 hallazgo_dental_extraccion_excluye', async () => {
    const p = await paciente();
    expect(
      await segundaFalla(
        insertar('extraccion_indicada', null, null, 'por_realizar'),
        insertar('caries', 'O', 'I', 'por_realizar'),
        [F.clinicaId, p],
      ),
    ).toEqual({ codigo: '23P01', restriccion: 'hallazgo_dental_extraccion_excluye' });
    const q = await paciente();
    expect(
      await segundaFalla(
        insertar('caries', 'D', 'II', 'por_realizar'),
        insertar('extraccion_indicada', null, null, 'por_realizar'),
        [F.clinicaId, q],
      ),
    ).toEqual({ codigo: '23P01', restriccion: 'hallazgo_dental_extraccion_excluye' });
  });
});
