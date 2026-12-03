import {
  cambioOdontogramaSchema,
  entradaHistorialDienteSchema,
  hallazgoSchema,
  motivoClaseInvalida,
  odontogramaSchema,
  type EntradaHistorialDiente,
  type Hallazgo,
  type Odontograma,
  type ResultadoCambioOdontograma,
  ACCIONES,
  type Agenda,
  type OpcionesAgenda,
  type Turno,
  type TurnoDetalle,
  anamnesisSchema,
  MODULOS,
  preguntaSchema,
  sesionSchema,
  type Accion,
  type Anamnesis,
  type Modulo,
  type Paciente,
  type PacienteResumen,
  type Permiso,
  type Pregunta,
  type Persona,
  type Profesional,
  type Rol,
  type Sede,
  type Sesion,
  type Tratamiento,
} from '@conecta/shared';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { App } from '../App.js';
import type {
  FactorTotp,
  InscripcionTotp,
  NivelAutenticacion,
  ServicioAuth,
  SesionAuth,
} from '../auth/servicioAuth.js';
import { problemasDelPedido } from './pedidosContrato.js';
import { registrarPedidoInvalido, registrarRutaNoSimulada } from './rutasNoSimuladas.js';

/** UUID v4 válido y legible: uuid(1) → 00000000-0000-4000-8000-000000000001. */
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export const IDS = {
  usuario: uuid(1),
  clinicaA: uuid(10),
  clinicaB: uuid(11),
  sedeCentro: uuid(20),
  sedeNorte: uuid(21),
  rol: uuid(30),
  rolRecepcion: uuid(31),
  rolAdministracion: uuid(32),
  rolLectura: uuid(33),
  factor: uuid(40),
};

export function matriz(filas: [Modulo, Accion[]][]): Permiso[] {
  return filas.flatMap(([modulo, acciones]) => acciones.map((accion) => ({ modulo, accion })));
}

/*
 * Matriz inicial de cada rol de sistema, igual a `packages/db/migraciones/0005_alta_clinica.sql`.
 * Si la migración cambia, cambiá esto también.
 */

/** odontologo: agenda, pacientes y ficha clínica completa (sin anular pacientes). */
export const PERMISOS_ODONTOLOGO: Permiso[] = matriz([
  ['inicio', ['ver']],
  ['agenda', ['ver', 'crear', 'editar']],
  ['pacientes', ['ver', 'crear', 'editar']],
  ['ficha_clinica', ['ver', 'crear', 'editar', 'anular']],
  ['presupuestos', ['ver', 'crear', 'editar', 'anular']],
  ['reportes', ['ver']],
]);

/** dueno: todos los módulos y todas las acciones. */
export const PERMISOS_DUENO: Permiso[] = matriz(MODULOS.map((m) => [m, [...ACCIONES]]));

export const PERMISOS_ADMINISTRACION: Permiso[] = matriz([
  ['inicio', ['ver']],
  ['agenda', ['ver']],
  ['pacientes', ['ver']],
  ['presupuestos', ['ver']],
  ['caja', ['ver', 'anular', 'exportar']],
  ['contabilidad', ['ver', 'crear', 'editar', 'anular', 'exportar']],
  ['reportes', ['ver', 'exportar']],
  ['personal', ['ver', 'crear', 'editar', 'anular']],
  ['inventario', ['ver', 'exportar']],
  ['mensajeria', ['ver', 'editar']],
  ['sedes', ['ver', 'crear', 'editar', 'anular']],
  ['auditoria', ['ver']],
  ['configuracion', ['ver', 'editar']],
]);

/** recepcion: sin Sedes ni Auditoría. */
export const PERMISOS_RECEPCION: Permiso[] = matriz([
  ['inicio', ['ver']],
  ['agenda', ['ver', 'crear', 'editar', 'anular']],
  ['pacientes', ['ver', 'crear', 'editar']],
  ['presupuestos', ['ver']],
  ['caja', ['ver', 'crear', 'editar']],
  ['mensajeria', ['ver', 'crear']],
]);

/**
 * Rol propio de una clínica (no es de sistema): solo mira las sedes. Ningún rol de sistema tiene
 * `sedes:ver` sin poder editar; sirve para probar la pantalla en solo lectura.
 */
export const PERMISOS_LECTURA_SEDES: Permiso[] = matriz([
  ['inicio', ['ver']],
  ['sedes', ['ver']],
]);

export const ROL_DUENO = { id: IDS.rol, codigo: 'dueno', nombre: 'Dueño/a', exigeMfa: true };
export const ROL_RECEPCION = {
  id: IDS.rolRecepcion,
  codigo: 'recepcion',
  nombre: 'Recepción y caja',
  exigeMfa: false,
};
export const ROL_ODONTOLOGO = {
  id: uuid(37),
  codigo: 'odontologo',
  nombre: 'Odontólogo/a',
  exigeMfa: false,
};
export const ROL_LECTURA_SEDES = {
  id: IDS.rolLectura,
  codigo: 'consulta_sedes',
  nombre: 'Consulta de sedes',
  exigeMfa: false,
};

export function sesionDe(parcial: Partial<Sesion> = {}): Sesion {
  return {
    usuario: {
      id: IDS.usuario,
      nombre: 'Lorena Fretes',
      email: 'lorena@ejemplo.test',
      mfaActivo: true,
    },
    nivelAutenticacion: 'aal2',
    clinicas: [{ id: IDS.clinicaA, nombre: 'Clínica Prueba' }],
    clinica: { id: IDS.clinicaA, nombre: 'Clínica Prueba', zonaHoraria: 'America/Asuncion' },
    rol: ROL_DUENO,
    permisos: PERMISOS_DUENO,
    sedes: [
      { id: IDS.sedeCentro, nombre: 'Centro', estado: 'abierta', color: null },
      { id: IDS.sedeNorte, nombre: 'Norte', estado: 'proxima', color: null },
    ],
    sedeDefectoId: IDS.sedeCentro,
    puedeVerTodasLasSedes: true,
    inactividadMin: 15,
    ...parcial,
  };
}

