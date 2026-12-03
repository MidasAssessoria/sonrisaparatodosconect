/**
 * Odontograma (Sprint 6, migraciones 0033–0034) contra Postgres real, como app_api: reglas fijas
 * (catálogo de dientes y clase de Black contra @conecta/shared), cambio atómico por diente y sus
 * errores tipados, vigencias (nada se borra, una fila cerrada no cambia), estado de tratamiento,
 * historial del diente, lectura (edad y dentición), diagnósticos y auditoría.
 */
import {
  CARAS,
  CLASES_BLACK,
  denticionDe,
  esAnterior,
  esFdiValido,
  fdisDe,
  hallazgoSchema,
  historialDienteSchema,
  motivoClaseInvalida,
  odontogramaSchema,
  tipoDiente,
  type Cara,
  type ClaseBlack,
} from '@conecta/shared';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  agregarEntradaHistorial,
  anularEntradaHistorial,
  aplicarCambioOdontograma,
  cambiarEstadoHallazgo,
  conflictoOdontograma,
  crearPool,
  diagnosticos,
  historialDiente,
  intentarCambioEstadoHallazgo,
  intentarCambioOdontograma,
  obtenerOdontograma,
  type DatosCambioOdontograma,
  type TransaccionConecta,
} from '../src/index.js';
import {
  crearHallazgoDePrueba,
  crearPacienteDePrueba,
  crearProfesionalDePrueba,
  crearSedeDePrueba,
  crearTurnoDePrueba,
} from '../src/pruebas/index.js';
import { fallo, falloDe, sumarDias } from './agenda-ayudas.js';
import { enTransaccion, intentar, nuevoPool, urls, valor } from './ayudas.js';
import {
  caries,
  como,
  crearFichaDePrueba,
  nuevo,
  type FichaDePrueba,
} from './odontograma-ayudas.js';

const admin = nuevoPool(urls().urlAdmin);
const api = crearPool(urls().urlApi, { max: 4 });

let F: FichaDePrueba;
const odonto = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
  como(api, F.clinicaId, F.odontologo.usuarioId, fn);
const cambiar = (cambio: DatosCambioOdontograma, pacienteId = F.pacienteId) =>
  odonto((tx) => aplicarCambioOdontograma(tx, pacienteId, cambio));

/** Hoy en Asunción (AAAA-MM-DD), según la base. */
async function hoy(): Promise<string> {
  const { rows } = await admin.query<{ hoy: string }>(
    "select to_char((now() at time zone 'America/Asuncion')::date, 'YYYY-MM-DD') as hoy",
  );
  return rows[0]!.hoy;
}

/** Un paciente nuevo de la clínica de prueba (cada prueba con su boca limpia). */
async function otroPaciente(fechaNac: string | null = '1990-05-12'): Promise<string> {
  return (await crearPacienteDePrueba(admin, { clinicaId: F.clinicaId, fechaNac })).pacienteId;
}

beforeAll(async () => {
  F = await crearFichaDePrueba(admin);
});

describe('reglas fijas: catálogo y clase de Black iguales a @conecta/shared', () => {
  it('diente_catalogo tiene las 52 piezas FDI con dentición, tipo y anterior de shared', async () => {
    const filas = await enTransaccion(
      admin,
      {},
      async (c) =>
        (
          await c.query<{ fdi: number; denticion: string; tipo: string; anterior: boolean }>(
            'select fdi, denticion, tipo, anterior from app.diente_catalogo order by fdi',
          )
        ).rows,
    );
    const esperados = [...fdisDe('adulto'), ...fdisDe('temporal')].sort((a, b) => a - b);
    expect(filas).toHaveLength(52);
    expect(filas).toEqual(
      esperados.map((fdi) => ({
        fdi,
        denticion: denticionDe(fdi),
        tipo: tipoDiente(fdi),
        anterior: esAnterior(fdi),
      })),
    );
    // Los FDI que no existen no tienen tipo (ni en la base ni en shared).
    for (const fdi of [0, 9, 10, 19, 20, 49, 50, 56, 66, 86, 90, 99, -11]) {
      const { rows } = await admin.query<{ tipo: string | null }>(
        'select app.tipo_diente($1) as tipo',
        [fdi],
      );
      const tipo = rows[0]?.tipo;
      expect({ fdi, tipo, valido: esFdiValido(fdi) }).toEqual({ fdi, tipo: null, valido: false });
    }
  });

  it('app.motivo_clase_invalida coincide con motivoClaseInvalida en los 52 × 5 caras × 5 clases (mismo texto)', async () => {
    const { rows } = await admin.query<{
      fdi: number;
      cara: Cara;
      clase: ClaseBlack;
      motivo: string | null;
    }>(
      `select d.fdi, c.cara, k.clase, app.motivo_clase_invalida(d.fdi, c.cara, k.clase) as motivo
       from app.diente_catalogo d
       cross join unnest($1::text[]) as c(cara)
       cross join unnest($2::text[]) as k(clase)`,
      [CARAS, CLASES_BLACK],
    );
    expect(rows).toHaveLength(52 * 5 * 5);
    const distintos = rows.filter((f) => f.motivo !== motivoClaseInvalida(f.fdi, f.cara, f.clase));
    expect(distintos).toEqual([]);
    // Y hay de las dos: válidas e inválidas en cada dentición.
    expect(rows.filter((f) => f.motivo === null).length).toBeGreaterThan(100);
    expect(rows.filter((f) => f.motivo !== null).length).toBeGreaterThan(400);
  });

  it('la tabla rechaza una caries con clase inválida aunque se escriba directo (CHECK)', async () => {
    const r = await enTransaccion(admin, { clinica: F.clinicaId }, (c) =>
      intentar(
        c,
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, cara, clase_black, estado)
         values ($1, $2, 11, 'caries', 'M', 'II', 'por_realizar')`,
        [F.clinicaId, F.pacienteId],
      ),
    );
    expect(r).toMatchObject({
      ok: false,
      codigo: '23514',
      restriccion: 'hallazgo_dental_clase_valida',
    });
  });

  it('la tabla rechaza las combinaciones de campos que no van (CHECK por tipo)', async () => {
    const casos: [string, string][] = [
      ["'corona', 'O', null, null, 'por_realizar'", 'hallazgo_dental_caries_campos'],
      ["'caries', 'O', null, null, 'por_realizar'", 'hallazgo_dental_caries_campos'],
      ["'movilidad', null, null, null, 'por_realizar'", 'hallazgo_dental_movilidad_grado'],
      ["'corona', null, null, 2, 'por_realizar'", 'hallazgo_dental_movilidad_grado'],
      ["'movilidad', null, null, 4, 'por_realizar'", 'hallazgo_dental_grado_movilidad_check'],
      ["'ausente', null, null, null, 'realizado'", 'hallazgo_dental_estado_ausente'],
      ["'corona', null, null, null, null", 'hallazgo_dental_estado_ausente'],
    ];
    await enTransaccion(admin, { clinica: F.clinicaId }, async (c) => {
      for (const [valores, restriccion] of casos) {
        const r = await intentar(
          c,
          `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, cara, clase_black,
                                            grado_movilidad, estado)
           values ($1, $2, 36, ${valores})`,
          [F.clinicaId, F.pacienteId],
        );
        expect({ valores, r }).toMatchObject({
          valores,
          r: { ok: false, codigo: '23514', restriccion },
        });
      }
      const fdi = await intentar(
        c,
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, estado)
         values ($1, $2, 19, 'corona', 'por_realizar')`,
        [F.clinicaId, F.pacienteId],
      );
      expect(fdi).toMatchObject({
        ok: false,
        codigo: '23503',
        restriccion: 'hallazgo_dental_fdi_fkey',
      });
    });
  });
});

