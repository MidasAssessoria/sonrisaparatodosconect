import { CODIGOS_ERROR, type CodigoError } from '@conecta/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  cariesDe,
  crearFetchFalso,
  entradaHistorialDe,
  IDS,
  IDS_PACIENTES,
  odontogramaDe,
  personaDe,
  resumenDe,
  sedeDe,
  sesionDe,
} from '../test/fabricas.js';
import { crearClienteConsultas } from '../App.js';
import { baseApi, crearClienteApi, reintentarDesde } from './cliente.js';
import {
  ErrorCiDuplicada,
  ErrorConecta,
  ErrorConflictoOdontograma,
  esReintentable,
  mensajeDeError,
  reaccionPorCodigo,
  TEXTO_DEMASIADOS_PEDIDOS,
  TEXTO_SIN_ACCESO,
} from './errores.js';

function cliente(
  fetchImpl: typeof fetch,
  extra: { clinica?: string | null; token?: string | null } = {},
) {
  const alError = vi.fn();
  const api = crearClienteApi({
    fetch: fetchImpl,
    obtenerToken: () => Promise.resolve(extra.token === undefined ? 'tok' : extra.token),
    obtenerClinicaId: () => (extra.clinica === undefined ? IDS.clinicaA : extra.clinica),
    alError,
  });
  return { api, alError };
}

