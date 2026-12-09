/**
 * Odontograma (Sprint 6): matriz de permisos de las 7 rutas con los roles de sistema tal como los
 * crea la base (asistente solo ve; recepción y administración no ven la ficha clínica), 401 sin
 * sesión, 404 con registros de otra clínica (o que no existen), la forma exacta del contrato en el
 * camino feliz, el `:fdi` de la ruta y un rol propio con permiso de escritura pero sin `ver`.
 */
import { randomUUID } from 'node:crypto';
import { crearRolDePrueba } from '@conecta/db/pruebas';
import {
  diagnosticosSchema,
  entradaHistorialDienteSchema,
  hallazgoSchema,
  historialDienteSchema,
  odontogramaSchema,
  resultadoCambioOdontogramaSchema,
  RUTAS_API,
  type RolSistema,
} from '@conecta/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  comoSistema,
  crearClinica,
  crearPersona,
  crearPrueba,
  esperarError,
  segun,
  type Clinica,
  type Prueba,
} from './ayudas.js';
import { entrada, hallazgo } from './odontograma-ayudas.js';
import { paciente } from './pacientes-ayudas.js';

type Metodo = 'get' | 'post' | 'patch';

const ROLES: RolSistema[] = ['dueno', 'administracion', 'odontologo', 'asistente', 'recepcion'];

interface Caso {
  ruta: string;
  metodo: Metodo;
  preparar: (clinicaId: string) => Promise<{ ruta: string; cuerpo?: object }>;
  estadoOk: number;
  esquema: z.ZodType;
  pueden: RolSistema[];
  /** Ruta con un registro de la clínica (para la prueba de otra clínica). */
  conRegistro: boolean;
}

let prueba: Prueba;
let a: Clinica;
let b: Clinica;
const tokens = {} as Record<RolSistema, string>;

beforeAll(async () => {
  prueba = await crearPrueba();
  [a, b] = await Promise.all([
    crearClinica(prueba, { sedes: 1 }),
    crearClinica(prueba, { sedes: 1 }),
  ]);
  tokens.dueno = await a.dueno.token();
  for (const rol of ROLES.filter((r) => r !== 'dueno')) {
    tokens[rol] = await (await crearPersona(prueba, a.clinicaId, { rol })).token();
  }
});

afterAll(async () => {
  await prueba.cerrar();
});

const LECTORES: RolSistema[] = ['dueno', 'odontologo', 'asistente'];
const ESCRITORES: RolSistema[] = ['dueno', 'odontologo'];

const CASOS: Caso[] = [
  {
    ruta: 'GET /pacientes/:id/odontograma',
    metodo: 'get',
    preparar: async (c) => {
      const id = await paciente(prueba, c);
      await hallazgo(prueba, c, id, { fdi: 16, tipo: 'caries', cara: 'O', claseBlack: 'I' });
      return { ruta: `/pacientes/${id}/odontograma` };
    },
    estadoOk: 200,
    esquema: odontogramaSchema,
    pueden: LECTORES,
    conRegistro: true,
  },
  {
    ruta: 'POST /pacientes/:id/odontograma/cambios',
    metodo: 'post',
    preparar: async (c) => ({
      ruta: `/pacientes/${await paciente(prueba, c)}/odontograma/cambios`,
      cuerpo: { fdi: 21, agregar: [{ tipo: 'corona', estado: 'por_realizar' }] },
    }),
    estadoOk: 200,
    esquema: resultadoCambioOdontogramaSchema,
    pueden: ESCRITORES,
    conRegistro: true,
  },
  {
    ruta: 'PATCH /hallazgos/:id/estado',
    metodo: 'patch',
    preparar: async (c) => {
      const id = await hallazgo(prueba, c, await paciente(prueba, c), {
        fdi: 36,
        tipo: 'endodoncia',
      });
      return { ruta: `/hallazgos/${id}/estado`, cuerpo: { estado: 'realizado' } };
    },
    estadoOk: 200,
    esquema: hallazgoSchema,
    pueden: ESCRITORES,
    conRegistro: true,
  },
  {
    ruta: 'GET /pacientes/:id/dientes/:fdi/historial',
    metodo: 'get',
    preparar: async (c) => {
      const id = await paciente(prueba, c);
      await entrada(prueba, c, id, { fdi: 11 });
      return { ruta: `/pacientes/${id}/dientes/11/historial` };
    },
    estadoOk: 200,
    esquema: historialDienteSchema,
    pueden: LECTORES,
    conRegistro: true,
  },
  {
    ruta: 'POST /pacientes/:id/dientes/:fdi/historial',
    metodo: 'post',
    preparar: async (c) => ({
      ruta: `/pacientes/${await paciente(prueba, c)}/dientes/46/historial`,
      cuerpo: { diagnostico: 'Caries profunda', tratamiento: 'Restauración' },
    }),
    estadoOk: 201,
    esquema: entradaHistorialDienteSchema,
    pueden: ESCRITORES,
    conRegistro: true,
  },
  {
    ruta: 'POST /historial-diente/:id/anular',
    metodo: 'post',
    preparar: async (c) => {
      const id = await entrada(prueba, c, await paciente(prueba, c), { fdi: 26 });
      return { ruta: `/historial-diente/${id}/anular`, cuerpo: { motivo: 'Cargada por error' } };
    },
    estadoOk: 200,
    esquema: entradaHistorialDienteSchema,
    pueden: ESCRITORES,
    conRegistro: true,
  },
  {
    ruta: 'GET /odontograma/diagnosticos',
    metodo: 'get',
    preparar: () => Promise.resolve({ ruta: '/odontograma/diagnosticos' }),
    estadoOk: 200,
    esquema: diagnosticosSchema,
    pueden: LECTORES,
    conRegistro: false,
  },
];