export function sedeDe(parcial: Partial<Sede> = {}): Sede {
  return {
    id: IDS.sedeCentro,
    nombre: 'Centro',
    direccion: 'Calle Uno 123',
    telefono: '021 000 000',
    estado: 'abierta',
    color: null,
    horarios: [],
    sillones: [],
    ...parcial,
  };
}

export interface OpcionesAuthFalso {
  conSesion?: boolean;
  /** Cuenta de la sesión (por defecto Lorena). `iniciarSesion` entra con el correo que recibe. */
  usuario?: SesionAuth;
  nivel?: { actual: NivelAutenticacion; siguiente: NivelAutenticacion };
  factores?: FactorTotp[];
}

/** Servicio de autenticación falso con `vi.fn` en cada método. */
export function crearAuthFalso(op: OpcionesAuthFalso = {}) {
  const usuario: SesionAuth = op.usuario ?? {
    usuarioId: IDS.usuario,
    email: 'lorena@ejemplo.test',
  };
  const estado = {
    sesion: op.conSesion ? usuario : null,
    nivel: op.nivel ?? {
      actual: 'aal1' as NivelAutenticacion,
      siguiente: 'aal1' as NivelAutenticacion,
    },
    factores: op.factores ?? [],
  };
  const oyentes = new Set<(e: 'salio' | 'recuperacion') => void>();
  const auth = {
    estado,
    obtenerSesion: vi.fn(() => Promise.resolve(estado.sesion)),
    obtenerToken: vi.fn(() => Promise.resolve(estado.sesion ? 'token-de-prueba' : null)),
    iniciarSesion: vi.fn<(email: string, clave: string) => Promise<SesionAuth>>((email) => {
      estado.sesion = { usuarioId: usuario.usuarioId, email: email.trim().toLowerCase() };
      return Promise.resolve(estado.sesion);
    }),
    cerrarSesion: vi.fn(() => {
      estado.sesion = null;
      return Promise.resolve();
    }),
    enviarRecuperacion: vi.fn<(email: string, redirigirA: string) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    cambiarClave: vi.fn<(clave: string) => Promise<void>>(() => Promise.resolve()),
    nivel: vi.fn(() => Promise.resolve(estado.nivel)),
    factoresTotp: vi.fn(() => Promise.resolve(estado.factores)),
    verificarCodigo: vi.fn<(factorId: string, codigo: string) => Promise<void>>((factorId) => {
      estado.nivel = { actual: 'aal2', siguiente: 'aal2' };
      // Verificar un factor recién inscripto lo deja activo.
      if (!estado.factores.some((f) => f.id === factorId)) {
        estado.factores = [
          ...estado.factores,
          { id: factorId, nombre: 'Conecta', verificado: true },
        ];
      }
      return Promise.resolve();
    }),
    inscribirTotp: vi.fn<(nombre: string) => Promise<InscripcionTotp>>(() =>
      Promise.resolve({
        factorId: IDS.factor,
        qr: 'data:image/svg+xml;utf-8,<svg xmlns="http://www.w3.org/2000/svg"/>',
        secreto: 'ABCDEF123456',
        uri: 'otpauth://totp/Conecta',
      }),
    ),
    quitarFactor: vi.fn<(factorId: string) => Promise<void>>(() => {
      estado.factores = estado.factores.filter((f) => !f.verificado);
      return Promise.resolve();
    }),
    refrescarSesion: vi.fn(() => {
      // Sin factor verificado, el token nuevo es aal1.
      if (!estado.factores.some((f) => f.verificado)) {
        estado.nivel = { actual: 'aal1', siguiente: 'aal1' };
      }
      return Promise.resolve();
    }),
    alCambiar: vi.fn((cb: (e: 'salio' | 'recuperacion') => void) => {
      oyentes.add(cb);
      return () => oyentes.delete(cb);
    }),
    emitir: (e: 'salio' | 'recuperacion') => oyentes.forEach((cb) => cb(e)),
  };
  return auth satisfies ServicioAuth & Record<string, unknown>;
}

export type AuthFalso = ReturnType<typeof crearAuthFalso>;

export interface RespuestaFalsa {
  estado?: number;
  cuerpo?: unknown;
  cabeceras?: Record<string, string>;
}

type Manejador = (pedido: {
  url: URL;
  cuerpo: unknown;
  cabeceras: Headers;
}) => RespuestaFalsa | undefined | Promise<RespuestaFalsa | undefined>;

export interface PedidoRegistrado {
  metodo: string;
  url: URL;
  cuerpo: unknown;
  cabeceras: Headers;
}

/**
 * Rutas que toda sesión puede tocar sin que cada prueba las declare. `GET /agenda` la pide Inicio
 * (turnos de hoy) a todo rol con `agenda:ver`: por defecto responde una agenda vacía.
 */
const RUTAS_POR_DEFECTO: Record<string, Manejador | RespuestaFalsa> = {
  'POST /sesion/cerrar': { estado: 204 },
  'GET /agenda': ({ url }) => ({
    cuerpo: agendaDe({
      desde: url.searchParams.get('desde') ?? '2026-12-01',
      hasta: url.searchParams.get('hasta') ?? '2026-12-01',
      horarios: [],
      profesionales: [],
      turnos: [],
    }),
  }),
};

