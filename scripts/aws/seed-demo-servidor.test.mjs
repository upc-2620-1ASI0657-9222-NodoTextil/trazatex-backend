// node --test scripts/aws/seed-demo-servidor.test.mjs   (sin dependencias ni servicios reales)
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  almacenAleatorio, buscarEmpresa, correoBloqueado, correosExpuestos, crearRedactor, cuentas, dentroDeRepositorio, ejecutar,
  estadoInvitacion, leerArgumentos, lotesFaltantes, maquinasFaltantes, normalizarBaseUrl, problemaContrasena, rucValido,
  validarConfiguracion,
} from './seed-demo-servidor.mjs';

const ejemplo = () => JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'seed-demo-servidor.ejemplo.json'), 'utf8'));
const temporal = mkdtempSync(join(tmpdir(), 'seed-servidor-'));
after(() => rmSync(temporal, { recursive: true, force: true }));
const rutaConfig = join(temporal, 'config.json');
writeFileSync(rutaConfig, JSON.stringify(ejemplo()));

const CLAVE_DUENO = 'clave-del-dueno-ficticia';
const CLAVE_DEMO = 'clave-demo-ficticia';

describe('configuración', () => {
  const con = (cambiar) => { const raw = ejemplo(); cambiar(raw); return validarConfiguracion(raw).errores.join('\n'); };

  it('el ejemplo es válido: 3 empresas, 9 cuentas bloqueadas y 5 lotes', () => {
    const { config, errores } = validarConfiguracion(ejemplo());
    assert.deepEqual(errores, []);
    assert.equal(cuentas(config).length, 9);
    assert.equal(config.lotes.length, 5);
    assert.deepEqual(correosExpuestos(config, 'upc.pe'), []);
  });
  it('rechaza correos repetidos o mal formados, sin distinguir mayúsculas', () => {
    assert.match(con((r) => { r.empresas[1].administrador.correo = r.empresas[0].administrador.correo.toUpperCase(); }), /repetido/);
    assert.match(con((r) => { r.empresas[0].operarios[0].correo = 'sin-arroba.upc.pe'; }), /formato/);
    assert.match(con((r) => { r.empresas[0].operarios[0].correo = r.duenoLicencia.correo; }), /repetido/);
  });
  it('rechaza composiciones que no suman 100, kilos menores que 0,1 y cantidades distintas de las pedidas', () => {
    assert.match(con((r) => { r.lotes[2].composicion[0].porcentaje = 69; }), /sumar exactamente 100/);
    assert.match(con((r) => { r.lotes[0].kilos = 0.05; }), /kilos/);
    assert.match(con((r) => { r.lotes[0].kilos = '500'; }), /kilos/);
    assert.match(con((r) => { r.lotes.pop(); }), /lotes: debe tener 5/);
    assert.match(con((r) => { r.empresas[2].operarios.pop(); }), /operarios: debe tener 2/);
    assert.match(con((r) => { r.empresas[0].ruc = '20000000002'; }), /RUC/);
  });
  it('no admite contraseñas ni campos desconocidos en el archivo', () => {
    assert.match(con((r) => { r.empresas[0].administrador.password = 'x'; }), /no admite contraseñas/);
    assert.match(con((r) => { r.contrasenaDemo = 'x'; }), /no admite contraseñas/);
    assert.match(con((r) => { r.lotes[0].color = 'azul'; }), /campo desconocido/);
  });
  it('exige https salvo en el equipo local y quita el sufijo /api', () => {
    assert.equal(normalizarBaseUrl('https://d3v4e27uzf6rpl.cloudfront.net/api/'), 'https://d3v4e27uzf6rpl.cloudfront.net');
    assert.equal(normalizarBaseUrl('http://127.0.0.1:14200'), 'http://127.0.0.1:14200');
    assert.throws(() => normalizarBaseUrl('http://d3v4e27uzf6rpl.cloudfront.net'), /https/);
    assert.throws(() => normalizarBaseUrl('https://a:b@servidor.pe'), /usuario/);
  });
  it('aplica la política de contraseñas del backend y valida el RUC', () => {
    assert.match(problemaContrasena('corta', 'corta'), /8/);
    assert.match(problemaContrasena('ñ'.repeat(37), 'ñ'.repeat(37)), /72/);
    assert.match(problemaContrasena('suficiente1', 'suficiente2'), /confirmación/);
    assert.equal(problemaContrasena('suficiente1', 'suficiente1'), null);
    assert.equal(rucValido('20133530003'), true);
    assert.equal(rucValido('30133530003'), false);
  });
});