describe('cliente de API', () => {
  it('manda Authorization y X-Clinica-Id, y valida la respuesta', async () => {
    const f = crearFetchFalso({ 'GET /sesion': { cuerpo: sesionDe() } });
    const { api } = cliente(f.fetch);
    const s = await api.sesion.obtener();
    expect(s.clinica.id).toBe(IDS.clinicaA);
    const p = f.pedidos[0];
    expect(p?.url.pathname).toBe('/api/v1/sesion');
    expect(p?.cabeceras.get('authorization')).toBe('Bearer tok');
    expect(p?.cabeceras.get('x-clinica-id')).toBe(IDS.clinicaA);
  });

  it('omite las cabeceras cuando no hay token ni clínica', async () => {
    const f = crearFetchFalso({ 'GET /sesion': { cuerpo: sesionDe() } });
    const { api } = cliente(f.fetch, { token: null, clinica: null });
    await api.sesion.obtener();
    expect(f.pedidos[0]?.cabeceras.has('authorization')).toBe(false);
    expect(f.pedidos[0]?.cabeceras.has('x-clinica-id')).toBe(false);
  });

  it('permite pedir la sesión con una clínica explícita o sin cabecera', async () => {
    const f = crearFetchFalso({ 'GET /sesion': { cuerpo: sesionDe() } });
    const { api } = cliente(f.fetch);
    await api.sesion.obtener(IDS.clinicaB);
    await api.sesion.obtener(null);
    expect(f.pedidos[0]?.cabeceras.get('x-clinica-id')).toBe(IDS.clinicaB);
    expect(f.pedidos[1]?.cabeceras.has('x-clinica-id')).toBe(false);
  });

  it('manda el cuerpo como JSON', async () => {
    const f = crearFetchFalso({ 'POST /sedes': { estado: 201, cuerpo: sedeDe() } });
    const { api } = cliente(f.fetch);
    await api.sedes.crear({ nombre: 'Centro', estado: 'abierta' });
    expect(f.pedidos[0]?.metodo).toBe('POST');
    expect(f.pedidos[0]?.cabeceras.get('content-type')).toBe('application/json');
    expect(f.pedidos[0]?.cuerpo).toEqual({ nombre: 'Centro', estado: 'abierta' });
  });

  it('acepta 204 en la baja y manda el motivo', async () => {
    const f = crearFetchFalso({ 'DELETE /sedes/:id': { estado: 204 } });
    const { api } = cliente(f.fetch);
    await expect(
      api.sedes.darDeBaja(IDS.sedeCentro, { motivo: 'Se mudó' }),
    ).resolves.toBeUndefined();
    expect(f.pedidos[0]?.cuerpo).toEqual({ motivo: 'Se mudó' });
  });

  it('arma la consulta de auditoría sin parámetros vacíos', async () => {
    const f = crearFetchFalso({
      'GET /auditoria': { cuerpo: { items: [], siguienteCursor: null } },
    });
    const { api } = cliente(f.fetch);
    await api.auditoria.listar({ accion: 'editar', limite: 50, cursor: 'abc' });
    const qs = f.pedidos[0]?.url.searchParams;
    expect(qs?.get('accion')).toBe('editar');
    expect(qs?.get('cursor')).toBe('abc');
    expect(qs?.has('entidad')).toBe(false);
  });

  it('rechaza una respuesta que no cumple el contrato', async () => {
    const f = crearFetchFalso({ 'GET /sesion': { cuerpo: { usuario: 'no' } } });
    const { api, alError } = cliente(f.fetch);
    const error = await api.sesion.obtener().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorConecta);
    expect((error as ErrorConecta).codigo).toBe('respuesta_invalida');
    expect(alError).toHaveBeenCalledWith(error);
  });

  it.each(CODIGOS_ERROR.map((c) => [c]))(
    'convierte el error «%s» en ErrorConecta',
    async (codigo) => {
      const f = crearFetchFalso({
        'GET /sedes': { estado: 400, cuerpo: { codigo, mensaje: `Mensaje de ${codigo}` } },
      });
      const { api, alError } = cliente(f.fetch);
      const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
      expect(error.codigo).toBe(codigo);
      expect(error.estado).toBe(400);
      expect(alError).toHaveBeenCalledOnce();
    },
  );

  it('guarda los detalles por campo', async () => {
    const f = crearFetchFalso({
      'POST /sedes': {
        estado: 400,
        cuerpo: {
          codigo: 'datos_invalidos',
          mensaje: 'Revisá los datos.',
          detalles: [{ campo: 'nombre', mensaje: 'Poné el nombre de la sede.' }],
        },
      },
    });
    const { api } = cliente(f.fetch);
    const error = (await api.sedes
      .crear({ nombre: 'Centro', estado: 'abierta' })
      .catch((e: unknown) => e)) as ErrorConecta;
    expect(error.detalles).toEqual([{ campo: 'nombre', mensaje: 'Poné el nombre de la sede.' }]);
  });

  it('un 502 sin JSON se vuelve error_interno con mensaje que dice qué hacer', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('Bad gateway', { status: 502 })));
    const { api } = cliente(fetchImpl);
    const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('error_interno');
    expect(error.message).toMatch(/Probá de nuevo/);
  });

  it('un 401 sin cuerpo se vuelve no_autenticado', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('', { status: 401 })));
    const { api } = cliente(fetchImpl);
    const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('no_autenticado');
  });

  it('sin red: sin_conexion', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    const { api } = cliente(fetchImpl);
    const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('sin_conexion');
    expect(error.message).toMatch(/Revisá tu conexión/);
  });
});

describe('reacción por código', () => {
  const esperado: Record<CodigoError, string> = {
    no_autenticado: 'cerrar_sesion',
    mfa_requerido: 'segundo_factor',
    clinica_requerida: 'elegir_clinica',
    sin_permiso: 'sin_acceso',
    sede_no_permitida: 'sin_acceso',
    sin_membresia: 'sin_membresia',
    demasiados_pedidos: 'mensaje',
    servicio_no_disponible: 'mensaje',
    no_encontrado: 'mensaje',
    datos_invalidos: 'mensaje',
    conflicto: 'mensaje',
    error_interno: 'mensaje',
  };
  it.each(Object.entries(esperado))('%s → %s', (codigo, tipo) => {
    expect(reaccionPorCodigo(codigo as CodigoError).tipo).toBe(tipo);
  });

  it('sin permiso muestra «Tu rol no tiene acceso a esto»; el resto, el mensaje de la API', () => {
    expect(mensajeDeError(new ErrorConecta('sin_permiso', 'Forbidden'))).toBe(TEXTO_SIN_ACCESO);
    expect(mensajeDeError(new ErrorConecta('sede_no_permitida', 'x'))).toBe(TEXTO_SIN_ACCESO);
    expect(mensajeDeError(new ErrorConecta('conflicto', 'Ese nombre ya existe. Elegí otro.'))).toBe(
      'Ese nombre ya existe. Elegí otro.',
    );
    expect(mensajeDeError(new Error('raro'))).toMatch(/Probá de nuevo/);
  });
});