/** Reemplaza el id de la ruta (paciente, hallazgo o entrada) por uno al azar. */
const conIdInexistente = (ruta: string): string =>
  ruta.replace(
    /^\/([a-z-]+)\/[0-9a-f-]{36}/,
    (_t, recurso: string) => `/${recurso}/${randomUUID()}`,
  );

describe('odontograma: permisos y aislamiento', () => {
  it('la matriz cubre exactamente las rutas del Sprint 6 del contrato', () => {
    const delSprint = RUTAS_API.filter((r) =>
      /\/(odontograma|hallazgos|dientes|historial-diente)(\/|$| )/.test(r),
    ).map((r) => r.split(' ').slice(0, 2).join(' '));
    expect(CASOS.map((c) => c.ruta).sort()).toEqual([...delSprint].sort());
  });

  for (const caso of CASOS) {
    describe(caso.ruta, () => {
      it('401 sin sesión', async () => {
        const { ruta, cuerpo } = await caso.preparar(a.clinicaId);
        await esperarError(prueba.pedir(caso.metodo, ruta, { cuerpo }), 401, 'no_autenticado');
      });

      for (const rol of ROLES) {
        const puede = caso.pueden.includes(rol);
        it(`${rol}: ${puede ? String(caso.estadoOk) : '403'}`, async () => {
          const { ruta, cuerpo } = await caso.preparar(a.clinicaId);
          const pedido = prueba.pedir(caso.metodo, ruta, { token: tokens[rol], cuerpo });
          if (!puede) {
            const respuesta = await esperarError(pedido, 403, 'sin_permiso');
            // Nada del registro en el 403.
            expect(Object.keys(respuesta.body as object).sort()).toEqual(['codigo', 'mensaje']);
            return;
          }
          const respuesta = await pedido;
          expect(respuesta.status, JSON.stringify(respuesta.body)).toBe(caso.estadoOk);
          // La forma exacta: el esquema estricto no deja claves de más.
          const estricto = (caso.esquema as z.ZodObject).strict();
          segun(estricto, respuesta.body);
        });
      }

      if (caso.conRegistro) {
        it('404 con un registro de otra clínica (y con uno que no existe)', async () => {
          const deB = await caso.preparar(b.clinicaId);
          await esperarError(
            prueba.pedir(caso.metodo, deB.ruta, { token: tokens.dueno, cuerpo: deB.cuerpo }),
            404,
            'no_encontrado',
          );
          await esperarError(
            prueba.pedir(caso.metodo, conIdInexistente(deB.ruta), {
              token: tokens.dueno,
              cuerpo: deB.cuerpo,
            }),
            404,
            'no_encontrado',
          );
        });
      }
    });
  }

  it('la forma de cada hallazgo, entrada y odontograma no tiene claves de más', async () => {
    const id = await paciente(prueba, a.clinicaId);
    await hallazgo(prueba, a.clinicaId, id, {
      fdi: 16,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
    });
    await entrada(prueba, a.clinicaId, id, { fdi: 16 });
    const o = await prueba
      .pedir('get', `/pacientes/${id}/odontograma`, { token: tokens.dueno })
      .expect(200);
    segun(
      odontogramaSchema.extend({ hallazgos: hallazgoSchema.strict().array() }).strict(),
      o.body,
    );
    const h = await prueba
      .pedir('get', `/pacientes/${id}/dientes/16/historial`, { token: tokens.dueno })
      .expect(200);
    segun(
      historialDienteSchema.extend({ entradas: entradaHistorialDienteSchema.strict().array() }),
      h.body,
    );
  });

  it('diagnósticos: el catálogo de cada clínica, sembrado con los de la maqueta', async () => {
    const deA = segun(
      diagnosticosSchema,
      (await prueba.pedir('get', '/odontograma/diagnosticos', { token: tokens.dueno }).expect(200))
        .body,
    );
    expect(deA.diagnosticos.length).toBeGreaterThan(0);
    await comoSistema(
      prueba.admin,
      b.clinicaId,
      `insert into app.diagnostico_catalogo (clinica_id, texto, orden) values ($1, 'Solo de B', 999)`,
      [b.clinicaId],
    );
    const otraVez = segun(
      diagnosticosSchema,
      (await prueba.pedir('get', '/odontograma/diagnosticos', { token: tokens.dueno }).expect(200))
        .body,
    );
    expect(otraVez.diagnosticos).not.toContain('Solo de B');
    const deB = segun(
      diagnosticosSchema,
      (
        await prueba
          .pedir('get', '/odontograma/diagnosticos', { token: await b.dueno.token() })
          .expect(200)
      ).body,
    );
    expect(deB.diagnosticos).toContain('Solo de B');
  });

  describe(':fdi de la ruta', () => {
    it('un diente que no existe responde 404, en la lectura y en el alta', async () => {
      const id = await paciente(prueba, a.clinicaId);
      for (const fdi of ['19', '99', '10', '86', '016', '16.0', '+16', 'abc', '1e1']) {
        await esperarError(
          prueba.pedir('get', `/pacientes/${id}/dientes/${fdi}/historial`, {
            token: tokens.dueno,
          }),
          404,
          'no_encontrado',
        );
        await esperarError(
          prueba.pedir('post', `/pacientes/${id}/dientes/${fdi}/historial`, {
            token: tokens.dueno,
            cuerpo: { nota: 'Nota' },
          }),
          404,
          'no_encontrado',
        );
      }
      // Temporales: 51–55 … 81–85.
      await prueba
        .pedir('get', `/pacientes/${id}/dientes/85/historial`, { token: tokens.dueno })
        .expect(200);
    });

    it('sin permiso, 403 antes de mirar el diente', async () => {
      const id = await paciente(prueba, a.clinicaId);
      await esperarError(
        prueba.pedir('get', `/pacientes/${id}/dientes/99/historial`, {
          token: tokens.recepcion,
        }),
        403,
        'sin_permiso',
      );
    });
  });

  it('un rol con editar, crear y anular pero sin ver la ficha: 403 en las escrituras', async () => {
    const { rolId } = await crearRolDePrueba(prueba.admin, {
      clinicaId: a.clinicaId,
      permisos: ['ficha_clinica:editar', 'ficha_clinica:crear', 'ficha_clinica:anular'],
    });
    const persona = await crearPersona(prueba, a.clinicaId, { rol: 'asistente' });
    await comoSistema(
      prueba.admin,
      a.clinicaId,
      'update app.membresia set rol_id = $2 where id = $1',
      [persona.membresiaId, rolId],
    );
    const token = await persona.token();
    for (const caso of CASOS.filter((c) => c.metodo !== 'get')) {
      const { ruta, cuerpo } = await caso.preparar(a.clinicaId);
      await esperarError(prueba.pedir(caso.metodo, ruta, { token, cuerpo }), 403, 'sin_permiso');
    }
  });
});