/**
 * `fetch` falso con rutas «MÉTODO /ruta» (con `:param`). Una ruta que la prueba no simuló
 * responde 500 y queda registrada: `setup.ts` hace fallar la prueba. `pedidos` guarda todo lo
 * que se pidió. Un manejador puede devolver una promesa (para respuestas tardías).
 *
 * Cada pedido se valida contra el contrato (`pedidosContrato.ts`): cuerpo según el esquema de
 * entrada de la ruta, sin campos de más, sin sedes que quien pide no ve (según la última sesión
 * que respondió este `fetch`) y `Authorization` donde se exige. Un pedido que no cumple responde
 * 400 y `setup.ts` hace fallar la prueba, aunque la pantalla se trague el error.
 */
export function crearFetchFalso(rutas: Record<string, Manejador | RespuestaFalsa>) {
  const pedidos: PedidoRegistrado[] = [];
  let sesionActual: Sesion | null = null;
  const todas: Record<string, Manejador | RespuestaFalsa> = { ...RUTAS_POR_DEFECTO, ...rutas };
  const fn = vi.fn(async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    const url = new URL(texto, 'http://localhost');
    const metodo = (init?.method ?? 'GET').toUpperCase();
    const cabeceras = new Headers(init?.headers);
    const cuerpo: unknown =
      typeof init?.body === 'string'
        ? JSON.parse(init.body)
        : init?.body instanceof FormData
          ? init.body
          : undefined;
    pedidos.push({ metodo, url, cuerpo, cabeceras });
    const ruta = url.pathname.replace(/^\/api\/v1/, '');
    const clave = `${metodo} ${ruta}`;
    const problemas = problemasDelPedido({
      clave,
      cuerpo,
      cabeceras,
      sesion: sesionActual,
      consulta: url.searchParams,
    });
    if (problemas.length) {
      problemas.forEach(registrarPedidoInvalido);
      return Response.json(
        {
          codigo: 'datos_invalidos',
          mensaje: `Pedido fuera del contrato: ${problemas.join('; ')}`,
        },
        { status: 400 },
      );
    }
    const manejador =
      todas[clave] ??
      Object.entries(todas).find(([patron]) => {
        const re = new RegExp(`^${patron.replace(/:[a-zA-Z]+/g, '[^/]+')}$`);
        return re.test(clave);
      })?.[1];
    if (!manejador) {
      registrarRutaNoSimulada(clave);
      return Response.json(
        { codigo: 'error_interno', mensaje: `Ruta no simulada en la prueba: ${clave}` },
        { status: 500 },
      );
    }
    const r =
      typeof manejador === 'function' ? await manejador({ url, cuerpo, cabeceras }) : manejador;
    if (!r) {
      registrarRutaNoSimulada(`${clave} (el manejador no respondió)`);
      return Response.json({ codigo: 'error_interno', mensaje: 'Sin respuesta.' }, { status: 500 });
    }
    const estado = r.estado ?? 200;
    if (clave === 'GET /sesion' && estado === 200) {
      const s = sesionSchema.safeParse(r.cuerpo);
      if (s.success) sesionActual = s.data;
    }
    const headers = new Headers(r.cabeceras);
    if (estado === 204) return new Response(null, { status: 204, headers });
    return Response.json(r.cuerpo ?? null, { status: estado, headers });
  });
  return { fetch: fn as unknown as typeof fetch, pedidos };
}

/** Promesa que se resuelve a mano (para simular respuestas tardías). */
export function diferida<T>() {
  let resolver!: (v: T) => void;
  const promesa = new Promise<T>((r) => {
    resolver = r;
  });
  return { promesa, resolver };
}

export function renderApp({
  auth,
  fetch: fetchFalso,
  ruta = '/',
}: {
  auth: AuthFalso;
  fetch: typeof globalThis.fetch;
  ruta?: string;
}) {
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <App servicios={{ auth, fetch: fetchFalso }} />
    </MemoryRouter>,
  );
}

/** Monta la app con sesión abierta (Dueño/a por defecto) y las rutas simuladas. */
export function montar(
  rutas: Record<string, Manejador | RespuestaFalsa>,
  ruta: string,
  sesion: Partial<Sesion> = {},
) {
  const auth = crearAuthFalso({ conSesion: true });
  const f = crearFetchFalso({ 'GET /sesion': { cuerpo: sesionDe(sesion) }, ...rutas });
  renderApp({ auth, fetch: f.fetch, ruta });
  return { ...f, auth };
}

/* ── Equipo, roles e invitaciones ─────────────────────────────────────────────────────────── */

export const IDS_PERSONAL = {
  ana: uuid(501),
  gloria: uuid(502),
  carlos: uuid(503),
  usuarioAna: uuid(601),
  usuarioCarlos: uuid(603),
  rolAsistente: uuid(34),
  rolPropio: uuid(35),
  /** Sede que existe en la clínica pero que la sesión de prueba no ve. */
  sedeOculta: uuid(29),
};

export function personaDe(parcial: Partial<Persona> = {}): Persona {
  return {
    membresiaId: IDS_PERSONAL.ana,
    usuarioId: IDS_PERSONAL.usuarioAna,
    nombre: 'Marta Acosta',
    email: 'marta@ejemplo.test',
    telefono: null,
    rol: { id: IDS.rolRecepcion, codigo: 'recepcion', nombre: 'Recepción y caja' },
    estado: 'activo',
    sedeIds: [IDS.sedeCentro],
    sedeDefectoId: IDS.sedeCentro,
    ultimoAcceso: '2026-11-19T12:05:00Z',
    mfaActivo: false,
    invitacionVenceEn: null,
    profesionalId: null,
    ...parcial,
  };
}