describe('origen de la API (VITE_API_URL)', () => {
  it('sin origen usa el mismo origen; con origen, la URL absoluta sin barra final', () => {
    expect(baseApi(undefined)).toBe('/api/v1');
    expect(baseApi('')).toBe('/api/v1');
    expect(baseApi('https://api.conecta.test/')).toBe('https://api.conecta.test/api/v1');
  });

  it('los pedidos van al origen configurado, no a una ruta relativa', async () => {
    const f = crearFetchFalso({ 'GET /sesion': { cuerpo: sesionDe() } });
    const api = crearClienteApi({
      fetch: f.fetch,
      base: baseApi('https://api.conecta.test'),
      obtenerToken: () => Promise.resolve('tok'),
      obtenerClinicaId: () => null,
    });
    await api.sesion.obtener();
    expect(f.pedidos[0]?.url.href).toBe('https://api.conecta.test/api/v1/sesion');
  });
});

describe('429 y 503', () => {
  it('429 con Retry-After: demasiados_pedidos, mensaje fijo y momento para reintentar', async () => {
    const f = crearFetchFalso({
      'GET /sedes': {
        estado: 429,
        cabeceras: { 'Retry-After': '30' },
        cuerpo: { codigo: 'demasiados_pedidos', mensaje: 'Too many' },
      },
    });
    const { api } = cliente(f.fetch);
    const antes = Date.now();
    const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('demasiados_pedidos');
    expect(mensajeDeError(error)).toBe(TEXTO_DEMASIADOS_PEDIDOS);
    expect(error.reintentarDesde).toBeGreaterThanOrEqual(antes + 30_000);
  });

  it('un 429 sin cuerpo JSON no se vuelve error_interno (que sí se reintenta)', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('lento', { status: 429 })));
    const { api } = cliente(fetchImpl);
    const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('demasiados_pedidos');
    expect(esReintentable(error)).toBe(false);
    // Aunque la API mandara error_interno con 429, tampoco se reintenta.
    expect(esReintentable(new ErrorConecta('error_interno', 'x', { estado: 429 }))).toBe(false);
  });

  it('un 503 sin cuerpo es servicio_no_disponible y no se reintenta solo', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('', { status: 503 })));
    const { api } = cliente(fetchImpl);
    const error = (await api.sedes.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('servicio_no_disponible');
    expect(reaccionPorCodigo(error.codigo).tipo).toBe('mensaje');
    expect(esReintentable(error)).toBe(false);
  });

  it('las consultas solo se reintentan solas ante la red o un 5xx genérico', () => {
    const reintentar = crearClienteConsultas().getDefaultOptions().queries?.retry as (
      intentos: number,
      error: unknown,
    ) => boolean;
    expect(reintentar(0, new ErrorConecta('sin_conexion', 'x'))).toBe(true);
    expect(reintentar(0, new ErrorConecta('error_interno', 'x', { estado: 500 }))).toBe(true);
    expect(reintentar(2, new ErrorConecta('error_interno', 'x', { estado: 500 }))).toBe(false);
    expect(reintentar(0, new ErrorConecta('demasiados_pedidos', 'x', { estado: 429 }))).toBe(false);
    expect(reintentar(0, new ErrorConecta('servicio_no_disponible', 'x', { estado: 503 }))).toBe(
      false,
    );
  });

  it('Retry-After acepta segundos o fecha HTTP', () => {
    const ahora = Date.UTC(2026, 10, 20, 12, 0, 0);
    expect(reintentarDesde('5', ahora)).toBe(ahora + 5000);
    expect(reintentarDesde('Fri, 20 Nov 2026 12:01:00 GMT', ahora)).toBe(ahora + 60_000);
    expect(reintentarDesde(null, ahora)).toBeNull();
    expect(reintentarDesde('mañana', ahora)).toBeNull();
  });
});