describe('dominios bloqueados (como RecipientPolicy)', () => {
  it('compara el dominio exacto y trata los reservados como bloqueados', () => {
    assert.equal(correoBloqueado('A@UPC.PE', ' otro.com, upc.pe '), true);
    assert.equal(correoBloqueado('a@alumnos.upc.pe', 'upc.pe'), false);
    assert.equal(correoBloqueado('a@upc.pe', ''), false);
    assert.equal(correoBloqueado('a@upc.pe', undefined), false);
    for (const correo of ['a@example.com', 'a@x.example.org', 'a@equipo.test', 'a@pc.localhost']) assert.equal(correoBloqueado(correo, ''), true, correo);
  });
});

describe('idempotencia', () => {
  const empresa = { nombre: 'Hilandería Pima', ruc: '20000000001' };
  const registrada = { id: '1', businessName: 'hilandería pima', ruc: '20000000001' };
  it('reconoce la empresa por RUC y nombre y no adivina ante un cruce', () => {
    assert.equal(buscarEmpresa([registrada], empresa), registrada);
    assert.equal(buscarEmpresa([], empresa), null);
    assert.throws(() => buscarEmpresa([{ ...registrada, businessName: 'Otra' }], empresa), /RUC/);
    assert.throws(() => buscarEmpresa([{ ...registrada, ruc: '20000000028' }], empresa), /otro RUC/);
  });
  it('prefiere la invitación aceptada a la pendiente y distingue la caducada', () => {
    const inv = (status) => ({ email: 'A@upc.pe', status });
    assert.equal(estadoInvitacion([inv('EXPIRED'), inv('PENDING'), inv('ACCEPTED')], 'a@upc.pe').estado, 'ACCEPTED');
    assert.equal(estadoInvitacion([inv('EXPIRED'), inv('PENDING')], 'a@upc.pe').estado, 'PENDING');
    assert.equal(estadoInvitacion([inv('EXPIRED')], 'a@upc.pe').estado, 'CADUCADA');
    assert.equal(estadoInvitacion([], 'a@upc.pe').estado, 'NINGUNA');
  });
  it('solo crea las máquinas y lotes que faltan', () => {
    const pedidas = [{ codigo: 'HIL-01', nombre: 'Continua' }, { codigo: 'HIL-02', nombre: 'Carda' }, { codigo: 'HIL-03', nombre: 'Mechera' }];
    assert.deepEqual(maquinasFaltantes([{ internalCode: 'hil-01', name: 'x' }, { internalCode: 'z', name: 'CARDA' }], pedidas), [pedidas[2]]);
    assert.deepEqual(lotesFaltantes(['lote a'], [{ nombre: 'Lote A' }, { nombre: 'Lote B' }]), [{ nombre: 'Lote B' }]);
  });
});