export function rolDe(parcial: Partial<Rol> = {}): Rol {
  return {
    id: IDS.rolRecepcion,
    codigo: 'recepcion',
    nombre: 'Recepción y caja',
    esSistema: true,
    activo: true,
    todasLasSedes: false,
    exigeMfa: false,
    inactividadMin: 30,
    permisos: PERMISOS_RECEPCION,
    personas: 2,
    ...parcial,
  };
}

export const ROL_DUENO_COMPLETO = rolDe({
  id: IDS.rol,
  codigo: 'dueno',
  nombre: 'Dueño/a',
  todasLasSedes: true,
  exigeMfa: true,
  inactividadMin: 15,
  permisos: PERMISOS_DUENO,
  personas: 1,
});

export const ROL_ADMINISTRACION_COMPLETO = rolDe({
  id: IDS.rolAdministracion,
  codigo: 'administracion',
  nombre: 'Administración',
  todasLasSedes: true,
  exigeMfa: true,
  inactividadMin: 15,
  permisos: PERMISOS_ADMINISTRACION,
  personas: 1,
});

/** Sesión de Administración (no es dueña). */
export const ROL_SESION_ADMINISTRACION = {
  id: IDS.rolAdministracion,
  codigo: 'administracion',
  nombre: 'Administración',
  exigeMfa: true,
};

/** Solo mira el equipo (sin crear, editar ni anular). */
export const PERMISOS_SOLO_VER_EQUIPO = matriz([
  ['inicio', ['ver']],
  ['personal', ['ver']],
]);

