/**
 * Odontograma: permisos (asistente solo ve, recepción nada, odontólogo todo, roles a medida),
 * aislamiento entre clínicas y una pasada adversarial como app_api (SQL directo, funciones
 * internas, contextos falsos, pedidos armados a mano).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  agregarEntradaHistorial,
  anularEntradaHistorial,
  aplicarCambioOdontograma,
  cambiarEstadoHallazgo,
  crearPool,
  diagnosticos,
  hallazgosDiente,
  historialDiente,
  obtenerOdontograma,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearEntradaHistorialDePrueba,
  crearHallazgoDePrueba,
  crearPacienteDePrueba,
  crearRolDePrueba,
  crearUsuarioDePrueba,
} from '../src/pruebas/index.js';
import { fallo } from './agenda-ayudas.js';
import { enTransaccion, intentar, nuevoPool, urls, valor } from './ayudas.js';
import {
  caries,
  como,
  crearFichaDePrueba,
  nuevo,
  type FichaDePrueba,
} from './odontograma-ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const apiPg = nuevoPool(urls().urlApi);
const api = crearPool(urls().urlApi, { max: 4 });

let A: FichaDePrueba;
let B: FichaDePrueba;
let hallazgoA: string;
let entradaA: string;

beforeAll(async () => {
  A = await crearFichaDePrueba(admin);
  B = await crearFichaDePrueba(admin);
  hallazgoA = (
    await crearHallazgoDePrueba(admin, {
      clinicaId: A.clinicaId,
      pacienteId: A.pacienteId,
      fdi: 16,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
      nota: 'Dato clínico de A',
    })
  ).hallazgoId;
  entradaA = (
    await crearEntradaHistorialDePrueba(admin, {
      clinicaId: A.clinicaId,
      pacienteId: A.pacienteId,
      fdi: 16,
      diagnostico: 'Pulpitis reversible',
    })
  ).entradaId;
});

type Operacion = [string, (tx: TransaccionConecta) => Promise<unknown>];
const lecturas = (): Operacion[] => [
  ['odontograma', (tx) => obtenerOdontograma(tx, A.pacienteId)],
  ['hallazgos del diente', (tx) => hallazgosDiente(tx, A.pacienteId, 16)],
  ['historial', (tx) => historialDiente(tx, A.pacienteId, 16)],
  ['diagnósticos', (tx) => diagnosticos(tx)],
];
const escrituras = (): Operacion[] => [
  [
    'marcar',
    (tx) =>
      aplicarCambioOdontograma(tx, A.pacienteId, {
        fdi: 17,
        agregar: [nuevo({ tipo: 'sellante' })],
      }),
  ],
  ['cambiar estado', (tx) => cambiarEstadoHallazgo(tx, hallazgoA, 'realizado')],
  ['agregar historial', (tx) => agregarEntradaHistorial(tx, A.pacienteId, 17, { nota: 'Control' })],
  ['anular historial', (tx) => anularEntradaHistorial(tx, entradaA, 'Prueba de permisos')],
];

async function sinPermiso(usuarioId: string, operaciones: Operacion[]) {
  for (const [nombre, fn] of operaciones) {
    const f = await fallo(como(api, A.clinicaId, usuarioId, fn));
    expect({ nombre, f: [f.codigo, f.restriccion] }).toEqual({
      nombre,
      f: ['42501', 'ficha_clinica_sin_permiso'],
    });
  }
}

describe('permisos por rol', () => {
  it('asistente: ve el odontograma, el historial y los diagnósticos; no marca, no cambia estados, no agrega ni anula', async () => {
    for (const [nombre, fn] of lecturas()) {
      await expect(
        como(api, A.clinicaId, A.asistente.usuarioId, fn),
        nombre,
      ).resolves.toBeDefined();
    }
    const o = await como(api, A.clinicaId, A.asistente.usuarioId, (tx) =>
      obtenerOdontograma(tx, A.pacienteId),
    );
    expect(o.hallazgos.map((h) => h.id)).toContain(hallazgoA);
    await sinPermiso(A.asistente.usuarioId, escrituras());
  });

  it('recepción: nada de la ficha clínica, por ningún camino (funciones, SELECT directo, auditoría)', async () => {
    await sinPermiso(A.recepcion.usuarioId, [...lecturas(), ...escrituras()]);
    await enTransaccion(
      apiPg,
      { clinica: A.clinicaId, usuario: A.recepcion.usuarioId },
      async (c) => {
        expect(await valor(c, 'select count(*)::int from app.hallazgo_dental')).toBe(0);
        expect(await valor(c, 'select count(*)::int from app.historial_diente')).toBe(0);
        expect(
          await valor(
            c,
            "select count(*)::int from app.audit_log where entidad in ('hallazgo_dental', 'historial_diente')",
          ),
        ).toBe(0);
        // El catálogo de dientes y los diagnósticos no son datos clínicos: se leen.
        expect(await valor(c, 'select count(*)::int from app.diente_catalogo')).toBe(52);
        expect(await valor(c, 'select count(*)::int from app.diagnostico_catalogo')).toBe(12);
      },
    );
    // Con ficha_clinica:ver (odontólogo) sí existen.
    await enTransaccion(
      apiPg,
      { clinica: A.clinicaId, usuario: A.odontologo.usuarioId },
      async (c) => {
        expect(await valor(c, 'select count(*)::int from app.hallazgo_dental')).toBe(1);
        expect(
          await valor(
            c,
            "select count(*)::int from app.audit_log where entidad = 'hallazgo_dental'",
          ),
        ).toBeGreaterThanOrEqual(1);
      },
    );
  });

  it('roles a medida: editar sin ver no marca; crear sin ver no agrega historial; anular sin ver no anula', async () => {
    const casos: [string[], Operacion][] = [
      [['ficha_clinica:editar'], escrituras()[0]!],
      [['ficha_clinica:editar'], escrituras()[1]!],
      [['ficha_clinica:crear'], escrituras()[2]!],
      [['ficha_clinica:anular'], escrituras()[3]!],
      [['ficha_clinica:ver', 'ficha_clinica:crear'], escrituras()[0]!],
      [['ficha_clinica:ver', 'ficha_clinica:editar'], escrituras()[2]!],
    ];
    for (const [permisos, operacion] of casos) {
      const { rolId } = await crearRolDePrueba(admin, { clinicaId: A.clinicaId, permisos });
      const u = await crearUsuarioDePrueba(admin, { clinicaId: A.clinicaId, rolId });
      await sinPermiso(u.usuarioId, [operacion]);
    }
    // ver + editar sí marca.
    const { rolId } = await crearRolDePrueba(admin, {
      clinicaId: A.clinicaId,
      permisos: ['ficha_clinica:ver', 'ficha_clinica:editar'],
    });
    const u = await crearUsuarioDePrueba(admin, { clinicaId: A.clinicaId, rolId });
    const d = await como(api, A.clinicaId, u.usuarioId, (tx) =>
      aplicarCambioOdontograma(tx, A.pacienteId, {
        fdi: 18,
        agregar: [nuevo({ tipo: 'sellante' })],
      }),
    );
    expect(d.hallazgos).toHaveLength(1);
  });
});

describe('aislamiento entre clínicas', () => {
  it('desde B, lo de A no existe: paciente, hallazgo, entrada; cerrar un id de A choca sin tocarlo', async () => {
    const enB = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
      como(api, B.clinicaId, B.odontologo.usuarioId, fn);
    expect(await fallo(enB((tx) => obtenerOdontograma(tx, A.pacienteId)))).toMatchObject({
      codigo: 'P0002',
      restriccion: 'paciente_no_encontrado',
    });
    expect(
      await fallo(enB((tx) => cambiarEstadoHallazgo(tx, hallazgoA, 'realizado'))),
    ).toMatchObject({
      codigo: 'P0002',
      restriccion: 'hallazgo_no_encontrado',
    });
    expect(
      await fallo(enB((tx) => anularEntradaHistorial(tx, entradaA, 'Desde otra clínica'))),
    ).toMatchObject({
      codigo: 'P0002',
      restriccion: 'historial_no_encontrado',
    });
    expect(
      await fallo(
        enB((tx) => aplicarCambioOdontograma(tx, B.pacienteId, { fdi: 16, cerrar: [hallazgoA] })),
      ),
    ).toMatchObject({ codigo: '40001', restriccion: 'odontograma_conflicto', campo: 'cerrar.0' });
    expect(
      await fallo(
        enB((tx) =>
          agregarEntradaHistorial(tx, B.pacienteId, 16, {
            nota: 'x',
            profesionalId: A.profesionalId,
          }),
        ),
      ),
    ).toMatchObject({ restriccion: 'historial_profesional_invalido' });
    await enTransaccion(
      apiPg,
      { clinica: B.clinicaId, usuario: B.odontologo.usuarioId },
      async (c) => {
        expect(
          await valor(c, 'select count(*)::int from app.hallazgo_dental where id = $1', [
            hallazgoA,
          ]),
        ).toBe(0);
        expect(
          await valor(c, 'select count(*)::int from app.historial_diente where id = $1', [
            entradaA,
          ]),
        ).toBe(0);
      },
    );
    // Sigue vigente y sin anular en A.
    const o = await como(api, A.clinicaId, A.odontologo.usuarioId, (tx) =>
      obtenerOdontograma(tx, A.pacienteId),
    );
    expect(o.hallazgos.find((h) => h.id === hallazgoA)?.estado).toBe('por_realizar');
  });

  it('un contexto falso (usuario de A con la clínica de B) no tiene permisos', async () => {
    const f = await fallo(
      enTransaccion(apiPg, { clinica: B.clinicaId, usuario: A.odontologo.usuarioId }, (c) =>
        c.query('select app.odontograma($1)', [B.pacienteId]),
      ),
    );
    expect(f).toMatchObject({ codigo: '42501', restriccion: 'ficha_clinica_sin_permiso' });
  });
});

describe('pasada adversarial como app_api', () => {
  it('no escribe las tablas directo ni ejecuta las funciones internas', async () => {
    await enTransaccion(
      apiPg,
      { clinica: A.clinicaId, usuario: A.odontologo.usuarioId },
      async (c) => {
        const ataques: string[] = [
          `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, estado)
         values ('${A.clinicaId}', '${A.pacienteId}', 17, 'corona', 'por_realizar')`,
          `update app.hallazgo_dental set vigente_hasta = null`,
          `update app.hallazgo_dental set nota = 'pisada' where id = '${hallazgoA}'`,
          `delete from app.hallazgo_dental`,
          `truncate app.hallazgo_dental`,
          `insert into app.historial_diente (clinica_id, paciente_id, fdi, fecha, nota)
         values ('${A.clinicaId}', '${A.pacienteId}', 17, current_date, 'x')`,
          `update app.historial_diente set anulado_en = null, motivo_anulacion = null`,
          `delete from app.historial_diente`,
          `insert into app.diente_catalogo (fdi, denticion, tipo, anterior) values (19, 'adulto', 'molar', false)`,
          `update app.diente_catalogo set tipo = 'molar'`,
          `insert into app.diagnostico_catalogo (clinica_id, texto) values ('${A.clinicaId}', 'x')`,
          `select app.sembrar_diagnosticos('${A.clinicaId}')`,
          `select app.bloquear_diente('${A.pacienteId}', 16)`,
          `select app.hallazgos_vigentes_json('${A.pacienteId}')`,
          `select app.entradas_historial_json(null, null)`,
          `select app.exigir_permiso_ficha(array['ver'])`,
          `select app.lanzar_conflicto_odontograma(null, 16, 'x', 'x')`,
          `select app.motivo_clase_invalida(16, 'O', 'I')`,
          `select app.proteger_hallazgo()`,
        ];
        for (const ataque of ataques) {
          const r = await intentar(c, ataque);
          expect({ ataque, r: r.ok ? 'pasó' : r.codigo }).toEqual({ ataque, r: '42501' });
        }
      },
    );
  });

  it('pedidos armados a mano: claves de más, autor falso, tipos raros, ids ajenos', async () => {
    const p = A.pacienteId;
    const llamar = (cerrar: string, agregar: string, fdi = 26) =>
      enTransaccion(apiPg, { clinica: A.clinicaId, usuario: A.odontologo.usuarioId }, (c) =>
        intentar(c, 'select app.aplicar_cambio_odontograma($1, $2, $3::uuid[], $4::jsonb)', [
          p,
          fdi,
          cerrar,
          agregar,
        ]),
      );
    const casos: [string, string, string][] = [
      [
        '{}',
        JSON.stringify([{ tipo: 'corona', estado: 'por_realizar', detectadoPor: randomUUID() }]),
        'hallazgo_invalido',
      ],
      [
        '{}',
        JSON.stringify([{ tipo: 'corona', estado: 'por_realizar', vigenteHasta: '2000-01-01' }]),
        'hallazgo_invalido',
      ],
      [
        '{}',
        JSON.stringify([{ tipo: 'movilidad', estado: 'por_realizar', gradoMovilidad: '2' }]),
        'hallazgo_grado_movilidad',
      ],
      [
        '{}',
        JSON.stringify([{ tipo: 'movilidad', estado: 'por_realizar', gradoMovilidad: 2.5 }]),
        'hallazgo_grado_movilidad',
      ],
      ['{}', JSON.stringify([{ tipo: ['caries'], estado: 'por_realizar' }]), 'hallazgo_tipo'],
      [
        '{}',
        JSON.stringify([{ tipo: 'caries', cara: 'o', claseBlack: 'I', estado: 'por_realizar' }]),
        'hallazgo_cara',
      ],
      [
        '{}',
        JSON.stringify([
          { tipo: 'corona', estado: 'por_realizar', "nota'); drop table app.paciente; --": 1 },
        ]),
        'hallazgo_invalido',
      ],
      ['{}', JSON.stringify({ tipo: 'corona' }), 'odontograma_cambio_invalido'],
      ['{}', JSON.stringify([null]), 'hallazgo_invalido'],
      [
        '{}',
        JSON.stringify([{ tipo: 'corona', estado: 'por_realizar', nota: 5 }]),
        'hallazgo_nota',
      ],
    ];
    for (const [cerrar, agregar, restriccion] of casos) {
      const r = await llamar(cerrar, agregar);
      expect({ agregar, r }).toMatchObject({
        agregar,
        r: { ok: false, codigo: '22023', restriccion },
      });
    }
    // Un hallazgo de otro paciente de la misma clínica no se cierra desde este.
    const otro = await crearHallazgoDePrueba(admin, {
      clinicaId: A.clinicaId,
      pacienteId: (await crearPacienteDePrueba(admin, { clinicaId: A.clinicaId })).pacienteId,
      fdi: 26,
      tipo: 'corona',
    });
    const r = await llamar(`{${otro.hallazgoId}}`, '[]');
    expect(r).toMatchObject({ ok: false, codigo: '40001', restriccion: 'odontograma_conflicto' });
    // El autor y las fechas los pone la base: realizado por quien está en el contexto, ahora.
    const d = await como(api, A.clinicaId, A.odontologo.usuarioId, (tx) =>
      aplicarCambioOdontograma(tx, p, {
        fdi: 24,
        agregar: [caries('M', 'II', { estado: 'realizado' })],
      }),
    );
    const fila = await enTransaccion(
      admin,
      { clinica: A.clinicaId },
      async (c) =>
        (
          await c.query<{ detectado_por: string; realizado_por: string; reciente: boolean }>(
            `select detectado_por, realizado_por, now() - detectado_en < interval '1 minute' as reciente
           from app.hallazgo_dental where id = $1`,
            [d.hallazgos[0]!.id],
          )
        ).rows[0],
    );
    expect(fila).toEqual({
      detectado_por: A.odontologo.usuarioId,
      realizado_por: A.odontologo.usuarioId,
      reciente: true,
    });
  });
});