describe('cliente de API: endpoints del Sprint 2 (un solo cliente)', () => {
  it('consultar una invitación va sin token ni clínica y sin reacciones globales', async () => {
    const f = crearFetchFalso({
      'POST /invitaciones/consultar': {
        estado: 404,
        cuerpo: { codigo: 'no_encontrado', mensaje: 'No encontramos esa invitación.' },
      },
    });
    const { api, alError } = cliente(f.fetch);
    await expect(api.invitaciones.consultar('t'.repeat(30))).rejects.toMatchObject({
      codigo: 'no_encontrado',
    });
    expect(f.pedidos[0]?.cabeceras.has('authorization')).toBe(false);
    expect(f.pedidos[0]?.cabeceras.has('x-clinica-id')).toBe(false);
    expect(alError).not.toHaveBeenCalled();
  });

  it('aceptar va con Authorization y sin X-Clinica-Id; sin sesión no sale', async () => {
    const f = crearFetchFalso({
      'POST /invitaciones/aceptar': {
        cuerpo: { email: 'rosa@ejemplo.test', clinicaId: IDS.clinicaB },
      },
    });
    const { api } = cliente(f.fetch);
    await expect(api.invitaciones.aceptar('t'.repeat(30))).resolves.toEqual({
      email: 'rosa@ejemplo.test',
      clinicaId: IDS.clinicaB,
    });
    expect(f.pedidos[0]?.cabeceras.get('authorization')).toBe('Bearer tok');
    expect(f.pedidos[0]?.cabeceras.has('x-clinica-id')).toBe(false);
    expect(f.pedidos[0]?.cuerpo).toEqual({ token: 't'.repeat(30) });

    const sinSesion = cliente(f.fetch, { token: null });
    await expect(sinSesion.api.invitaciones.aceptar('t'.repeat(30))).rejects.toMatchObject({
      codigo: 'no_autenticado',
    });
    expect(f.pedidos).toHaveLength(1);
  });

  it('desactivar y reactivar devuelven la Persona que responde la API', async () => {
    const persona = personaDe({ estado: 'inactivo' });
    const f = crearFetchFalso({
      'POST /personal/:id/desactivar': { cuerpo: persona },
      'POST /personal/:id/reactivar': { cuerpo: { ...persona, estado: 'activo' } },
    });
    const { api } = cliente(f.fetch);
    await expect(
      api.personal.desactivar(persona.membresiaId, { motivo: 'Se fue' }),
    ).resolves.toEqual(persona);
    await expect(api.personal.reactivar(persona.membresiaId)).resolves.toMatchObject({
      estado: 'activo',
    });
    expect(f.pedidos[1]?.cuerpo).toBeUndefined();
  });

  it('subir un archivo: multipart con categoria antes que archivo, sin Content-Type a mano', async () => {
    const archivo = {
      id: IDS.factor,
      categoria: 'firma_profesional',
      nombreOriginal: 'firma.png',
      tipo: 'image/png',
      bytes: 3,
      ancho: 1,
      alto: 1,
      sha256: 'a'.repeat(64),
      subidoEn: '2026-11-21T12:00:00Z',
    };
    const f = crearFetchFalso({ 'POST /archivos': { estado: 201, cuerpo: archivo } });
    const { api } = cliente(f.fetch);
    const r = await api.archivos.subir(
      'firma_profesional',
      new File(['png'], 'firma.png', { type: 'image/png' }),
    );
    expect(r.id).toBe(IDS.factor);
    const pedido = f.pedidos[0];
    expect(pedido?.cabeceras.has('content-type')).toBe(false);
    expect(pedido?.cuerpo).toBeInstanceOf(FormData);
    const form = pedido?.cuerpo as FormData;
    expect([...form.keys()]).toEqual(['categoria', 'archivo']);
    expect(form.get('categoria')).toBe('firma_profesional');
    expect((form.get('archivo') as File).name).toBe('firma.png');
    expect(pedido?.cabeceras.get('x-clinica-id')).toBe(IDS.clinicaA);
  });

  it('la URL de un archivo se usa tal cual (absoluta); una relativa no cumple el contrato', async () => {
    const absoluta = 'https://almacen.conecta.test/firmas/abc?t=123';
    const f = crearFetchFalso({
      'GET /archivos/:id/url': ({ url }) => ({
        cuerpo: {
          url: url.pathname.includes(IDS.factor) ? absoluta : '/api/v1/archivos/descarga?t=1',
          venceEn: '2026-11-21T12:05:00Z',
        },
      }),
    });
    const { api } = cliente(f.fetch, {});
    await expect(api.archivos.url(IDS.factor)).resolves.toMatchObject({ url: absoluta });
    await expect(api.archivos.url(IDS.usuario)).rejects.toMatchObject({
      codigo: 'respuesta_invalida',
    });
  });

  it('un 503 sin cuerpo en tratamientos es servicio_no_disponible y no se reintenta solo', async () => {
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response(null, { status: 503 }));
    const { api, alError } = cliente(fetchImpl);
    const error = (await api.tratamientos.listar().catch((e: unknown) => e)) as ErrorConecta;
    expect(error.codigo).toBe('servicio_no_disponible');
    expect(esReintentable(error)).toBe(false);
    expect(alError).toHaveBeenCalledWith(error);
  });
});