/** `navigator.clipboard` falso (jsdom no lo trae). */
export function portapapelesFalso() {
  const writeText = vi.fn<(t: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

/* ── Profesionales y tratamientos ─────────────────────────────────────────────────────────── */

export const IDS_CATALOGO = {
  acosta: uuid(500),
  rojas: uuid(501),
  sillonCentro: uuid(510),
  sedeAjena: uuid(520),
  bloqueo: uuid(530),
  membresiaGloria: uuid(540),
  limpieza: uuid(600),
  extraccion: uuid(601),
  blanqueamiento: uuid(602),
};

export function profesionalDe(parcial: Partial<Profesional> = {}): Profesional {
  return {
    id: IDS_CATALOGO.acosta,
    membresiaId: null,
    nombre: 'Dra. Marta Acosta',
    especialidad: 'Ortodoncia',
    color: '#2e9bec',
    registroProf: 'RP 1234',
    activo: true,
    disponibilidad: [],
    bloqueos: [],
    ...parcial,
  };
}

export function tratamientoDe(parcial: Partial<Tratamiento> = {}): Tratamiento {
  return {
    id: IDS_CATALOGO.limpieza,
    nombre: 'Limpieza dental',
    categoria: 'Prevención',
    precio: 150_000,
    iva: 10,
    duracionMin: 30,
    activo: true,
    ...parcial,
  };
}

/* ── Pacientes ────────────────────────────────────────────────────────────────────────────── */

/** Personajes del README del design system. */
export const IDS_PACIENTES = {
  ana: uuid(701),
  mateo: uuid(702),
  lucia: uuid(703),
  carlos: uuid(704),
  rosa: uuid(705),
  tomas: uuid(706),
  alerta: uuid(711),
  alertaVieja: uuid(712),
  relacion: uuid(721),
};

export function resumenDe(parcial: Partial<PacienteResumen> = {}): PacienteResumen {
  return {
    id: IDS_PACIENTES.ana,
    nombres: 'Ana',
    apellidos: 'Giménez',
    ci: '4123456',
    sexo: 'F',
    telefono: '+595981123456',
    fechaNac: '1992-03-14',
    edad: 34,
    pediatrico: false,
    conAlerta: false,
    activo: true,
    ...parcial,
  };
}

export const MATEO = resumenDe({
  sexo: 'M',
  id: IDS_PACIENTES.mateo,
  nombres: 'Mateo',
  apellidos: 'Giménez',
  ci: null,
  telefono: null,
  fechaNac: '2019-06-02',
  edad: 7,
  pediatrico: true,
});

export const LUCIA = resumenDe({
  sexo: 'F',
  id: IDS_PACIENTES.lucia,
  nombres: 'Lucía',
  apellidos: 'Benítez',
  ci: '3456789',
  telefono: '+595971222333',
  fechaNac: '1988-09-30',
  edad: 38,
  conAlerta: true,
});

export const CARLOS = resumenDe({
  sexo: 'M',
  id: IDS_PACIENTES.carlos,
  nombres: 'Carlos',
  apellidos: 'Ayala',
  ci: '2345678',
  telefono: '+595991444555',
  fechaNac: '1975-01-20',
  edad: 51,
  activo: false,
});

export function pacienteDe(parcial: Partial<Paciente> = {}): Paciente {
  return {
    ...resumenDe(),
    ruc: null,
    sexo: 'F',
    email: 'ana@ejemplo.test',
    ciudad: 'Asunción',
    direccion: null,
    idioma: 'es',
    aceptaWhatsapp: true,
    origen: 'recepcion',
    notaInterna: null,
    alertas: [],
    alertasMedicas: [],
    relaciones: [],
    motivoBaja: null,
    creadoEn: '2026-11-02T13:00:00Z',
    ...parcial,
  };
}

/* ── Anamnesis ────────────────────────────────────────────────────────────────────────────── */

export { PNG_FIRMA } from './lienzo.js';
export const URL_FIRMA = 'https://archivos.ejemplo.test/firma.png?firma=abc';

/** Pregunta del catálogo con los valores por defecto del contrato. */
export function preguntaDe(parcial: Partial<Pregunta> & Pick<Pregunta, 'codigo'>): Pregunta {
  return preguntaSchema.parse({
    seccion: 1,
    orden: 0,
    texto: 'Pregunta',
    tipo: 'si_no',
    ...parcial,
  });
}

/** Catálogo chico con un ejemplo de cada tipo (sí/no, múltiple, texto, número, embarazo). */
export const CATALOGO_PRUEBA: Pregunta[] = [
  preguntaDe({
    codigo: 'motivo',
    seccion: 1,
    orden: 0,
    texto: '¿Cuál es el motivo de tu consulta?',
    tipo: 'texto',
    obligatoria: true,
  }),
  preguntaDe({
    codigo: 'encias',
    seccion: 1,
    orden: 5,
    texto: '¿Notás sangrado o inflamación de encías?',
    tipo: 'multiple',
    opciones: [
      { valor: 'sangrado', etiqueta: 'Sangrado de encías', alerta: null },
      { valor: 'inflamacion', etiqueta: 'Inflamación', alerta: null },
    ],
  }),
  preguntaDe({ codigo: 'protesis', seccion: 2, orden: 0, texto: '¿Usás prótesis removible?' }),
  preguntaDe({
    codigo: 'cepillado',
    seccion: 3,
    orden: 0,
    texto: '¿Cuántas veces por día te cepillás?',
    tipo: 'numero',
    unidad: 'veces',
    minimo: 0,
    maximo: 10,
  }),
  preguntaDe({
    codigo: 'alergias',
    seccion: 4,
    orden: 0,
    texto: '¿Tenés alergia a algún medicamento o material?',
    tipo: 'multiple',
    conDetalle: true,
    opciones: [
      {
        valor: 'penicilina',
        etiqueta: 'Penicilina',
        alerta: {
          tipo: 'alergia',
          texto: 'Alergia a la penicilina',
          gravedad: 'alta',
          grupoAlergia: 'penicilinas',
        },
      },
      {
        valor: 'latex',
        etiqueta: 'Látex',
        alerta: {
          tipo: 'alergia',
          texto: 'Alergia al látex',
          gravedad: 'alta',
          grupoAlergia: null,
        },
      },
    ],
  }),
  preguntaDe({
    codigo: 'anticoagulantes',
    seccion: 4,
    orden: 5,
    texto: '¿Tomás anticoagulantes?',
    conDetalle: true,
    alertaSiSi: {
      tipo: 'condicion',
      texto: 'Toma anticoagulantes',
      gravedad: 'alta',
      grupoAlergia: null,
    },
  }),
  preguntaDe({
    codigo: 'embarazo',
    seccion: 4,
    orden: 10,
    texto: '¿Estás embarazada o en período de lactancia?',
    soloSexo: 'F',
    alertaSiSi: {
      tipo: 'condicion',
      texto: 'Embarazo o lactancia',
      gravedad: 'alta',
      grupoAlergia: null,
    },
  }),
];

/** Huella del catálogo de prueba (la API la calcula del catálogo activo). */
export const HUELLA_CATALOGO = 'huella-catalogo-1';

/** Respuesta de `GET /anamnesis/preguntas` (o del catálogo completo). */
export function catalogoDe(preguntas: Pregunta[] = CATALOGO_PRUEBA, huella = HUELLA_CATALOGO) {
  return { preguntas, huella };
}

/** Alerta de la vigente de Ana, con el detalle aparte (lo ve quien tiene `ficha_clinica:ver`). */
export const ALERTA_MEDICA_PENICILINA = {
  tipo: 'alergia' as const,
  texto: 'Alergia a la penicilina',
  detalle: 'urticaria con amoxicilina' as string | null,
  gravedad: 'alta' as const,
  grupoAlergia: 'penicilinas',
  codigo: 'alergias',
};

/** Versión completa de la anamnesis de Ana (la 2, vigente, con alergia a la penicilina). */
export function anamnesisDe(parcial: Partial<Anamnesis> = {}): Anamnesis {
  return anamnesisSchema.parse({
    id: uuid(801),
    pacienteId: IDS_PACIENTES.ana,
    version: 2,
    fecha: '2026-11-20T13:15:00Z',
    registradaPor: 'Lorena Fretes',
    firmante: { nombre: 'Ana Giménez', ci: '4123456', esTutor: false },
    alertas: 1,
    respuestas: [
      {
        codigo: 'motivo',
        pregunta: '¿Cuál es el motivo de tu consulta?',
        seccion: 1,
        tipo: 'texto',
        texto: 'Control y limpieza',
      },
      {
        codigo: 'protesis',
        pregunta: '¿Usás prótesis removible?',
        seccion: 2,
        tipo: 'si_no',
        si: false,
      },
      {
        codigo: 'cepillado',
        pregunta: '¿Cuántas veces por día te cepillás?',
        seccion: 3,
        tipo: 'numero',
        numero: 2,
        unidad: 'veces',
      },
      {
        codigo: 'alergias',
        pregunta: '¿Tenés alergia a algún medicamento o material?',
        seccion: 4,
        tipo: 'multiple',
        opciones: ['penicilina'],
        etiquetas: ['Penicilina'],
        detalle: 'urticaria con amoxicilina',
      },
    ],
    signosVitales: { presionSistolica: 120, presionDiastolica: 80, pulso: 72, pesoKg: 61.5 },
    alertasMedicas: [ALERTA_MEDICA_PENICILINA],
    firmaUrl: URL_FIRMA,
    esVigente: true,
    ...parcial,
  });
}

/** Resumen de una versión para `GET /pacientes/:id/anamnesis`. */
export function resumenAnamnesisDe(a: Anamnesis) {
  return {
    version: a.version,
    fecha: a.fecha,
    registradaPor: a.registradaPor,
    firmante: { nombre: a.firmante.nombre, esTutor: a.firmante.esTutor },
    alertas: a.alertasMedicas.length,
  };
}

/* ── Agenda y turnos ──────────────────────────────────────────────────────────────────────── */

export const IDS_AGENDA = {
  acosta: uuid(901),
  rojas: uuid(902),
  sillon1: uuid(911),
  sillon2: uuid(912),
  sillonNorte: uuid(913),
  turnoAna: uuid(921),
  turnoLucia: uuid(922),
  turnoMateo: uuid(923),
  turnoNuevo: uuid(929),
  limpieza: uuid(931),
  conducto: uuid(932),
};

/** Día de las pruebas de agenda: martes 1 de diciembre de 2026. */
export const DIA_AGENDA = '2026-12-01';
/** 10:10 de Asunción (UTC−3) ese día. */
export const AHORA_AGENDA = new Date('2026-12-01T13:10:00Z');

export const ACOSTA_AGENDA = {
  id: IDS_AGENDA.acosta,
  nombre: 'Dra. Marta Acosta',
  color: '#2bb5a8',
};
export const ROJAS_AGENDA = { id: IDS_AGENDA.rojas, nombre: 'Dr. Esteban Rojas', color: '#2e9bec' };

export function turnoDe(parcial: Partial<Turno> = {}): Turno {
  return {
    id: IDS_AGENDA.turnoAna,
    sedeId: IDS.sedeCentro,
    paciente: {
      id: IDS_PACIENTES.ana,
      nombre: 'Ana Giménez',
      telefono: '+595981123456',
      conAlerta: false,
    },
    profesional: ACOSTA_AGENDA,
    sillon: { id: IDS_AGENDA.sillon1, nombre: 'Sillón 1' },
    tratamiento: { id: IDS_AGENDA.limpieza, nombre: 'Limpieza dental' },
    // 09:00 a 09:30 de Asunción.
    inicio: '2026-12-01T12:00:00Z',
    fin: '2026-12-01T12:30:00Z',
    duracionMin: 30,
    estado: 'confirmada',
    origen: 'recepcion',
    nota: null,
    cancelacion: null,
    creadoPor: 'Lorena Fretes',
    creadoEn: '2026-11-28T14:00:00Z',
    ...parcial,
  };
}

export function turnoDetalleDe(parcial: Partial<TurnoDetalle> = {}): TurnoDetalle {
  const turno = turnoDe(parcial);
  return {
    ...turno,
    estados: [
      {
        estadoAnterior: null,
        estadoNuevo: 'agendada',
        por: 'Lorena Fretes',
        en: '2026-11-28T14:00:00Z',
        motivo: null,
      },
    ],
    alertas: [],
    ...parcial,
  };
}

/** Lucía, con alerta, reservó online con el Dr. Rojas de 10:00 a 11:00. */
export const TURNO_LUCIA = turnoDe({
  id: IDS_AGENDA.turnoLucia,
  paciente: { id: IDS_PACIENTES.lucia, nombre: 'Lucía Benítez', telefono: null, conAlerta: true },
  profesional: ROJAS_AGENDA,
  sillon: { id: IDS_AGENDA.sillon2, nombre: 'Sillón 2' },
  tratamiento: { id: IDS_AGENDA.conducto, nombre: 'Endodoncia' },
  inicio: '2026-12-01T13:00:00Z',
  fin: '2026-12-01T14:00:00Z',
  duracionMin: 60,
  estado: 'agendada',
  origen: 'online',
});

/** Mateo con la Dra. Acosta de 17:30 a 18:00: pegado al cierre de la sede. */
export const TURNO_MATEO = turnoDe({
  id: IDS_AGENDA.turnoMateo,
  paciente: { id: IDS_PACIENTES.mateo, nombre: 'Mateo Giménez', telefono: null, conAlerta: false },
  tratamiento: null,
  inicio: '2026-12-01T20:30:00Z',
  fin: '2026-12-01T21:00:00Z',
  duracionMin: 30,
  estado: 'agendada',
});

/**
 * Agenda de un día en Centro (08:00 a 18:00, grilla de 30 min): la Dra. Acosta atiende de 8 a 12
 * y de 14 a 18 en el sillón 1; el Dr. Rojas de 9 a 18 en el sillón 2, con un bloqueo de 13 a 14.
 */
export function agendaDe(parcial: Partial<Agenda> = {}): Agenda {
  const dia = parcial.desde ?? DIA_AGENDA;
  return {
    desde: dia,
    hasta: dia,
    horarios: [
      {
        sedeId: IDS.sedeCentro,
        fecha: dia,
        horaInicio: '08:00',
        horaFin: '18:00',
        intervaloMin: 30,
      },
    ],
    profesionales: [
      {
        ...ACOSTA_AGENDA,
        especialidad: 'Odontología general',
        tramos: [
          {
            fecha: dia,
            sedeId: IDS.sedeCentro,
            horaInicio: '08:00',
            horaFin: '12:00',
            sillon: { id: IDS_AGENDA.sillon1, nombre: 'Sillón 1' },
          },
          {
            fecha: dia,
            sedeId: IDS.sedeCentro,
            horaInicio: '14:00',
            horaFin: '18:00',
            sillon: { id: IDS_AGENDA.sillon1, nombre: 'Sillón 1' },
          },
        ],
        bloqueos: [],
      },
      {
        ...ROJAS_AGENDA,
        especialidad: 'Endodoncia',
        tramos: [
          {
            fecha: dia,
            sedeId: IDS.sedeCentro,
            horaInicio: '09:00',
            horaFin: '18:00',
            sillon: { id: IDS_AGENDA.sillon2, nombre: 'Sillón 2' },
          },
        ],
        bloqueos: [{ desde: `${dia}T16:00:00Z`, hasta: `${dia}T17:00:00Z`, motivo: 'Curso' }],
      },
    ],
    turnos: [turnoDe(), TURNO_LUCIA, TURNO_MATEO],
    ...parcial,
  };
}

export function opcionesDe(parcial: Partial<OpcionesAgenda> = {}): OpcionesAgenda {
  return {
    sedes: [
      {
        id: IDS.sedeCentro,
        nombre: 'Centro',
        color: null,
        sillones: [
          { id: IDS_AGENDA.sillon1, nombre: 'Sillón 1' },
          { id: IDS_AGENDA.sillon2, nombre: 'Sillón 2' },
        ],
      },
    ],
    profesionales: [
      { ...ACOSTA_AGENDA, especialidad: 'Odontología general' },
      { ...ROJAS_AGENDA, especialidad: 'Endodoncia' },
    ],
    tratamientos: [
      { id: IDS_AGENDA.limpieza, nombre: 'Limpieza dental', duracionMin: 30 },
      { id: IDS_AGENDA.conducto, nombre: 'Endodoncia', duracionMin: 50 },
    ],
    ...parcial,
  };
}

/**
 * Simula un celular (o no) para `matchMedia`: jsdom no lo trae. Devuelve cómo restaurarlo.
 */
export function simularPantalla(ancho: number) {
  const previo = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (consulta: string) => {
      const max = /max-width:\s*(\d+)px/.exec(consulta);
      const min = /min-width:\s*(\d+)px/.exec(consulta);
      const coincide = (!max || ancho <= Number(max[1])) && (!min || ancho >= Number(min[1]));
      return {
        matches: coincide,
        media: consulta,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      };
    },
  });
  return () => {
    if (previo) Object.defineProperty(window, 'matchMedia', previo);
    else delete (window as { matchMedia?: unknown }).matchMedia;
  };
}