describe('secretos y argumentos', () => {
  it('redacta contraseñas registradas, cabeceras, JWT y tokens de invitación', () => {
    const redactar = crearRedactor();
    redactar.registrar('mi-secreto-123');
    const sucio = 'falló mi-secreto-123 Authorization: Bearer abc.def {"password":"otra"} eyJhbGci.eyJzdWI.firma POST /invitations/AbCdEfGhIjKlMnOpQrStUvWx/accept';
    const limpio = redactar(sucio);
    for (const secreto of ['mi-secreto-123', 'abc.def', '"otra"', 'eyJhbGci', 'AbCdEfGhIjKlMnOpQrStUvWx']) assert.ok(!limpio.includes(secreto), secreto);
    assert.match(limpio, /\/invitations\/\[oculto\]\/accept/);
    assert.equal(redactar('/invitations/operators'), '/invitations/operators');
  });
  it('exige confirmación para escribir y no repite un argumento desconocido', () => {
    assert.throws(() => leerArgumentos(['cargar', '--config', 'x']), /--confirmo-produccion/);
    assert.equal(leerArgumentos(['estado', '--config', 'x']).comando, 'estado');
    assert.throws(() => leerArgumentos(['cargar', '--config', 'x', '--confirmo-produccion', '--contrasenas-aleatorias']), /--salida-credenciales/);
    assert.throws(() => leerArgumentos(['estado', '--config', 'x', 'una-clave-pegada']), (e) => !e.message.includes('una-clave-pegada'));
    assert.deepEqual(leerArgumentos(['estado', '--config', 'x', '--compose', 'a.yaml,b.yaml']).compose, ['a.yaml', 'b.yaml']);
  });
  it('no escribe credenciales dentro de un repositorio y guarda el archivo con permisos 600', () => {
    const repo = join(temporal, 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    assert.equal(dentroDeRepositorio(join(repo, 'nuevo', 'claves.json')), true);
    assert.throws(() => almacenAleatorio(join(repo, 'claves.json'), crearRedactor()), /fuera del repositorio/);
    const ruta = join(temporal, 'privado', 'credenciales.json');
    const primera = almacenAleatorio(ruta, crearRedactor()).crear('a@upc.pe');
    assert.equal(statSync(ruta).mode & 0o777, 0o600);
    assert.equal(almacenAleatorio(ruta, crearRedactor()).de('a@upc.pe'), primera);
    assert.throws(() => almacenAleatorio(ruta, crearRedactor()).de('b@upc.pe'), /no tiene la contraseña/);
  });
});

// ---------------------------------------------------------------- flujo completo contra un servidor simulado

function servidorSimulado({ bloqueados = 'upc.pe', fallar } = {}) {
  const db = { users: new Map(), passwords: new Map(), invitations: [], companies: [], machines: [], batches: [], mails: new Map(),
    peticiones: [], loginsFallidos: 0, comandos: [] };
  const alta = (email, rol, companyId, password, firstName = 'Dueño') => {
    const user = { id: randomUUID(), email, role: rol, companyId, status: 'ACTIVE', firstName, lastName: 'X' };
    db.users.set(email, user);
    db.passwords.set(email, password);
    return user;
  };
  alta(ejemplo().duenoLicencia.correo, 'LICENSE_OWNER', null, CLAVE_DUENO);
  const invitar = (email, role, companyId, issuedBy) => {
    db.invitations.push({ id: randomUUID(), email, role, companyId, issuedBy, status: 'PENDING', token: 'tok' + randomUUID().replaceAll('-', '') });
    db.mails.set(email, 'UNDELIVERABLE');
  };
  const responder = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
  const pagina = (items) => responder(200, { items, totalPages: 1 });
  const sinSincronizar = new Set();

  const fetchFn = async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace(/^\/api/, '');
    const method = options.method;
    const body = options.body ? JSON.parse(options.body) : null;
    db.peticiones.push(method + ' ' + path);
    const forzado = fallar?.(method, path, db);
    if (forzado) return responder(forzado[0], forzado[1]);
    if (path === '/auth/login') {
      if (db.passwords.get(body.email) !== body.password) { db.loginsFallidos++; return responder(401, { code: 'INVALID_CREDENTIALS' }); }
      return responder(200, { token: 'sesion:' + body.email, user: db.users.get(body.email) });
    }
    const accept = /^\/invitations\/([^/]+)\/accept$/.exec(path);
    if (accept) {
      const invitacion = db.invitations.find((i) => i.token === accept[1]);
      invitacion.status = 'ACCEPTED';
      alta(invitacion.email, invitacion.role, invitacion.companyId, body.password, body.firstName);
      return responder(201, {});
    }
    const yo = db.users.get(options.headers.Authorization.replace('Bearer sesion:', ''));
    const propias = (lista) => lista.filter((x) => x.companyId === yo.companyId);
    if (path === '/license') return responder(200, { maxCompanies: 10, maxUsersPerCompany: 20, companiesUsed: db.companies.length });
    if (path === '/companies' && method === 'GET') return responder(200, db.companies);
    if (path === '/companies') {
      const company = { id: randomUUID(), ruc: body.ruc, businessName: body.businessName };
      db.companies.push(company);
      sinSincronizar.add(company.id);
      invitar(body.adminEmail, 'COMPANY_ADMIN', company.id, yo.id);
      return responder(201, { company });
    }
    if (path === '/invitations') return pagina(db.invitations.filter((i) => i.issuedBy === yo.id).map(({ token, ...visible }) => visible));
    if (path === '/invitations/operators') { invitar(body.email, 'OPERATOR', yo.companyId, yo.id); return responder(201, {}); }
    if (path === '/users') return responder(200, propias([...db.users.values()]));
    if (path === '/machines' && method === 'GET') {
      // La primera consulta de cada empresa llega antes de que producción la conozca.
      if (sinSincronizar.delete(yo.companyId)) return responder(409, { code: 'COMPANY_UNKNOWN', message: 'aún no sincronizada' });
      return responder(200, propias(db.machines));
    }
    if (path === '/machines') { db.machines.push({ ...body, companyId: yo.companyId, status: 'ACTIVE' }); return responder(201, {}); }
    if (path === '/batches' && method === 'GET') return pagina(propias(db.batches));
    if (path === '/batches') { db.batches.push({ ...body, companyId: yo.companyId, phase: 'AVAILABLE' }); return responder(201, {}); }
    if (path === '/transfers' && searchParams.get('direction') === 'OUTGOING') return pagina(db.envios?.filter((e) => e.origen === yo.companyId) ?? []);
    if (path.startsWith('/transfers/') && path !== '/transfers/recipients') return responder(200, db.envios.find((e) => e.id === path.split('/')[2]));
    if (path === '/transfers/recipients') return pagina(db.companies.filter((c) => c.id !== yo.companyId));
    return responder(404, { code: 'NOT_FOUND' });
  };

  const compose = async (args, input) => {
    db.comandos.push({ args, input });
    const service = args.find((a) => ['postgres', 'notification', 'organization'].includes(a));
    const script = args[args.indexOf('-c') + 1];
    if (service === 'notification') return script.includes('BLOCKED') ? bloqueados : 'si\n';
    if (service === 'organization') return 'si\n';
    if (script === 'true') return '';
    const valor = args.at(-1);
    if (args.at(-2) === 'orgaccess_db') return (db.invitations.find((i) => i.email === valor && i.status === 'PENDING')?.token ?? '') + '\n';
    return valor.split(',').filter((c) => db.mails.has(c)).map((c) => c + '|' + db.mails.get(c)).join('\n') + '\n';
  };
  return { db, fetchFn, compose };
}