describe('cambio atómico por diente', () => {
  it('agrega una caries y devuelve los vigentes del diente con quién la detectó', async () => {
    const p = await otroPaciente();
    const diente = await cambiar(
      { fdi: 16, agregar: [caries('O', 'I', { nota: '  profunda  ' })] },
      p,
    );
    expect(diente.fdi).toBe(16);
    expect(diente.hallazgos).toHaveLength(1);
    expect(diente.abiertos).toEqual([diente.hallazgos[0]!.id]);
    const h = hallazgoSchema.parse(diente.hallazgos[0]);
    expect(h).toMatchObject({
      fdi: 16,
      tipo: 'caries',
      cara: 'O',
      claseBlack: 'I',
      gradoMovilidad: null,
      estado: 'por_realizar',
      nota: 'profunda',
      detectadoPor: 'Dra. Odontóloga de prueba',
      realizadoEn: null,
      realizadoPor: null,
    });
    // Nace realizado: guarda quién y cuándo.
    const r = await cambiar(
      { fdi: 14, agregar: [nuevo({ tipo: 'corona', estado: 'realizado' })] },
      p,
    );
    expect(r.hallazgos[0]).toMatchObject({ realizadoPor: 'Dra. Odontóloga de prueba' });
    expect(r.hallazgos[0]?.realizadoEn).toMatch(/Z$/);
    // `abiertos`, en el orden de `agregar` (los vigentes vienen ordenados por tipo).
    const varios = await cambiar(
      {
        fdi: 26,
        agregar: [nuevo({ tipo: 'sellante' }), caries('M', 'II'), nuevo({ tipo: 'corona' })],
      },
      p,
    );
    const idDe = (tipo: string) => varios.hallazgos.find((h) => h.tipo === tipo)!.id;
    expect(varios.abiertos).toEqual([idDe('sellante'), idDe('caries'), idDe('corona')]);
    expect((await cambiar({ fdi: 26, cerrar: [idDe('corona')] }, p)).abiertos).toEqual([]);
  });

  it('cada regla no cumplida es un 22023 con su nombre y el campo del pedido', async () => {
    const p = await otroPaciente();
    const larga = 'x'.repeat(501);
    const casos: [DatosCambioOdontograma, string, string][] = [
      [{ fdi: 19, agregar: [caries('O', 'I')] }, 'odontograma_fdi_invalido', 'fdi'],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'caries', claseBlack: 'I' })] },
        'hallazgo_cara',
        'agregar.0.cara',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'caries', cara: 'O' })] },
        'hallazgo_clase_black',
        'agregar.0.claseBlack',
      ],
      [{ fdi: 11, agregar: [caries('M', 'II')] }, 'hallazgo_clase_black', 'agregar.0.claseBlack'],
      [{ fdi: 16, agregar: [caries('O', 'III')] }, 'hallazgo_clase_black', 'agregar.0.claseBlack'],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', cara: 'O' })] },
        'hallazgo_cara',
        'agregar.0.cara',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', claseBlack: 'I' })] },
        'hallazgo_clase_black',
        'agregar.0.claseBlack',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'movilidad' })] },
        'hallazgo_grado_movilidad',
        'agregar.0.gradoMovilidad',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'movilidad', gradoMovilidad: 4 })] },
        'hallazgo_grado_movilidad',
        'agregar.0.gradoMovilidad',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', gradoMovilidad: 1 })] },
        'hallazgo_grado_movilidad',
        'agregar.0.gradoMovilidad',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'ausente', estado: 'realizado' })] },
        'hallazgo_estado',
        'agregar.0.estado',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', estado: null })] },
        'hallazgo_estado',
        'agregar.0.estado',
      ],
      [
        { fdi: 16, agregar: [{ ...nuevo({ tipo: 'corona' }), tipo: 'diente_roto' as 'corona' }] },
        'hallazgo_tipo',
        'agregar.0.tipo',
      ],
      [
        { fdi: 16, agregar: [{ ...nuevo({ tipo: 'corona' }), color: 'rojo' } as never] },
        'hallazgo_invalido',
        'agregar.0.color',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', nota: larga })] },
        'hallazgo_nota',
        'agregar.0.nota',
      ],
      [
        { fdi: 16, agregar: [caries('O', 'I'), caries('O', 'I')] },
        'hallazgo_repetido',
        'agregar.1.cara',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona' }), nuevo({ tipo: 'corona' })] },
        'hallazgo_repetido',
        'agregar.1.tipo',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'ausente' }), caries('O', 'I')] },
        'hallazgo_ausente_incompatible',
        'agregar.1.tipo',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'periodontal' }), nuevo({ tipo: 'ausente' })] },
        'hallazgo_ausente_incompatible',
        'agregar.1.tipo',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'extraccion_indicada' }), caries('O', 'I')] },
        'hallazgo_extraccion_incompatible',
        'agregar.1.tipo',
      ],
      [
        { fdi: 16, agregar: [caries('O', 'I'), nuevo({ tipo: 'extraccion_indicada' })] },
        'hallazgo_extraccion_incompatible',
        'agregar.1.tipo',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', reabre: 'no-es-un-id' })] },
        'hallazgo_reabre',
        'agregar.0.reabre',
      ],
      [
        { fdi: 16, agregar: [nuevo({ tipo: 'corona', reabre: randomUUID() })] },
        'hallazgo_reabre',
        'agregar.0.reabre',
      ],
      [{ fdi: 16 }, 'odontograma_cambio_vacio', 'agregar'],
      [
        { fdi: 16, agregar: Array.from({ length: 11 }, () => nuevo({ tipo: 'corona' })) },
        'odontograma_cambio_invalido',
        'agregar',
      ],
      [
        { fdi: 16, cerrar: Array.from({ length: 21 }, () => randomUUID()) },
        'odontograma_cambio_invalido',
        'cerrar',
      ],
    ];
    const id = randomUUID();
    casos.push([{ fdi: 16, cerrar: [id, id] }, 'odontograma_cambio_invalido', 'cerrar.1']);
    casos.push([
      { fdi: 16, agregar: [caries('O', 'I')], turnoId: randomUUID() },
      'odontograma_turno_invalido',
      'turnoId',
    ]);
    for (const [cambio, restriccion, campo] of casos) {
      const f = await fallo(cambiar(cambio, p));
      expect({
        restriccion,
        f: { codigo: f.codigo, restriccion: f.restriccion, campo: f.campo },
      }).toEqual({
        restriccion,
        f: { codigo: '22023', restriccion, campo },
      });
    }
    // El mensaje de la clase de Black es el de shared (dice qué hacer).
    const black = await fallo(cambiar({ fdi: 11, agregar: [caries('M', 'II')] }, p));
    expect(black.mensaje).toBe(motivoClaseInvalida(11, 'M', 'II'));
    // Nada quedó guardado.
    expect((await odonto((tx) => obtenerOdontograma(tx, p))).hallazgos).toEqual([]);
  });

  it('paciente: de otra clínica o inexistente (P0002), dado de baja (22023); turno: de ese paciente', async () => {
    const f = await fallo(cambiar({ fdi: 16, agregar: [caries('O', 'I')] }, randomUUID()));
    expect(f).toMatchObject({
      codigo: 'P0002',
      restriccion: 'paciente_no_encontrado',
      campo: 'pacienteId',
    });
    const { pacienteId: inactivo } = await crearPacienteDePrueba(admin, {
      clinicaId: F.clinicaId,
      activo: false,
    });
    expect(await fallo(cambiar({ fdi: 16, agregar: [caries('O', 'I')] }, inactivo))).toMatchObject({
      codigo: '22023',
      restriccion: 'odontograma_paciente_inactivo',
      campo: 'pacienteId',
    });
    // Un turno del paciente sirve; uno de otro paciente, no.
    const p = await otroPaciente();
    const q = await otroPaciente();
    const { sedeId } = await crearSedeDePrueba(admin, F.clinicaId);
    const inicio = new Date(Math.ceil(Date.now() / 900_000) * 900_000 - 86_400_000 * 3);
    const { turnoId } = await crearTurnoDePrueba(admin, {
      clinicaId: F.clinicaId,
      sedeId,
      pacienteId: p,
      profesionalId: F.profesionalId,
      inicio,
      estado: 'atendida',
    });
    expect(
      await fallo(cambiar({ fdi: 16, agregar: [caries('O', 'I')], turnoId }, q)),
    ).toMatchObject({
      restriccion: 'odontograma_turno_invalido',
      campo: 'turnoId',
    });
    await cambiar({ fdi: 16, agregar: [caries('O', 'I')], turnoId }, p);
    const turnoGuardado = await enTransaccion(admin, { clinica: F.clinicaId }, (c) =>
      valor(c, 'select turno_id from app.hallazgo_dental where paciente_id = $1', [p]),
    );
    expect(turnoGuardado).toBe(turnoId);
  });

  it('«ausente» limpia caries, extracción y periodontal en un solo cambio (todo o nada)', async () => {
    const p = await otroPaciente();
    const d1 = await cambiar(
      {
        fdi: 36,
        agregar: [
          caries('O', 'I'),
          caries('V', 'V'),
          nuevo({ tipo: 'periodontal' }),
          nuevo({ tipo: 'endodoncia' }),
        ],
      },
      p,
    );
    expect(d1.hallazgos).toHaveLength(4);
    const limpiar = d1.hallazgos.filter((h) => h.tipo !== 'endodoncia').map((h) => h.id);
    // Sin cerrar una caries: choca (409) y no se cierra nada.
    const parcial = await fallo(
      cambiar({ fdi: 36, cerrar: limpiar.slice(1), agregar: [nuevo({ tipo: 'ausente' })] }, p),
    );
    expect(parcial).toMatchObject({
      codigo: '40001',
      restriccion: 'odontograma_conflicto',
      campo: 'agregar.0.tipo',
    });
    expect((await odonto((tx) => obtenerOdontograma(tx, p))).hallazgos).toHaveLength(4);
    // Cerrando las tres: queda la endodoncia y el ausente.
    const d2 = await cambiar(
      { fdi: 36, cerrar: limpiar, agregar: [nuevo({ tipo: 'ausente' })] },
      p,
    );
    expect(d2.hallazgos.map((h) => h.tipo).sort()).toEqual(['ausente', 'endodoncia']);
    // Con el diente ausente, una caries choca.
    expect(await fallo(cambiar({ fdi: 36, agregar: [caries('O', 'I')] }, p))).toMatchObject({
      codigo: '40001',
      restriccion: 'odontograma_conflicto',
      campo: 'agregar.0.tipo',
    });
  });

  it('movilidad sube de grado cerrando el anterior; otra clase en la misma cara reemplaza la caries', async () => {
    const p = await otroPaciente();
    let d = await cambiar(
      { fdi: 31, agregar: [nuevo({ tipo: 'movilidad', gradoMovilidad: 1 })] },
      p,
    );
    for (const grado of [2, 3]) {
      d = await cambiar(
        {
          fdi: 31,
          cerrar: [d.hallazgos[0]!.id],
          agregar: [nuevo({ tipo: 'movilidad', gradoMovilidad: grado })],
        },
        p,
      );
      expect(d.hallazgos.map((h) => h.gradoMovilidad)).toEqual([grado]);
    }
    d = await cambiar({ fdi: 31, cerrar: [d.hallazgos[0]!.id] }, p);
    expect(d.hallazgos).toEqual([]);
    // Molar, cara vestibular: clase I (fosa) -> clase V.
    const i = await cambiar({ fdi: 36, agregar: [caries('V', 'I')] }, p);
    const v = await cambiar(
      { fdi: 36, cerrar: [i.hallazgos[0]!.id], agregar: [caries('V', 'V')] },
      p,
    );
    expect(v.hallazgos.map((h) => [h.cara, h.claseBlack])).toEqual([['V', 'V']]);
    const filas = await enTransaccion(admin, { clinica: F.clinicaId }, (c) =>
      valor<number>(c, 'select count(*)::int from app.hallazgo_dental where paciente_id = $1', [p]),
    );
    expect(filas).toBe(5);
  });

  it('chocar con lo guardado es 409 (40001 odontograma_conflicto) con el campo, y intentarCambioOdontograma trae `actual`', async () => {
    const p = await otroPaciente();
    const d = await cambiar({ fdi: 26, agregar: [caries('O', 'I'), nuevo({ tipo: 'corona' })] }, p);
    const [cariesId, coronaId] = [
      d.hallazgos.find((h) => h.tipo === 'caries')!.id,
      d.hallazgos.find((h) => h.tipo === 'corona')!.id,
    ];
    const casos: [DatosCambioOdontograma, string][] = [
      [{ fdi: 26, agregar: [caries('O', 'I')] }, 'agregar.0.cara'],
      [
        { fdi: 26, agregar: [nuevo({ tipo: 'sellante' }), nuevo({ tipo: 'corona' })] },
        'agregar.1.tipo',
      ],
      // Un id de otro diente, o que no existe, tampoco está vigente en ESTE diente.
      [{ fdi: 27, cerrar: [cariesId] }, 'cerrar.0'],
      [{ fdi: 26, cerrar: [coronaId, randomUUID()] }, 'cerrar.1'],
    ];
    for (const [cambio, campo] of casos) {
      const error = await cambiar(cambio, p).then(
        () => null,
        (e: unknown) => e,
      );
      const f = falloDe(error);
      expect({ campo, f: [f.codigo, f.restriccion, f.campo] }).toEqual({
        campo,
        f: ['40001', 'odontograma_conflicto', campo],
      });
      expect(conflictoOdontograma(error)).toMatchObject({ campo, pacienteId: p, fdi: cambio.fdi });
    }
    // Ya cerrado: el segundo cierre choca, y la transacción sigue usable para leer `actual`.
    await cambiar({ fdi: 26, cerrar: [cariesId] }, p);
    const r = await odonto((tx) =>
      intentarCambioOdontograma(tx, p, { fdi: 26, cerrar: [cariesId] }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.conflicto.campo).toBe('cerrar.0');
      expect(r.conflicto.mensaje).toMatch(/Otra persona ya quitó esa marca del diente 26/);
      expect(r.actual).toEqual({ fdi: 26, hallazgos: [expect.objectContaining({ id: coronaId })] });
    }
    const ok = await odonto((tx) =>
      intentarCambioOdontograma(tx, p, { fdi: 26, agregar: [caries('M', 'II')] }),
    );
    expect(ok.ok && ok.resultado.hallazgos.length).toBe(2);
  });
});