/* ── Odontograma ──────────────────────────────────────────────────────────────────────────── */

let siguienteHallazgo = 9000;
/** Id nuevo para un hallazgo o una entrada (uuid(9000), uuid(9001)…). */
export function idNuevo(): string {
  return uuid(siguienteHallazgo++);
}

/** Hallazgo vigente con los valores por defecto del contrato. */
export function hallazgoDe(parcial: Partial<Hallazgo> & Pick<Hallazgo, 'fdi' | 'tipo'>): Hallazgo {
  return hallazgoSchema.parse({
    id: idNuevo(),
    cara: null,
    claseBlack: null,
    gradoMovilidad: null,
    estado: parcial.tipo === 'ausente' ? null : 'por_realizar',
    nota: null,
    detectadoEn: '2026-11-20T13:00:00Z',
    detectadoPor: 'Dra. Marta Acosta',
    realizadoEn: null,
    realizadoPor: null,
    ...parcial,
  });
}

export function cariesDe(
  fdi: number,
  cara: Hallazgo['cara'],
  claseBlack: Hallazgo['claseBlack'],
  parcial: Partial<Hallazgo> = {},
): Hallazgo {
  return hallazgoDe({ fdi, tipo: 'caries', cara, claseBlack, ...parcial });
}

export function odontogramaDe(parcial: Partial<Odontograma> = {}): Odontograma {
  return odontogramaSchema.parse({
    pacienteId: IDS_PACIENTES.ana,
    hallazgos: [],
    denticion: { sugerida: 'adulto', mixta: false },
    edad: 34,
    ...parcial,
  });
}