async function correr(servidor, { comando = 'cargar', extra = [], respuestas = ['S'], ocultas = [CLAVE_DEMO, CLAVE_DEMO] } = {}) {
  const salida = [];
  const preguntas = [...respuestas];
  const claves = [...ocultas];
  let reloj = 0;
  const codigo = await ejecutar(
    [comando, '--config', rutaConfig, ...(comando === 'cargar' ? ['--confirmo-produccion'] : []), ...extra],
    {
      env: { TRAZATEX_OWNER_PASSWORD: CLAVE_DUENO },
      fetchFn: servidor.fetchFn, compose: servidor.compose,
      dormir: async (ms) => { reloj += ms; }, ahora: () => reloj,
      consola: { log: (t) => salida.push(t), preguntar: async () => preguntas.shift() ?? '', preguntarOculta: async () => claves.shift() ?? '' },
    },
  );
  return { codigo, salida: salida.join('\n') };
}

const contar = (db) => [db.companies.length, db.users.size - 1, db.machines.length, db.batches.length];
const escrituras = (db) => db.peticiones.filter((p) => !p.startsWith('GET') && p !== 'POST /auth/login');

describe('flujo de carga (servidor simulado)', () => {
  it('crea 3 empresas, 9 usuarios, 6 máquinas y 5 lotes solo en la primera, sin imprimir secretos', async () => {
    const servidor = servidorSimulado();
    const { codigo, salida } = await correr(servidor);
    assert.equal(codigo, 0, salida);
    assert.deepEqual(contar(servidor.db), [3, 9, 6, 5]);
    assert.ok(servidor.db.batches.every((b) => b.companyId === servidor.db.companies[0].id));
    assert.match(salida, /UNDELIVERABLE=9/);
    for (const secreto of [CLAVE_DEMO, CLAVE_DUENO, 'sesion:', ...servidor.db.invitations.map((i) => i.token)])
      assert.ok(!salida.includes(secreto), 'la salida contiene un secreto');
    assert.ok(!escrituras(servidor.db).some((p) => /transfers|transformations|quality|split/.test(p)));
    // El correo viaja como variable de psql, nunca dentro del SQL, y la sesión es de solo lectura.
    const sql = servidor.db.comandos.filter((c) => c.args.includes('postgres') && c.input);
    assert.ok(sql.length > 0);
    for (const c of sql) {
      assert.match(c.input, /^SELECT /);
      assert.ok(!c.input.includes('@upc.pe'));
      assert.ok(c.args.includes('PGOPTIONS=-c default_transaction_read_only=on'));
    }
  });

  it('repetir la carga no escribe nada ni duplica', async () => {
    const servidor = servidorSimulado();
    await correr(servidor);
    const antes = escrituras(servidor.db).length;
    const { codigo, salida } = await correr(servidor);
    assert.equal(codigo, 0, salida);
    assert.equal(escrituras(servidor.db).length, antes);
    assert.deepEqual(contar(servidor.db), [3, 9, 6, 5]);
    assert.match(salida, /Lote ya existente/);
  });

  it('se reanuda tras una interrupción a mitad sin duplicar', async () => {
    let cortar = true;
    const servidor = servidorSimulado({
      fallar: (method, path, db) => cortar && method === 'POST' && path === '/invitations/operators' && db.users.size > 5 ? [500, { code: 'CORTE' }] : null,
    });
    const primera = await correr(servidor);
    assert.equal(primera.codigo, 1);
    cortar = false;
    const segunda = await correr(servidor);
    assert.equal(segunda.codigo, 0, segunda.salida);
    assert.deepEqual(contar(servidor.db), [3, 9, 6, 5]);
    assert.equal(servidor.db.invitations.length, 9);
  });

  it('no vuelve a crear un lote que ya salió en una transferencia', async () => {
    const servidor = servidorSimulado();
    await correr(servidor);
    const [lote] = servidor.db.batches.splice(0, 1);
    servidor.db.envios = [{ id: 'e1', origen: lote.companyId, batches: [{ name: lote.name }] }];
    const { codigo } = await correr(servidor);
    assert.equal(codigo, 0);
    assert.equal(servidor.db.batches.length, 4);
  });

  it('se detiene antes de crear nada si algún correo no está bloqueado', async () => {
    const servidor = servidorSimulado({ bloqueados: 'otro.pe' });
    const { codigo, salida } = await correr(servidor);
    assert.equal(codigo, 1);
    assert.match(salida, /correos reales/);
    assert.deepEqual(servidor.db.peticiones, []);
    const forzado = await correr(servidorSimulado({ bloqueados: '' }), { extra: ['--permitir-envio-real'] });
    assert.equal(forzado.codigo, 0, forzado.salida);
  });

  it('ante un 401 se detiene con un solo intento', async () => {
    const servidor = servidorSimulado();
    await correr(servidor);
    const antes = servidor.db.peticiones.length;
    const { codigo, salida } = await correr(servidor, { ocultas: ['clave-equivocada', 'clave-equivocada'] });
    assert.equal(codigo, 1);
    assert.match(salida, /DETENIDO/);
    assert.equal(servidor.db.loginsFallidos, 1);
    assert.equal(servidor.db.peticiones.slice(antes).at(-1), 'POST /auth/login');
    assert.ok(!salida.includes('clave-equivocada'));
  });

  it('espera y reintenta ante un 429', async () => {
    let veces = 0;
    const servidor = servidorSimulado({ fallar: (method, path) => path === '/license' && veces++ === 0 ? [429, {}] : null });
    assert.equal((await correr(servidor)).codigo, 0);
  });

  it('sin la respuesta «S» no hace ninguna petición', async () => {
    const servidor = servidorSimulado();
    const { codigo } = await correr(servidor, { respuestas: ['n'] });
    assert.equal(codigo, 1);
    assert.deepEqual([servidor.db.peticiones, servidor.db.comandos], [[], []]);
  });

  it('con contraseñas aleatorias guarda una por cuenta, no las imprime y se reanuda con el archivo', async () => {
    const servidor = servidorSimulado();
    const ruta = join(temporal, 'aleatorias', 'credenciales.json');
    const extra = ['--contrasenas-aleatorias', '--salida-credenciales', ruta];
    const primera = await correr(servidor, { extra, ocultas: [] });
    assert.equal(primera.codigo, 0, primera.salida);
    const guardadas = Object.values(JSON.parse(readFileSync(ruta, 'utf8')));
    assert.equal(new Set(guardadas).size, 9);
    assert.equal(statSync(ruta).mode & 0o777, 0o600);
    assert.ok(guardadas.every((clave) => !primera.salida.includes(clave)));
    assert.equal((await correr(servidor, { extra, ocultas: [] })).codigo, 0);
    const sinArchivo = await correr(servidor, { extra: ['--contrasenas-aleatorias', '--salida-credenciales', join(temporal, 'otro.json')], ocultas: [] });
    assert.equal(sinArchivo.codigo, 1);
    assert.equal(servidor.db.loginsFallidos, 0);
  });

  it('«estado» no escribe y permite omitir el detalle', async () => {
    const servidor = servidorSimulado();
    await correr(servidor);
    const antes = escrituras(servidor.db).length;
    const completo = await correr(servidor, { comando: 'estado', respuestas: [], ocultas: [CLAVE_DEMO] });
    assert.equal(completo.codigo, 0, completo.salida);
    assert.match(completo.salida, /HIL-01/);
    const breve = await correr(servidor, { comando: 'estado', respuestas: [], ocultas: [''] });
    assert.equal(breve.codigo, 0);
    assert.doesNotMatch(breve.salida, /HIL-01/);
    assert.equal(escrituras(servidor.db).length, antes);
  });
});