describe('cliente de API: pacientes', () => {
  it('el 409 por CI duplicada llega tipado con el paciente que ya la tiene', async () => {
    const existente = resumenDe();
    const f = crearFetchFalso({
      'POST /pacientes': {
        estado: 409,
        cuerpo: {
          codigo: 'conflicto',
          mensaje: 'Esa cédula ya está cargada.',
          detalles: [{ campo: 'ci', mensaje: 'Ya la tiene Ana Giménez.' }],
          existente,
        },
      },
    });
    const { api, alError } = cliente(f.fetch);
    const error = await api.pacientes
      .crear({ nombres: 'Ana', ci: '4123456' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorCiDuplicada);
    expect((error as ErrorCiDuplicada).existente).toEqual(existente);
    expect((error as ErrorCiDuplicada).codigo).toBe('conflicto');
    expect((error as ErrorCiDuplicada).detalles).toEqual([
      { campo: 'ci', mensaje: 'Ya la tiene Ana Giménez.' },
    ]);
    expect(alError).toHaveBeenCalledOnce();
  });

  it('un 409 sin `existente` sigue siendo un conflicto común', async () => {
    const f = crearFetchFalso({
      'PATCH /pacientes/:id': {
        estado: 409,
        cuerpo: { codigo: 'conflicto', mensaje: 'Alguien cambió estos datos.' },
      },
    });
    const { api } = cliente(f.fetch);
    const error = await api.pacientes
      .editar(IDS_PACIENTES.ana, { ciudad: null })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorConecta);
    expect(error).not.toBeInstanceOf(ErrorCiDuplicada);
  });

  it('el 409 por CI duplicada sin `existente` (sin pacientes:ver) llega tipado, solo con el mensaje', async () => {
    const f = crearFetchFalso({
      'POST /pacientes': {
        estado: 409,
        cuerpo: {
          codigo: 'conflicto',
          mensaje: 'Esa cédula ya está cargada en otro paciente.',
          detalles: [{ campo: 'ci', mensaje: 'Esa cédula ya la tiene otro paciente.' }],
        },
      },
    });
    const { api } = cliente(f.fetch);
    const error = await api.pacientes
      .crear({ nombres: 'Rosa', ci: '4123456' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorCiDuplicada);
    expect((error as ErrorCiDuplicada).existente).toBeNull();
    expect((error as ErrorCiDuplicada).message).toBe(
      'Esa cédula ya está cargada en otro paciente.',
    );
  });

  it('editar las marcas de un vínculo: PATCH /relaciones/:id y responde la relación', async () => {
    const relacion = {
      id: IDS_PACIENTES.relacion,
      familiar: { id: IDS_PACIENTES.mateo, nombre: 'Mateo Giménez', edad: 7, ci: null },
      tipo: 'hijo',
      esTutorLegal: true,
      esResponsablePago: false,
      familiarEsTutorLegal: false,
      familiarEsResponsablePago: true,
    };
    const f = crearFetchFalso({ 'PATCH /relaciones/:id': { cuerpo: relacion } });
    const { api } = cliente(f.fetch);
    expect(
      await api.pacientes.editarRelacion(IDS_PACIENTES.relacion, {
        familiarEsResponsablePago: true,
      }),
    ).toEqual(relacion);
    expect(f.pedidos[0]?.metodo).toBe('PATCH');
    expect(f.pedidos[0]?.url.pathname).toBe(`/api/v1/relaciones/${IDS_PACIENTES.relacion}`);
    expect(f.pedidos[0]?.cuerpo).toEqual({ familiarEsResponsablePago: true });
  });

  it('la búsqueda viaja tal como se escribió y el buscador devuelve la lista', async () => {
    const f = crearFetchFalso({
      'GET /pacientes': { cuerpo: { items: [resumenDe()], siguienteCursor: null } },
      'GET /buscar': { cuerpo: { pacientes: [resumenDe()] } },
    });
    const { api } = cliente(f.fetch);
    await api.pacientes.listar({ q: 'Giménez 4.123.456', filtro: 'pediatricos', cursor: 'c2' });
    const url = f.pedidos[0]?.url;
    expect(url?.searchParams.get('q')).toBe('Giménez 4.123.456');
    expect(url?.searchParams.get('filtro')).toBe('pediatricos');
    expect(url?.searchParams.get('cursor')).toBe('c2');
    expect(await api.buscar('0981 123')).toHaveLength(1);
    expect(f.pedidos[1]?.url.searchParams.get('q')).toBe('0981 123');
  });
});

describe('odontograma (Sprint 6)', () => {
  const PID = IDS_PACIENTES.ana;
  const cambio = {
    fdi: 36,
    cerrar: [],
    agregar: [
      {
        tipo: 'caries' as const,
        cara: 'O' as const,
        claseBlack: 'I' as const,
        gradoMovilidad: null,
        estado: 'por_realizar' as const,
        nota: null,
        reabre: null,
      },
    ],
    turnoId: null,
  };

  it('las 7 rutas: rutas, métodos y cuerpos del contrato', async () => {
    const caries = cariesDe(36, 'O', 'I');
    const entrada = entradaHistorialDe();
    const f = crearFetchFalso({
      'GET /pacientes/:id/odontograma': { cuerpo: odontogramaDe({ hallazgos: [caries] }) },
      'POST /pacientes/:id/odontograma/cambios': {
        cuerpo: { fdi: 36, hallazgos: [caries], abiertos: [caries.id] },
      },
      'PATCH /hallazgos/:id/estado': { cuerpo: { ...caries, estado: 'realizado' } },
      'GET /pacientes/:id/dientes/:fdi/historial': { cuerpo: { fdi: 36, entradas: [entrada] } },
      'POST /pacientes/:id/dientes/:fdi/historial': { estado: 201, cuerpo: entrada },
      'POST /historial-diente/:id/anular': {
        cuerpo: {
          ...entrada,
          anulacion: { motivo: 'Error', por: 'Ana', en: '2026-12-03T12:00:00Z' },
        },
      },
      'GET /odontograma/diagnosticos': { cuerpo: { diagnosticos: ['Pulpitis irreversible'] } },
    });
    const { api } = cliente(f.fetch);
    expect((await api.odontograma.obtener(PID)).hallazgos).toEqual([caries]);
    expect(await api.odontograma.cambiar(PID, cambio)).toEqual({
      fdi: 36,
      hallazgos: [caries],
      abiertos: [caries.id],
    });
    expect((await api.odontograma.cambiarEstado(caries.id, { estado: 'realizado' })).estado).toBe(
      'realizado',
    );
    expect((await api.odontograma.historial(PID, 36)).entradas).toHaveLength(1);
    await api.odontograma.agregarHistorial(PID, 36, {
      fecha: '2026-12-01',
      diagnostico: 'Pulpitis irreversible',
      tratamiento: null,
      nota: null,
      profesionalId: null,
      turnoId: null,
    });
    expect(
      (await api.odontograma.anularHistorial(entrada.id, { motivo: 'Error' })).anulacion,
    ).not.toBeNull();
    expect((await api.odontograma.diagnosticos()).diagnosticos).toEqual(['Pulpitis irreversible']);
    expect(f.pedidos.map((p) => `${p.metodo} ${p.url.pathname}`)).toEqual([
      `GET /api/v1/pacientes/${PID}/odontograma`,
      `POST /api/v1/pacientes/${PID}/odontograma/cambios`,
      `PATCH /api/v1/hallazgos/${caries.id}/estado`,
      `GET /api/v1/pacientes/${PID}/dientes/36/historial`,
      `POST /api/v1/pacientes/${PID}/dientes/36/historial`,
      `POST /api/v1/historial-diente/${entrada.id}/anular`,
      'GET /api/v1/odontograma/diagnosticos',
    ]);
  });

  it('409 de un cambio con `actual` → ErrorConflictoOdontograma; sin `actual`, conflicto común', async () => {
    const otra = cariesDe(36, 'O', 'II');
    let conActual = true;
    const f = crearFetchFalso({
      'POST /pacientes/:id/odontograma/cambios': () => ({
        estado: 409,
        cuerpo: {
          codigo: 'conflicto',
          mensaje: 'Otra persona cambió este diente.',
          ...(conActual ? { actual: { fdi: 36, hallazgos: [otra] } } : {}),
        },
      }),
    });
    const { api } = cliente(f.fetch);
    const e = await api.odontograma.cambiar(PID, cambio).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorConflictoOdontograma);
    expect((e as ErrorConflictoOdontograma).actual.hallazgos).toEqual([otra]);
    expect((e as ErrorConflictoOdontograma).codigo).toBe('conflicto');
    conActual = false;
    const e2 = await api.odontograma.cambiar(PID, cambio).catch((x: unknown) => x);
    expect(e2).toBeInstanceOf(ErrorConecta);
    expect(e2).not.toBeInstanceOf(ErrorConflictoOdontograma);
  });

  it('409 del cambio de estado con `actual` → ErrorConflictoOdontograma, como en cambios', async () => {
    const quitada = cariesDe(16, 'O', 'I');
    const f = crearFetchFalso({
      'PATCH /hallazgos/:id/estado': {
        estado: 409,
        cuerpo: {
          codigo: 'conflicto',
          mensaje: 'Otra persona quitó ese hallazgo.',
          actual: { fdi: 16, hallazgos: [] },
        },
      },
    });
    const { api } = cliente(f.fetch);
    const e = await api.odontograma
      .cambiarEstado(quitada.id, { estado: 'realizado' })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorConflictoOdontograma);
    expect((e as ErrorConflictoOdontograma).actual).toEqual({ fdi: 16, hallazgos: [] });
  });
});