export function entradaHistorialDe(
  parcial: Partial<EntradaHistorialDiente> = {},
): EntradaHistorialDiente {
  return entradaHistorialDienteSchema.parse({
    id: idNuevo(),
    fdi: 36,
    fecha: '2026-11-20',
    diagnostico: 'Caries oclusal profunda',
    tratamiento: null,
    nota: null,
    profesional: { id: IDS_AGENDA.acosta, nombre: 'Dra. Marta Acosta' },
    turnoId: null,
    registradaPor: 'Dra. Marta Acosta',
    registradaEn: '2026-11-20T13:30:00Z',
    anulacion: null,
    ...parcial,
  });
}

/** Lo que devuelve `aplicar` de la API falsa: el resultado, un 409 (con su diente) o un 400. */
export type AplicadoOdontograma =
  | { tipo: 'ok'; resultado: ResultadoCambioOdontograma }
  | { tipo: 'conflicto'; fdi: number }
  | { tipo: 'invalido'; campo: string; mensaje: string };

/**
 * API falsa del odontograma con las reglas del contrato: cierra y abre hallazgos en un diente
 * (todo o nada) y responde los vigentes con los ids abiertos; 409 con `actual` si un id de
 * `cerrar` ya no está vigente o si lo que queda choca (una caries por cara, uno de cada otro tipo,
 * «ausente» sin caries/extracción/periodontal, extracción sin caries, clase de Black válida);
 * `reabre` exige un hallazgo cerrado de ese diente igual al que se abre y copia quién y cuándo.
 * El cambio de estado responde 409 con `actual` si el hallazgo ya no está vigente. `vigentes` se
 * puede tocar desde la prueba (otra persona marcando en el medio).
 */