describe('extracción indicada y deshacer con reabre', () => {
  it('extracción indicada no convive con caries vigentes (409 en los dos sentidos); cerrándolas, sí', async () => {
    const p = await otroPaciente();
    const c = await cambiar(
      { fdi: 38, agregar: [caries('O', 'I'), nuevo({ tipo: 'periodontal' })] },
      p,
    );
    expect(
      await fallo(cambiar({ fdi: 38, agregar: [nuevo({ tipo: 'extraccion_indicada' })] }, p)),
    ).toMatchObject({
      codigo: '40001',
      restriccion: 'odontograma_conflicto',
      campo: 'agregar.0.tipo',
    });
    const cariesId = c.hallazgos.find((h) => h.tipo === 'caries')!.id;
    const e = await cambiar(
      { fdi: 38, cerrar: [cariesId], agregar: [nuevo({ tipo: 'extraccion_indicada' })] },
      p,
    );
    // Extracción y periodontal sí conviven.
    expect(e.hallazgos.map((h) => h.tipo).sort()).toEqual(['extraccion_indicada', 'periodontal']);
    expect(await fallo(cambiar({ fdi: 38, agregar: [caries('M', 'II')] }, p))).toMatchObject({
      codigo: '40001',
      restriccion: 'odontograma_conflicto',
      campo: 'agregar.0.tipo',
    });
    // Escribiendo directo, la exclusión de la tabla.
    const directa = await enTransaccion(admin, { clinica: F.clinicaId }, (cl) =>
      intentar(
        cl,
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, cara, clase_black, estado)
         values ($1, $2, 38, 'caries', 'D', 'II', 'por_realizar')`,
        [F.clinicaId, p],
      ),
    );
    expect(directa).toMatchObject({
      ok: false,
      codigo: '23P01',
      restriccion: 'hallazgo_dental_extraccion_excluye',
    });
  });

  it('reabre: una fila nueva que copia quién y cuándo lo detectó y lo realizó, auditada como restauración', async () => {
    const p = await otroPaciente();
    const original = (
      await cambiar({ fdi: 21, agregar: [nuevo({ tipo: 'implante', estado: 'realizado' })] }, p)
    ).hallazgos[0]!;
    // Lo quita y lo vuelve a poner otra persona (el dueño): conserva el autor original.
    const comoDueno = <T>(fn: (tx: TransaccionConecta) => Promise<T>) =>
      como(api, F.clinicaId, F.clinica.duenoId, fn);
    await comoDueno((tx) => aplicarCambioOdontograma(tx, p, { fdi: 21, cerrar: [original.id] }));
    const r = await comoDueno((tx) =>
      aplicarCambioOdontograma(tx, p, {
        fdi: 21,
        agregar: [nuevo({ tipo: 'implante', estado: 'realizado', reabre: original.id })],
      }),
    );
    const reabierto = r.hallazgos[0]!;
    expect(r.abiertos).toEqual([reabierto.id]);
    expect(reabierto.id).not.toBe(original.id);
    expect(reabierto).toMatchObject({
      detectadoEn: original.detectadoEn,
      detectadoPor: 'Dra. Odontóloga de prueba',
      realizadoEn: original.realizadoEn,
      realizadoPor: 'Dra. Odontóloga de prueba',
    });
    const auditoria = await enTransaccion(admin, { clinica: F.clinicaId }, (cl) =>
      valor<{ accion: string; reabre: string }>(
        cl,
        `select jsonb_build_object('accion', accion, 'reabre', despues ->> 'reabre_id')
         from app.audit_log where entidad = 'hallazgo_dental' and entidad_id = $1`,
        [reabierto.id],
      ),
    );
    expect(auditoria).toEqual({ accion: 'crear', reabre: original.id });
    // Reabrir con «por realizar»: no copia la realización.
    await cambiar({ fdi: 21, cerrar: [reabierto.id] }, p);
    const pendiente = await cambiar(
      { fdi: 21, agregar: [nuevo({ tipo: 'implante', reabre: reabierto.id })] },
      p,
    );
    expect(pendiente.hallazgos[0]).toMatchObject({
      estado: 'por_realizar',
      realizadoEn: null,
      realizadoPor: null,
      detectadoEn: original.detectadoEn,
    });
    // Tiene que ser un cerrado de este diente, igual al que se agrega.
    const vigente = pendiente.hallazgos[0]!.id;
    const casos: DatosCambioOdontograma[] = [
      { fdi: 21, cerrar: [vigente], agregar: [nuevo({ tipo: 'corona', reabre: original.id })] },
      { fdi: 22, agregar: [nuevo({ tipo: 'implante', reabre: original.id })] },
      { fdi: 21, cerrar: [vigente], agregar: [nuevo({ tipo: 'implante', reabre: vigente })] },
    ];
    for (const cambio of casos) {
      expect(await fallo(cambiar(cambio, p))).toMatchObject({
        codigo: '22023',
        restriccion: 'hallazgo_reabre',
        campo: 'agregar.0.reabre',
      });
    }
    // Uno de otro paciente tampoco.
    const q = await otroPaciente();
    expect(
      await fallo(
        cambiar({ fdi: 21, agregar: [nuevo({ tipo: 'implante', reabre: original.id })] }, q),
      ),
    ).toMatchObject({ restriccion: 'hallazgo_reabre' });
    // Escribiendo directo, el trigger también lo exige.
    const directa = await enTransaccion(admin, { clinica: F.clinicaId }, (cl) =>
      intentar(
        cl,
        `insert into app.hallazgo_dental (clinica_id, paciente_id, fdi, tipo, estado, reabre_id)
         values ($1, $2, 22, 'implante', 'realizado', $3)`,
        [F.clinicaId, p, original.id],
      ),
    );
    expect(directa).toMatchObject({ ok: false, codigo: '22023', restriccion: 'hallazgo_reabre' });
  });
});

describe('vigencias: nada se borra, una fila cerrada no cambia', () => {
  it('quitar cierra (quién y cuándo); deshacer es cerrar y abrir otra igual', async () => {
    const p = await otroPaciente();
    const a = await cambiar(
      { fdi: 21, agregar: [nuevo({ tipo: 'implante', estado: 'realizado' })] },
      p,
    );
    const original = a.hallazgos[0]!;
    await cambiar({ fdi: 21, cerrar: [original.id] }, p);
    // Deshacer el «quitar»: otra fila igual.
    const deshecho = await cambiar(
      { fdi: 21, agregar: [nuevo({ tipo: 'implante', estado: 'realizado' })] },
      p,
    );
    expect(deshecho.hallazgos).toHaveLength(1);
    expect(deshecho.hallazgos[0]!.id).not.toBe(original.id);
    const filas = await enTransaccion(
      admin,
      { clinica: F.clinicaId },
      async (c) =>
        (
          await c.query<{
            id: string;
            cerrado: boolean;
            cerrado_por: string | null;
            orden: boolean;
          }>(
            `select id, vigente_hasta is not null as cerrado, cerrado_por,
                  vigente_hasta is null or vigente_hasta >= vigente_desde as orden
           from app.hallazgo_dental where paciente_id = $1 order by created_at, id`,
            [p],
          )
        ).rows,
    );
    expect(filas).toEqual([
      { id: original.id, cerrado: true, cerrado_por: F.odontologo.usuarioId, orden: true },
      { id: deshecho.hallazgos[0]!.id, cerrado: false, cerrado_por: null, orden: true },
    ]);
  });

  it('una fila cerrada no se reabre ni se edita, de una vigente solo cambia el estado; nada se borra (ni el dueño)', async () => {
    const p = await otroPaciente();
    const { hallazgoId: cerrado } = await crearHallazgoDePrueba(admin, {
      clinicaId: F.clinicaId,
      pacienteId: p,
      fdi: 17,
      tipo: 'sellante',
      vigenteDesde: '2020-01-01T00:00:00Z',
      vigenteHasta: '2021-01-01T00:00:00Z',
    });
    const { hallazgoId: vigente } = await crearHallazgoDePrueba(admin, {
      clinicaId: F.clinicaId,
      pacienteId: p,
      fdi: 17,
      tipo: 'corona',
    });
    await enTransaccion(admin, { clinica: F.clinicaId }, async (c) => {
      for (const sentencia of [
        'update app.hallazgo_dental set vigente_hasta = null where id = $1',
        "update app.hallazgo_dental set nota = 'otra' where id = $1",
        "update app.hallazgo_dental set estado = 'realizado' where id = $1",
      ]) {
        expect(await intentar(c, sentencia, [cerrado])).toMatchObject({
          ok: false,
          codigo: '55000',
          restriccion: 'hallazgo_cerrado',
        });
      }
      for (const sentencia of [
        "update app.hallazgo_dental set tipo = 'implante' where id = $1",
        "update app.hallazgo_dental set nota = 'otra' where id = $1",
        'update app.hallazgo_dental set fdi = 16 where id = $1',
        "update app.hallazgo_dental set detectado_en = '2000-01-01' where id = $1",
      ]) {
        expect(await intentar(c, sentencia, [vigente])).toMatchObject({
          ok: false,
          codigo: '55000',
          restriccion: 'hallazgo_inmutable',
        });
      }
      expect(
        await intentar(c, 'delete from app.hallazgo_dental where id = $1', [vigente]),
      ).toMatchObject({
        ok: false,
        codigo: '42501',
      });
      expect(await intentar(c, 'truncate app.hallazgo_dental')).toMatchObject({
        ok: false,
        codigo: '42501',
      });
    });
  });
});

describe('estado de tratamiento', () => {
  it('realizado guarda quién y cuándo; por realizar los limpia; el mismo estado no cambia nada', async () => {
    const p = await otroPaciente();
    const d = await cambiar({ fdi: 46, agregar: [nuevo({ tipo: 'endodoncia' })] }, p);
    const id = d.hallazgos[0]!.id;
    const realizado = await odonto((tx) => cambiarEstadoHallazgo(tx, id, 'realizado'));
    expect(hallazgoSchema.parse(realizado)).toMatchObject({
      id,
      estado: 'realizado',
      realizadoPor: 'Dra. Odontóloga de prueba',
    });
    expect(realizado.realizadoEn).not.toBeNull();
    const igual = await odonto((tx) => cambiarEstadoHallazgo(tx, id, 'realizado'));
    expect(igual).toEqual(realizado);
    const vuelta = await odonto((tx) => cambiarEstadoHallazgo(tx, id, 'por_realizar'));
    expect(vuelta).toMatchObject({ estado: 'por_realizar', realizadoEn: null, realizadoPor: null });
  });

  it('ausente no tiene estado; uno cerrado no cambia; estado inválido; hallazgo inexistente', async () => {
    const p = await otroPaciente();
    const a = await cambiar({ fdi: 47, agregar: [nuevo({ tipo: 'ausente' })] }, p);
    expect(
      await fallo(odonto((tx) => cambiarEstadoHallazgo(tx, a.hallazgos[0]!.id, 'realizado'))),
    ).toMatchObject({
      codigo: '22023',
      restriccion: 'hallazgo_sin_estado',
      campo: 'estado',
    });
    const c = await cambiar({ fdi: 45, agregar: [nuevo({ tipo: 'corona' })] }, p);
    await cambiar({ fdi: 45, cerrar: [c.hallazgos[0]!.id] }, p);
    expect(
      await fallo(odonto((tx) => cambiarEstadoHallazgo(tx, c.hallazgos[0]!.id, 'realizado'))),
    ).toMatchObject({
      codigo: '40001',
      restriccion: 'odontograma_conflicto',
      campo: 'estado',
    });
    // La API arma el 409 con los vigentes del diente sin leer el mensaje.
    await cambiar({ fdi: 45, agregar: [nuevo({ tipo: 'implante' })] }, p);
    const intento = await odonto((tx) =>
      intentarCambioEstadoHallazgo(tx, c.hallazgos[0]!.id, 'realizado'),
    );
    expect(intento).toMatchObject({
      ok: false,
      conflicto: { campo: 'estado', pacienteId: p, fdi: 45 },
      actual: { fdi: 45, hallazgos: [{ tipo: 'implante' }] },
    });
    expect(
      await fallo(
        odonto((tx) => cambiarEstadoHallazgo(tx, c.hallazgos[0]!.id, 'terminado' as never)),
      ),
    ).toMatchObject({
      codigo: '22023',
      restriccion: 'hallazgo_estado',
      campo: 'estado',
    });
    expect(
      await fallo(odonto((tx) => cambiarEstadoHallazgo(tx, randomUUID(), 'realizado'))),
    ).toMatchObject({
      codigo: 'P0002',
      restriccion: 'hallazgo_no_encontrado',
    });
  });
});

describe('historial del diente', () => {
  it('agrega con el profesional del usuario por defecto, fecha de hoy y quién la registró; lista de la más nueva a la más vieja', async () => {
    const p = await otroPaciente();
    const hoyClinica = await hoy();
    const e1 = await odonto((tx) =>
      agregarEntradaHistorial(tx, p, 46, {
        fecha: sumarDias(hoyClinica, -30),
        diagnostico: ' Pulpitis irreversible ',
        tratamiento: 'Endodoncia',
        nota: '   ',
      }),
    );
    expect(e1).toMatchObject({
      fdi: 46,
      fecha: sumarDias(hoyClinica, -30),
      diagnostico: 'Pulpitis irreversible',
      tratamiento: 'Endodoncia',
      nota: null,
      profesional: { id: F.profesionalId, nombre: 'Dra. Profesional de prueba' },
      turnoId: null,
      registradaPor: 'Dra. Odontóloga de prueba',
      anulacion: null,
    });
    const e2 = await odonto((tx) => agregarEntradaHistorial(tx, p, 46, { nota: 'Control' }));
    expect(e2.fecha).toBe(hoyClinica);
    // El dueño no tiene profesional: sin profesional. Uno elegido a mano, ese.
    const delDueno = await como(api, F.clinicaId, F.clinica.duenoId, (tx) =>
      agregarEntradaHistorial(tx, p, 46, { tratamiento: 'Corona' }),
    );
    expect(delDueno.profesional).toBeNull();
    const { profesionalId: otro } = await crearProfesionalDePrueba(admin, {
      clinicaId: F.clinicaId,
      nombre: 'Dr. Elegido',
    });
    const elegido = await odonto((tx) =>
      agregarEntradaHistorial(tx, p, 46, {
        diagnostico: 'Caries',
        profesionalId: otro,
        fecha: sumarDias(hoyClinica, -60),
      }),
    );
    expect(elegido.profesional).toEqual({ id: otro, nombre: 'Dr. Elegido' });
    const h = historialDienteSchema.parse(await odonto((tx) => historialDiente(tx, p, 46)));
    expect(h.entradas.map((e) => e.id)).toEqual([delDueno.id, e2.id, e1.id, elegido.id]);
    expect((await odonto((tx) => historialDiente(tx, p, 11))).entradas).toEqual([]);
  });

  it('reglas: al menos uno de los tres, largos, fecha no futura, profesional y turno válidos', async () => {
    const p = await otroPaciente();
    const manana = sumarDias(await hoy(), 1);
    const { profesionalId: inactivo } = await crearProfesionalDePrueba(admin, {
      clinicaId: F.clinicaId,
    });
    await enTransaccion(
      admin,
      { clinica: F.clinicaId },
      (c) => c.query('update app.profesional set activo = false where id = $1', [inactivo]),
      { confirmar: true },
    );
    const casos: [Parameters<typeof agregarEntradaHistorial>[3], string, string][] = [
      [{ diagnostico: '  ', tratamiento: '', nota: null }, 'historial_vacio', 'diagnostico'],
      [{ diagnostico: 'x'.repeat(201) }, 'historial_diagnostico', 'diagnostico'],
      [{ tratamiento: 'x'.repeat(201) }, 'historial_tratamiento', 'tratamiento'],
      [{ nota: 'x'.repeat(1001) }, 'historial_nota', 'nota'],
      [{ nota: 'Mañana', fecha: manana }, 'historial_fecha_futura', 'fecha'],
      [{ nota: 'Vieja', fecha: '1899-12-31' }, 'historial_fecha_invalida', 'fecha'],
      [
        { nota: 'Otro', profesionalId: inactivo },
        'historial_profesional_invalido',
        'profesionalId',
      ],
      [
        { nota: 'Otro', profesionalId: randomUUID() },
        'historial_profesional_invalido',
        'profesionalId',
      ],
      [{ nota: 'Turno', turnoId: randomUUID() }, 'historial_turno_invalido', 'turnoId'],
    ];
    for (const [entrada, restriccion, campo] of casos) {
      const f = await fallo(odonto((tx) => agregarEntradaHistorial(tx, p, 16, entrada)));
      expect({ restriccion, f: [f.codigo, f.restriccion, f.campo] }).toEqual({
        restriccion,
        f: ['22023', restriccion, campo],
      });
    }
    expect(
      await fallo(odonto((tx) => agregarEntradaHistorial(tx, p, 59, { nota: 'x' }))),
    ).toMatchObject({
      restriccion: 'odontograma_fdi_invalido',
      campo: 'fdi',
    });
    // La fecha futura la rechaza también la tabla (escritura directa del dueño).
    const directa = await enTransaccion(admin, { clinica: F.clinicaId }, (c) =>
      intentar(
        c,
        `insert into app.historial_diente (clinica_id, paciente_id, fdi, fecha, nota)
         values ($1, $2, 16, $3, 'x')`,
        [F.clinicaId, p, manana],
      ),
    );
    expect(directa).toMatchObject({
      ok: false,
      codigo: '22023',
      restriccion: 'historial_fecha_futura',
    });
  });

  it('inmutable: se anula una sola vez, con motivo; no se edita ni se borra (ni el dueño)', async () => {
    const p = await otroPaciente();
    const e = await odonto((tx) =>
      agregarEntradaHistorial(tx, p, 21, { diagnostico: 'Fractura coronaria' }),
    );
    expect(await fallo(odonto((tx) => anularEntradaHistorial(tx, e.id, ' x ')))).toMatchObject({
      codigo: '22023',
      restriccion: 'historial_motivo',
      campo: 'motivo',
    });
    const anulada = await odonto((tx) =>
      anularEntradaHistorial(tx, e.id, '  Era de otro diente  '),
    );
    expect(anulada.anulacion).toMatchObject({
      motivo: 'Era de otro diente',
      por: 'Dra. Odontóloga de prueba',
    });
    expect(anulada.anulacion?.en).toMatch(/Z$/);
    expect(await fallo(odonto((tx) => anularEntradaHistorial(tx, e.id, 'Otra vez')))).toMatchObject(
      {
        codigo: '55000',
        restriccion: 'historial_ya_anulado',
      },
    );
    expect(
      await fallo(odonto((tx) => anularEntradaHistorial(tx, randomUUID(), 'No existe'))),
    ).toMatchObject({
      codigo: 'P0002',
      restriccion: 'historial_no_encontrado',
    });
    // La anulada sigue en el historial, marcada.
    const h = await odonto((tx) => historialDiente(tx, p, 21));
    expect(h.entradas).toEqual([anulada]);
    const viva = await odonto((tx) => agregarEntradaHistorial(tx, p, 21, { nota: 'Control' }));
    await enTransaccion(admin, { clinica: F.clinicaId }, async (c) => {
      expect(
        await intentar(c, "update app.historial_diente set nota = 'cambiada' where id = $1", [
          viva.id,
        ]),
      ).toMatchObject({
        ok: false,
        codigo: '55000',
        restriccion: 'historial_inmutable',
      });
      expect(
        await intentar(
          c,
          "update app.historial_diente set motivo_anulacion = 'otro' where id = $1",
          [e.id],
        ),
      ).toMatchObject({
        ok: false,
        codigo: '55000',
        restriccion: 'historial_ya_anulado',
      });
      expect(
        await intentar(c, 'delete from app.historial_diente where id = $1', [viva.id]),
      ).toMatchObject({
        ok: false,
        codigo: '42501',
      });
    });
  });
});

describe('lectura: odontograma, dentición y diagnósticos', () => {
  it('edad y dentición sugerida según clinica.edad_pediatrica; mixta por edad o por hallazgos en las dos', async () => {
    const ahora = new Date('2026-12-03T15:00:00Z');
    const leer = async (fechaNac: string | null) => {
      const p = await otroPaciente(fechaNac);
      const o = odontogramaSchema.parse(await odonto((tx) => obtenerOdontograma(tx, p, { ahora })));
      return { p, edad: o.edad, ...o.denticion };
    };
    expect(await leer('1990-05-12')).toMatchObject({ edad: 36, sugerida: 'adulto', mixta: false });
    expect(await leer('2022-01-10')).toMatchObject({ edad: 4, sugerida: 'temporal', mixta: false });
    expect(await leer('2020-12-03')).toMatchObject({ edad: 6, sugerida: 'temporal', mixta: true });
    expect(await leer('2014-12-04')).toMatchObject({ edad: 11, sugerida: 'temporal', mixta: true });
    expect(await leer('2014-12-03')).toMatchObject({ edad: 12, sugerida: 'adulto', mixta: false });
    const sinFecha = await leer(null);
    expect(sinFecha).toMatchObject({ edad: null, sugerida: 'adulto', mixta: false });
    // Un adulto con un temporal retenido: hallazgos vigentes en las dos denticiones.
    await cambiar(
      { fdi: 53, agregar: [nuevo({ tipo: 'movilidad', gradoMovilidad: 1 })] },
      sinFecha.p,
    );
    await cambiar({ fdi: 13, agregar: [nuevo({ tipo: 'fractura' })] }, sinFecha.p);
    const o = await odonto((tx) => obtenerOdontograma(tx, sinFecha.p, { ahora }));
    expect(o.denticion).toEqual({ sugerida: 'adulto', mixta: true });
    expect(o.hallazgos.map((h) => h.fdi)).toEqual([13, 53]);
    // La edad pediátrica es de la clínica.
    await enTransaccion(
      admin,
      { clinica: F.clinicaId },
      (c) => c.query('update app.clinica set edad_pediatrica = 10 where id = $1', [F.clinicaId]),
      { confirmar: true },
    );
    try {
      expect(await leer('2014-12-04')).toMatchObject({
        edad: 11,
        sugerida: 'adulto',
        mixta: false,
      });
      expect(await leer('2017-01-01')).toMatchObject({
        edad: 9,
        sugerida: 'temporal',
        mixta: true,
      });
    } finally {
      await enTransaccion(
        admin,
        { clinica: F.clinicaId },
        (c) => c.query('update app.clinica set edad_pediatrica = 12 where id = $1', [F.clinicaId]),
        { confirmar: true },
      );
    }
  });

  it('los vigentes, en orden por diente, tipo y cara; los cerrados no aparecen', async () => {
    const p = await otroPaciente();
    await cambiar({ fdi: 36, agregar: [caries('V', 'V'), caries('O', 'I'), caries('M', 'II')] }, p);
    const c = await cambiar({ fdi: 11, agregar: [nuevo({ tipo: 'fractura' })] }, p);
    await cambiar({ fdi: 11, cerrar: [c.hallazgos[0]!.id], agregar: [caries('M', 'III')] }, p);
    const o = await odonto((tx) => obtenerOdontograma(tx, p));
    expect(o.hallazgos.map((h) => `${h.fdi}${h.tipo}${h.cara ?? ''}`)).toEqual([
      '11cariesM',
      '36cariesO',
      '36cariesM',
      '36cariesV',
    ]);
    expect(o.pacienteId).toBe(p);
  });

  it('diagnósticos: los 12 de la maqueta, en orden, sembrados en alta_clinica', async () => {
    expect(await odonto((tx) => diagnosticos(tx))).toEqual({
      diagnosticos: [
        'Caries',
        'Caries oclusal (clase I)',
        'Caries proximal (clase II)',
        'Pulpitis reversible',
        'Pulpitis irreversible',
        'Necrosis pulpar',
        'Gingivitis',
        'Periodontitis',
        'Fractura coronaria',
        'Movilidad',
        'Ausencia',
        'Sano / control',
      ],
    });
  });
});

describe('auditoría', () => {
  it('altas, cierres, cambios de estado y anulaciones quedan en audit_log (ficha_clinica, con el autor)', async () => {
    const p = await otroPaciente();
    const d = await cambiar({ fdi: 15, agregar: [caries('D', 'II')] }, p);
    const id = d.hallazgos[0]!.id;
    await odonto((tx) => cambiarEstadoHallazgo(tx, id, 'realizado'));
    await cambiar({ fdi: 15, cerrar: [id] }, p);
    const e = await odonto((tx) => agregarEntradaHistorial(tx, p, 15, { diagnostico: 'Caries' }));
    await odonto((tx) => anularEntradaHistorial(tx, e.id, 'Cargada por error'));
    const eventos = await enTransaccion(
      admin,
      { clinica: F.clinicaId },
      async (c) =>
        (
          await c.query<{
            entidad: string;
            accion: string;
            modulo: string;
            usuario_id: string;
            cambio: string | null;
          }>(
            `select entidad, accion, modulo, usuario_id,
                  case when entidad = 'hallazgo_dental' and accion = 'editar'
                       then case when despues ->> 'vigente_hasta' is not null then 'cierre' else despues ->> 'estado' end
                  end as cambio
           from app.audit_log where entidad_id in ($1, $2) order by fecha, id`,
            [id, e.id],
          )
        ).rows,
    );
    const autor = F.odontologo.usuarioId;
    expect(eventos).toEqual([
      {
        entidad: 'hallazgo_dental',
        accion: 'crear',
        modulo: 'ficha_clinica',
        usuario_id: autor,
        cambio: null,
      },
      {
        entidad: 'hallazgo_dental',
        accion: 'editar',
        modulo: 'ficha_clinica',
        usuario_id: autor,
        cambio: 'realizado',
      },
      {
        entidad: 'hallazgo_dental',
        accion: 'editar',
        modulo: 'ficha_clinica',
        usuario_id: autor,
        cambio: 'cierre',
      },
      {
        entidad: 'historial_diente',
        accion: 'crear',
        modulo: 'ficha_clinica',
        usuario_id: autor,
        cambio: null,
      },
      {
        entidad: 'historial_diente',
        accion: 'anular',
        modulo: 'ficha_clinica',
        usuario_id: autor,
        cambio: null,
      },
    ]);
  });
});
