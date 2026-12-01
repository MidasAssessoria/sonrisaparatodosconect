import { RUTAS_API } from '@conecta/shared';
import { describe, expect, it } from 'vitest';
import { crearFetchFalso, IDS, IDS_PERSONAL, sesionDe } from './fabricas.js';
import { ENTRADA_POR_RUTA, rutaDelContrato } from './pedidosContrato.js';
import { tomarPedidosInvalidos } from './rutasNoSimuladas.js';

const pedir = (f: typeof fetch, metodo: string, ruta: string, cuerpo?: unknown, cabeceras = {}) =>
  f(`/api/v1${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...cabeceras },
    ...(cuerpo !== undefined ? { body: JSON.stringify(cuerpo) } : {}),
  });

describe('fetch falso: valida los pedidos contra el contrato', () => {
  it('cubre todas las rutas del contrato, ni una más', () => {
    const delContrato = RUTAS_API.map((r) => r.split(' ').slice(0, 2).join(' ')).sort();
    expect(Object.keys(ENTRADA_POR_RUTA).sort()).toEqual(delContrato);
  });

  it('lo literal gana a lo parametrizado al buscar la ruta', () => {
    expect(rutaDelContrato('POST /invitaciones/consultar')).toBe('POST /invitaciones/consultar');
    expect(rutaDelContrato(`POST /invitaciones/${IDS.usuario}/reenviar`)).toBe(
      'POST /invitaciones/:id/reenviar',
    );
    expect(rutaDelContrato(`GET /sedes/${IDS.sedeCentro}/agenda`)).toBe('GET /sedes/:id/agenda');
    expect(rutaDelContrato('GET /no-existe')).toBeNull();
  });

  it('un cuerpo que no cumple el esquema responde 400 y queda registrado (la prueba falla)', async () => {
    const f = crearFetchFalso({ 'POST /invitaciones': { estado: 201, cuerpo: {} } });
    const r = await pedir(f.fetch, 'POST', '/invitaciones', { nombre: 'G', email: 'no-es-correo' });
    expect(r.status).toBe(400);
    const invalidos = tomarPedidosInvalidos();
    expect(invalidos.join(' ')).toMatch(/POST \/invitaciones: .*nombre/);
    expect(invalidos.join(' ')).toMatch(/email/);
  });

  it('un campo que el contrato no tiene también falla (p. ej. la clave al aceptar)', async () => {
    const f = crearFetchFalso({ 'POST /invitaciones/aceptar': { cuerpo: {} } });
    await pedir(
      f.fetch,
      'POST',
      '/invitaciones/aceptar',
      { token: 't'.repeat(30), clave: 'unaClaveLarga1' },
      { Authorization: 'Bearer x' },
    );
    expect(tomarPedidosInvalidos()).toEqual([
      'POST /invitaciones/aceptar: campos que el contrato no tiene: clave',
    ]);
  });

  it('aceptar sin Authorization falla', async () => {
    const f = crearFetchFalso({ 'POST /invitaciones/aceptar': { cuerpo: {} } });
    await pedir(f.fetch, 'POST', '/invitaciones/aceptar', { token: 't'.repeat(30) });
    expect(tomarPedidosInvalidos()).toEqual(['POST /invitaciones/aceptar exige Authorization']);
  });

  it('sedes que quien pide no ve (según la sesión que respondió) fallan como en la API', async () => {
    const f = crearFetchFalso({
      'GET /sesion': { cuerpo: sesionDe() },
      'PATCH /personal/:id': { cuerpo: {} },
    });
    await pedir(f.fetch, 'GET', '/sesion');
    await pedir(f.fetch, 'PATCH', `/personal/${IDS_PERSONAL.ana}`, {
      sedeIds: [IDS_PERSONAL.sedeOculta, IDS.sedeCentro],
    });
    const invalidos = tomarPedidosInvalidos();
    expect(invalidos).toHaveLength(1);
    expect(invalidos[0]).toContain(IDS_PERSONAL.sedeOculta);
    // Con solo las visibles, pasa.
    await pedir(f.fetch, 'PATCH', `/personal/${IDS_PERSONAL.ana}`, { sedeIds: [IDS.sedeCentro] });
    expect(tomarPedidosInvalidos()).toEqual([]);
  });

  it('una ruta sin cuerpo no acepta cuerpo', async () => {
    const f = crearFetchFalso({ 'POST /personal/:id/reactivar': { cuerpo: {} } });
    await pedir(f.fetch, 'POST', `/personal/${IDS_PERSONAL.ana}/reactivar`, { motivo: 'x' });
    expect(tomarPedidosInvalidos()).toEqual(['POST /personal/:id/reactivar no lleva cuerpo']);
  });

  it('archivos: multipart, categoria antes que archivo y sin Content-Type a mano', async () => {
    const f = crearFetchFalso({ 'POST /archivos': { estado: 201, cuerpo: {} } });
    const alReves = new FormData();
    alReves.append('archivo', new Blob(['x']), 'a.png');
    alReves.append('categoria', 'firma_profesional');
    await f.fetch('/api/v1/archivos', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data' },
      body: alReves,
    });
    const invalidos = tomarPedidosInvalidos();
    expect(invalidos.some((i) => i.includes('Content-Type'))).toBe(true);
    expect(invalidos.some((i) => i.includes('orden categoria, archivo'))).toBe(true);
  });
});

describe('fetch falso: parámetros de consulta', () => {
  it('valida los parámetros de GET /pacientes y GET /buscar contra el contrato', async () => {
    const f = crearFetchFalso({
      'GET /pacientes': { cuerpo: { items: [], siguienteCursor: null } },
      'GET /buscar': { cuerpo: { pacientes: [] } },
    });
    await f.fetch('/api/v1/pacientes?filtro=con_saldo&orden=nombre');
    const invalidos = tomarPedidosInvalidos();
    expect(invalidos.some((i) => i.includes('filtro'))).toBe(true);
    expect(invalidos.some((i) => i.includes('parámetros que el contrato no tiene: orden'))).toBe(
      true,
    );
    await f.fetch('/api/v1/pacientes?q=gonzalez&filtro=pediatricos&cursor=abc');
    await f.fetch('/api/v1/buscar?q=an');
    expect(tomarPedidosInvalidos()).toEqual([]);
  });
});

describe('fetch falso: rutas del Sprint 4', () => {
  it('el historial valida cursor y límite; la anamnesis no acepta campos de más', async () => {
    const f = crearFetchFalso({
      'GET /pacientes/:id/historial': { cuerpo: { eventos: [], siguienteCursor: null } },
      'POST /pacientes/:id/anamnesis': { estado: 201, cuerpo: {} },
    });
    await f.fetch(`/api/v1/pacientes/${IDS.usuario}/historial?limite=500`);
    expect(tomarPedidosInvalidos().some((i) => i.includes('limite'))).toBe(true);
    await f.fetch(`/api/v1/pacientes/${IDS.usuario}/historial?limite=30&cursor=abc`);
    expect(tomarPedidosInvalidos()).toEqual([]);
    await pedir(f.fetch, 'POST', `/pacientes/${IDS.usuario}/anamnesis`, {
      versionBase: null,
      huellaCatalogo: 'huella-1',
      respuestas: [],
      firmante: { nombre: 'Ana Giménez', esTutor: false },
      firmaPng: 'data:image/png;base64,iVBORw0KGgo=',
      declaracionVeracidad: true,
      version: 3,
    });
    expect(tomarPedidosInvalidos()).toEqual([
      'POST /pacientes/:id/anamnesis: campos que el contrato no tiene: version',
    ]);
  });
});

describe('fetch falso: rutas del Sprint 5 (agenda)', () => {
  it('valida la consulta de la agenda y de la disponibilidad', async () => {
    const f = crearFetchFalso({
      'GET /agenda': { cuerpo: {} },
      'GET /disponibilidad': { cuerpo: { huecos: [] } },
    });
    await f.fetch('/api/v1/agenda?desde=2026-12-01&hasta=2026-12-09');
    expect(tomarPedidosInvalidos().some((i) => i.includes('una semana'))).toBe(true);
    await f.fetch('/api/v1/disponibilidad?fecha=2026-12-01&duracionMin=40');
    expect(tomarPedidosInvalidos().some((i) => i.includes('15 minutos'))).toBe(true);
    await f.fetch('/api/v1/agenda?desde=2026-11-30&hasta=2026-12-06');
    await f.fetch('/api/v1/disponibilidad?fecha=2026-12-01&duracionMin=45');
    expect(tomarPedidosInvalidos()).toEqual([]);
  });

  it('una sede que quien pide no ve, en la consulta o en el cuerpo, falla como en la API', async () => {
    const f = crearFetchFalso({
      'GET /sesion': { cuerpo: sesionDe() },
      'GET /agenda': { cuerpo: {} },
      'POST /turnos': { estado: 201, cuerpo: {} },
    });
    await pedir(f.fetch, 'GET', '/sesion');
    await f.fetch(
      `/api/v1/agenda?desde=2026-12-01&hasta=2026-12-01&sedeId=${IDS_PERSONAL.sedeOculta}`,
    );
    expect(tomarPedidosInvalidos()[0]).toContain(IDS_PERSONAL.sedeOculta);
    await pedir(f.fetch, 'POST', '/turnos', {
      sedeId: IDS_PERSONAL.sedeOculta,
      pacienteId: IDS.usuario,
      profesionalId: IDS.usuario,
      inicio: '2026-12-01T12:00:00Z',
      duracionMin: 30,
    });
    expect(tomarPedidosInvalidos()[0]).toContain(IDS_PERSONAL.sedeOculta);
    // «Todas»: sin sede, pasa.
    await pedir(f.fetch, 'POST', '/turnos', {
      sedeId: null,
      pacienteId: IDS.usuario,
      profesionalId: IDS.usuario,
      inicio: '2026-12-01T12:00:00Z',
      duracionMin: 30,
    });
    expect(tomarPedidosInvalidos()).toEqual([]);
  });
});