export function servidorOdontograma(inicial: Hallazgo[] = []) {
  const estado = { vigentes: [...inicial], cerrados: [] as Hallazgo[] };
  const delDiente = (fdi: number) => estado.vigentes.filter((h) => h.fdi === fdi);
  const clave = (h: Pick<Hallazgo, 'tipo' | 'cara'>) =>
    h.tipo === 'caries' ? `caries:${h.cara ?? ''}` : h.tipo;
  const conflicto = (fdi: number) => ({
    estado: 409,
    cuerpo: {
      codigo: 'conflicto',
      mensaje: 'Otra persona cambió este diente. Revisá lo que quedó guardado.',
      actual: { fdi, hallazgos: delDiente(fdi) },
    },
  });
  /** Aplica un cambio como la API: valida, cierra y abre, todo o nada. */
  function aplicar(cuerpo: unknown): AplicadoOdontograma {
    const c = cambioOdontogramaSchema.parse(cuerpo);
    const vig = delDiente(c.fdi);
    if (!c.cerrar.every((id) => vig.some((h) => h.id === id)))
      return { tipo: 'conflicto', fdi: c.fdi };
    const quedan = vig.filter((h) => !c.cerrar.includes(h.id));
    const cerradosAhora = vig.filter((h) => c.cerrar.includes(h.id));
    const nuevos: Hallazgo[] = [];
    for (const [i, n] of c.agregar.entries()) {
      const { reabre, ...datos } = n;
      if (!reabre) {
        nuevos.push(hallazgoDe({ ...datos, fdi: c.fdi }));
        continue;
      }
      const viejo = [...estado.cerrados, ...cerradosAhora].find((h) => h.id === reabre);
      const igual =
        viejo &&
        viejo.fdi === c.fdi &&
        viejo.tipo === n.tipo &&
        viejo.cara === n.cara &&
        viejo.claseBlack === n.claseBlack &&
        viejo.gradoMovilidad === n.gradoMovilidad;
      if (!igual)
        return {
          tipo: 'invalido',
          campo: `agregar.${i}.reabre`,
          mensaje: 'Solo se reabre un hallazgo cerrado igual, del mismo diente.',
        };
      nuevos.push(
        hallazgoDe({
          ...datos,
          fdi: c.fdi,
          detectadoEn: viejo.detectadoEn,
          detectadoPor: viejo.detectadoPor,
          realizadoEn: viejo.realizadoEn,
          realizadoPor: viejo.realizadoPor,
        }),
      );
    }
    const finales = [...quedan, ...nuevos];
    const claves = finales.map(clave);
    if (new Set(claves).size !== claves.length) return { tipo: 'conflicto', fdi: c.fdi };
    const hay = (...tipos: string[]) => finales.some((h) => tipos.includes(h.tipo));
    if (hay('ausente') && hay('caries', 'extraccion_indicada', 'periodontal'))
      return { tipo: 'conflicto', fdi: c.fdi };
    if (hay('extraccion_indicada') && hay('caries')) return { tipo: 'conflicto', fdi: c.fdi };
    for (const h of nuevos)
      if (h.tipo === 'caries' && h.cara && h.claseBlack)
        if (motivoClaseInvalida(c.fdi, h.cara, h.claseBlack))
          return { tipo: 'conflicto', fdi: c.fdi };
    estado.cerrados.push(...cerradosAhora);
    estado.vigentes = [...estado.vigentes.filter((h) => h.fdi !== c.fdi), ...finales];
    return {
      tipo: 'ok',
      resultado: { fdi: c.fdi, hallazgos: finales, abiertos: nuevos.map((h) => h.id) },
    };
  }
  /** Cambio de estado como la API: 409 con `actual` si el hallazgo ya no está vigente. */
  function cambiarEstado(id: string, nuevoEstado: Hallazgo['estado']) {
    const h = estado.vigentes.find((x) => x.id === id);
    if (!h) {
      const cerrado = estado.cerrados.find((x) => x.id === id);
      return cerrado
        ? conflicto(cerrado.fdi)
        : { estado: 404, cuerpo: { codigo: 'no_encontrado', mensaje: 'No está.' } };
    }
    if (h.tipo === 'ausente')
      return {
        estado: 400,
        cuerpo: { codigo: 'datos_invalidos', mensaje: 'El diente ausente no lleva estado.' },
      };
    const nuevo = { ...h, estado: nuevoEstado };
    estado.vigentes = estado.vigentes.map((x) => (x.id === id ? nuevo : x));
    return { cuerpo: nuevo };
  }
  const rutas = {
    'GET /pacientes/:id/odontograma': () => ({
      cuerpo: odontogramaDe({ hallazgos: estado.vigentes }),
    }),
    'POST /pacientes/:id/odontograma/cambios': ({ cuerpo }: { cuerpo: unknown }) => {
      const r = aplicar(cuerpo);
      if (r.tipo === 'ok') return { cuerpo: r.resultado };
      if (r.tipo === 'conflicto') return conflicto(r.fdi);
      return {
        estado: 400,
        cuerpo: {
          codigo: 'datos_invalidos',
          mensaje: r.mensaje,
          detalles: [{ campo: r.campo, mensaje: r.mensaje }],
        },
      };
    },
    'PATCH /hallazgos/:id/estado': ({ url, cuerpo }: { url: URL; cuerpo: unknown }) =>
      cambiarEstado(
        url.pathname.split('/').at(-2) ?? '',
        (cuerpo as { estado: Hallazgo['estado'] }).estado,
      ),
  };
  return { estado, rutas, aplicar, cambiarEstado, conflicto };
}
