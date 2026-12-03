#!/usr/bin/env node
// Carga mínima de la demo en el servidor, por la API del gateway (como el frontend).
// Uso, formato de la configuración y reanudación: scripts/aws/README-seed-servidor.md
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Fallo esperado: se muestra su mensaje, sin traza. */
export class Aviso extends Error {}

export class ErrorApi extends Aviso {
  constructor(method, path, status, code, detail) {
    super(`${method} ${path}: ${status ? 'HTTP ' + status : 'sin respuesta'}${code ? ' ' + code : ''}${detail ? ' — ' + detail : ''}`);
    this.status = status;
    this.code = code;
  }
}

const ACTIVIDADES = ['SPINNING', 'WEAVING', 'DYEING', 'FINISHING', 'CUTTING', 'SEWING', 'BRAND'];
const CORREO = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Copia de notification/.../RecipientPolicy: dominios reservados que nunca reciben correo.
const RESERVADOS = /((@|\.)example\.(com|org|net)$|\.(test|example|invalid|localhost)$)/;
const PAUSA_MS = 600; // como mucho 100 peticiones por minuto: el gateway admite 120 por usuario
const ESPERA_SEGUNDOS = 60;

// ---------------------------------------------------------------- funciones puras

export function rucValido(ruc) {
  if (typeof ruc !== 'string' || !/^(10|15|16|17|20)\d{9}$/.test(ruc)) return false;
  const suma = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2].reduce((total, peso, i) => total + peso * Number(ruc[i]), 0);
  return (11 - (suma % 11)) % 10 === Number(ruc[10]);
}

/** Devuelve el motivo por el que el backend rechazaría la contraseña, o null (PasswordPolicy). */
export function problemaContrasena(password, confirmacion) {
  if ([...password].length < 8) return 'debe tener al menos 8 caracteres';
  if (Buffer.byteLength(password, 'utf8') > 72) return 'es demasiado larga (máximo 72 bytes)';
  if (password !== confirmacion) return 'la confirmación no coincide';
  return null;
}

export function normalizarBaseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Aviso('baseUrl no es una URL válida.'); }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    throw new Aviso('baseUrl debe usar https (http solo en 127.0.0.1 o localhost): las contraseñas viajan en la petición.');
  if (url.username || url.password || url.search || url.hash) throw new Aviso('baseUrl no admite usuario, consulta ni fragmento.');
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
}

export function validarConfiguracion(raw) {
  const errores = [];
  const objeto = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const campos = (value, donde, permitidos) => {
    if (!objeto(value)) { errores.push(`${donde}: falta o no es un objeto`); return {}; }
    for (const clave of Object.keys(value)) {
      if (/contrase|password|token|secret/i.test(clave)) errores.push(`${donde}.${clave}: la configuración no admite contraseñas ni tokens`);
      else if (!permitidos.includes(clave)) errores.push(`${donde}.${clave}: campo desconocido`);
    }
    return value;
  };
  const texto = (value, donde, max) => {
    const limpio = typeof value === 'string' ? value.trim() : '';
    if (!limpio) errores.push(`${donde}: es obligatorio`);
    else if (limpio.length > max) errores.push(`${donde}: admite como máximo ${max} caracteres`);
    return limpio;
  };
  const lista = (value, donde, cantidad) => {
    if (Array.isArray(value) && (cantidad === null ? value.length > 0 : value.length === cantidad)) return value;
    errores.push(`${donde}: debe tener ${cantidad ?? 'al menos 1'} elemento(s)`);
    return [];
  };
  const correos = new Set();
  const correo = (value, donde) => {
    const limpio = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!CORREO.test(limpio) || limpio.length > 254 || limpio.includes(',')) errores.push(`${donde}: el correo no tiene un formato que el sistema acepte`);
    else if (correos.has(limpio)) errores.push(`${donde}: el correo ${limpio} está repetido`);
    correos.add(limpio);
    return limpio;
  };
  const unicos = (valores, donde) => {
    const vistos = new Set();
    for (const valor of valores.map((v) => v.toLowerCase())) {
      if (valor && vistos.has(valor)) errores.push(`${donde}: «${valor}» está repetido`);
      vistos.add(valor);
    }
  };
  const persona = (value, donde, extra = []) => {
    const p = campos(value, donde, ['nombres', 'apellidos', 'correo', ...extra]);
    return { nombres: texto(p.nombres, donde + '.nombres', 100), apellidos: texto(p.apellidos, donde + '.apellidos', 100),
      correo: correo(p.correo, donde + '.correo'),
      ...(extra.includes('puesto') ? { puesto: texto(p.puesto ?? 'Producción', donde + '.puesto', 100) } : {}) };
  };

  const root = campos(raw, 'config', ['baseUrl', 'duenoLicencia', 'empresas', 'lotes']);
  let baseUrl = '';
  try { baseUrl = normalizarBaseUrl(root.baseUrl); } catch (error) { errores.push(error.message); }
  const dueno = { correo: correo(campos(root.duenoLicencia, 'duenoLicencia', ['correo']).correo, 'duenoLicencia.correo') };

  const empresas = lista(root.empresas, 'empresas', 3).map((value, i) => {
    const donde = `empresas[${i}]`;
    const e = campos(value, donde, ['nombre', 'ruc', 'actividades', 'administrador', 'operarios', 'maquinas']);
    const actividades = lista(e.actividades, donde + '.actividades', null);
    if (actividades.some((a) => !ACTIVIDADES.includes(a))) errores.push(`${donde}.actividades: usa ${ACTIVIDADES.join(', ')}`);
    if (!rucValido(e.ruc)) errores.push(`${donde}.ruc: no es un RUC válido (11 dígitos con dígito verificador)`);
    const maquinas = lista(e.maquinas, donde + '.maquinas', 2).map((m, j) => {
      const d = `${donde}.maquinas[${j}]`;
      const maquina = campos(m, d, ['codigo', 'nombre', 'tipo']);
      return { codigo: texto(maquina.codigo, d + '.codigo', 50), nombre: texto(maquina.nombre, d + '.nombre', 150), tipo: texto(maquina.tipo, d + '.tipo', 100) };
    });
    unicos(maquinas.map((m) => m.codigo), donde + '.maquinas.codigo');
    unicos(maquinas.map((m) => m.nombre), donde + '.maquinas.nombre');
    return {
      nombre: texto(e.nombre, donde + '.nombre', 200), ruc: e.ruc, actividades,
      administrador: persona(e.administrador, donde + '.administrador'),
      operarios: lista(e.operarios, donde + '.operarios', 2).map((p, j) => persona(p, `${donde}.operarios[${j}]`, ['puesto'])),
      maquinas,
    };
  });
  unicos(empresas.map((e) => e.nombre), 'empresas.nombre');
  unicos(empresas.map((e) => String(e.ruc ?? '')), 'empresas.ruc');

  const lotes = lista(root.lotes, 'lotes', 5).map((value, i) => {
    const donde = `lotes[${i}]`;
    const l = campos(value, donde, ['nombre', 'material', 'kilos', 'origen', 'proveedor', 'caracteristicas', 'composicion']);
    const gramos = Math.round(Number(l.kilos) * 1000);
    if (typeof l.kilos !== 'number' || !(l.kilos >= 0.1) || l.kilos > 999999999.999 || Math.abs(l.kilos * 1000 - gramos) > 1e-6)
      errores.push(`${donde}.kilos: número de 0.1 en adelante, con 3 decimales como máximo`);
    let centesimas = 0;
    const composicion = lista(l.composicion, donde + '.composicion', null).map((c, j) => {
      const d = `${donde}.composicion[${j}]`;
      const componente = campos(c, d, ['nombre', 'porcentaje']);
      const valor = Number(componente.porcentaje);
      if (typeof componente.porcentaje !== 'number' || !(valor > 0 && valor <= 100) || Math.abs(valor * 100 - Math.round(valor * 100)) > 1e-6)
        errores.push(`${d}.porcentaje: número mayor que 0 y hasta 100, con 2 decimales como máximo`);
      centesimas += Math.round(valor * 100);
      return { nombre: texto(componente.nombre, d + '.nombre', 80), porcentaje: valor };
    });
    unicos(composicion.map((c) => c.nombre), donde + '.composicion');
    if (composicion.length && centesimas !== 10000) errores.push(`${donde}.composicion: debe sumar exactamente 100 %`);
    return {
      nombre: texto(l.nombre, donde + '.nombre', 200), material: texto(l.material, donde + '.material', 100), kilos: l.kilos,
      origen: texto(l.origen, donde + '.origen', 200), proveedor: texto(l.proveedor, donde + '.proveedor', 200),
      caracteristicas: texto(l.caracteristicas, donde + '.caracteristicas', 1000), composicion,
    };
  });
  unicos(lotes.map((l) => l.nombre), 'lotes.nombre');

  return { config: { baseUrl, dueno, empresas, lotes }, errores };
}

export const cuentas = (config) => config.empresas.flatMap((empresa) => [
  { ...empresa.administrador, rol: 'COMPANY_ADMIN', empresa: empresa.nombre },
  ...empresa.operarios.map((o) => ({ ...o, rol: 'OPERATOR', empresa: empresa.nombre })),
]);

export function correoBloqueado(correo, dominiosCsv) {
  const direccion = correo.toLowerCase();
  const bloqueados = new Set(String(dominiosCsv ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean));
  const arroba = direccion.indexOf('@');
  return RESERVADOS.test(direccion) || (arroba >= 0 && bloqueados.has(direccion.slice(arroba + 1)));
}

export const correosExpuestos = (config, dominiosCsv) =>
  cuentas(config).map((c) => c.correo).filter((correo) => !correoBloqueado(correo, dominiosCsv));

export function crearRedactor() {
  const secretos = new Set();
  const redactar = (texto) => {
    let limpio = String(texto);
    for (const secreto of [...secretos].sort((a, b) => b.length - a.length)) limpio = limpio.split(secreto).join('[oculto]');
    return limpio
      .replace(/Bearer\s+[^\s"',}]+/gi, 'Bearer [oculto]')
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[oculto]')
      .replace(/(\/invitations\/)(?!operators\b)[\w-]{16,}/g, '$1[oculto]')
      .replace(/("?(?:password|passwordConfirmation|token|authorization)"?\s*[:=]\s*)("[^"]*"|[^\s,}]+)/gi, '$1[oculto]');
  };
  redactar.registrar = (secreto) => { if (typeof secreto === 'string' && secreto.length >= 4) secretos.add(secreto); return secreto; };
  return redactar;
}

// Idempotencia: qué existe ya y qué falta.

/** Empresa ya registrada con ese RUC y nombre; un cruce parcial es un conflicto que no se resuelve solo. */
export function buscarEmpresa(existentes, buscada) {
  const igual = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const porRuc = existentes.find((e) => e.ruc === buscada.ruc);
  const porNombre = existentes.find((e) => igual(e.businessName, buscada.nombre));
  if (!porRuc && !porNombre) return null;
  if (porRuc && porNombre && porRuc.id === porNombre.id) return porRuc;
  throw new Aviso(porRuc
    ? `El RUC de «${buscada.nombre}» ya está registrado como «${porRuc.businessName}». Corrige la configuración.`
    : `Ya existe una empresa llamada «${buscada.nombre}» con otro RUC. Corrige la configuración.`);
}

export function estadoInvitacion(invitaciones, correo) {
  const propias = invitaciones.filter((i) => i.email.toLowerCase() === correo);
  for (const estado of ['ACCEPTED', 'PENDING']) {
    const encontrada = propias.find((i) => i.status === estado);
    if (encontrada) return { estado, invitacion: encontrada };
  }
  return { estado: propias.length ? 'CADUCADA' : 'NINGUNA', invitacion: null };
}

export function maquinasFaltantes(existentes, pedidas) {
  const codigos = new Set(existentes.map((m) => m.internalCode.toLowerCase()));
  const nombres = new Set(existentes.map((m) => m.name.toLowerCase()));
  return pedidas.filter((m) => !codigos.has(m.codigo.toLowerCase()) && !nombres.has(m.nombre.toLowerCase()));
}

export function lotesFaltantes(nombresExistentes, pedidos) {
  const nombres = new Set(nombresExistentes.map((n) => String(n).toLowerCase()));
  return pedidos.filter((l) => !nombres.has(l.nombre.toLowerCase()));
}

export function leerArgumentos(argv) {
  const opciones = { comando: null, config: null, compose: ['compose.yaml', 'compose.aws.yaml'], project: 'trazatex-platform',
    envFile: null, confirmo: false, aleatorias: false, salida: null, envioReal: false };
  const valores = { '--config': 'config', '--compose': 'compose', '--project': 'project', '--env-file': 'envFile', '--salida-credenciales': 'salida' };
  const marcas = { '--confirmo-produccion': 'confirmo', '--contrasenas-aleatorias': 'aleatorias', '--permitir-envio-real': 'envioReal' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (valores[arg]) {
      const valor = argv[++i];
      if (!valor || valor.startsWith('--')) throw new Aviso(`Falta el valor de ${arg}.`);
      opciones[valores[arg]] = arg === '--compose' ? valor.split(',').filter(Boolean) : valor;
    } else if (marcas[arg]) opciones[marcas[arg]] = true;
    else if (!opciones.comando && ['estado', 'cargar'].includes(arg)) opciones.comando = arg;
    // No se repite el argumento: podría ser una contraseña pegada por error.
    else throw new Aviso('Argumento no reconocido. Uso: estado|cargar --config RUTA [opciones] (ver README-seed-servidor.md).');
  }
  if (!opciones.comando) throw new Aviso('Indica el comando: estado o cargar.');
  if (!opciones.config) throw new Aviso('Falta --config RUTA.');
  if (opciones.comando === 'cargar' && !opciones.confirmo) throw new Aviso('«cargar» escribe en el servidor: añade --confirmo-produccion.');
  if (opciones.aleatorias && !opciones.salida) throw new Aviso('--contrasenas-aleatorias exige --salida-credenciales RUTA.');
  if (opciones.salida && !opciones.aleatorias) throw new Aviso('--salida-credenciales solo se usa con --contrasenas-aleatorias.');
  return opciones;
}

/** ¿La ruta cae dentro de un repositorio git? Ni la configuración real ni las credenciales deben estar en uno. */
export function dentroDeRepositorio(ruta) {
  let actual = resolve(ruta);
  while (!existsSync(actual) && dirname(actual) !== actual) actual = dirname(actual);
  actual = realpathSync(actual);
  for (;;) {
    if (existsSync(join(actual, '.git'))) return true;
    if (dirname(actual) === actual) return false;
    actual = dirname(actual);
  }
}

/** Contraseñas aleatorias en un archivo 600, escrito antes de usar cada una para no perderla si se interrumpe. */
export function almacenAleatorio(ruta, redactar) {
  const destino = resolve(ruta);
  if (dentroDeRepositorio(destino)) throw new Aviso('--salida-credenciales debe estar fuera del repositorio.');
  let guardadas = {};
  if (existsSync(destino)) {
    if (!lstatSync(destino).isFile()) throw new Aviso('--salida-credenciales debe ser un archivo normal.');
    try { guardadas = JSON.parse(readFileSync(destino, 'utf8')); }
    catch { throw new Aviso('El archivo de credenciales existe pero no se puede leer como JSON; no se sobrescribe.'); }
    chmodSync(destino, 0o600);
  }
  Object.values(guardadas).forEach(redactar.registrar);
  return {
    tiene: (correo) => Object.hasOwn(guardadas, correo),
    de(correo) {
      if (!this.tiene(correo))
        throw new Aviso(`El archivo de credenciales no tiene la contraseña de ${correo}: esa cuenta se creó de otra forma. No se intenta iniciar sesión.`);
      return guardadas[correo];
    },
    crear(correo) {
      if (!this.tiene(correo)) {
        guardadas[correo] = redactar.registrar(randomBytes(18).toString('base64url'));
        mkdirSync(dirname(destino), { recursive: true, mode: 0o700 });
        const temporal = destino + '.tmp';
        writeFileSync(temporal, JSON.stringify(guardadas, null, 2) + '\n', { mode: 0o600 });
        chmodSync(temporal, 0o600);
        renameSync(temporal, destino);
      }
      return guardadas[correo];
    },
  };
}

const almacenUnico = (password) => ({ tiene: () => true, de: () => password, crear: () => password });

// ---------------------------------------------------------------- entrada y salida

function terminal(stdin = process.stdin, stdout = process.stdout) {
  const leer = (pregunta, oculta) => {
    if (!stdin.isTTY) throw new Aviso('Se necesita una terminal interactiva (por SSH, una sesión normal o «ssh -t»).');
    // El eco se apaga antes de mostrar la pregunta, para que nada de lo escrito aparezca en pantalla.
    stdin.setRawMode(true);
    stdout.write(pregunta);
    return new Promise((done, fail) => {
      let linea = '';
      const terminar = () => { stdin.removeListener('data', recibir); stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); };
      const recibir = (trozo) => {
        if (trozo.startsWith('\u001b')) return; // flechas y otras teclas de control
        for (const c of trozo) {
          if (c === '\r' || c === '\n') { terminar(); return done(linea); }
          if (c === '\u0003' || c === '\u0004') { terminar(); return fail(new Aviso('Cancelado.')); }
          if (c === '\u007f' || c === '\b') {
            if (linea && !oculta) stdout.write('\b \b');
            linea = linea.slice(0, -1);
          } else if (c >= ' ') {
            linea += c;
            if (!oculta) stdout.write(c);
          }
        }
      };
      stdin.setEncoding('utf8');
      stdin.on('data', recibir);
      stdin.resume();
    });
  };
  return { log: (texto) => stdout.write(texto + '\n'), preguntar: (p) => leer(p, false), preguntarOculta: (p) => leer(p, true) };
}

export function ejecutorCompose({ compose, project, envFile }) {
  const base = ['compose', ...compose.flatMap((file) => ['-f', file]), '-p', project, ...(envFile ? ['--env-file', envFile] : [])];
  return (args, input = '') => new Promise((done, fail) => {
    const child = execFile('docker', [...base, ...args], { encoding: 'utf8', timeout: 60000 }, (error, stdout) => {
      // No se reproduce la salida de error: compose puede citar líneas del .env.
      if (error) fail(new Aviso(`Falló «docker compose exec». Revisa que los servicios estén en marcha y que --compose y --project sean correctos (proyecto «${project}»).`));
      else done(stdout);
    });
    child.stdin.end(input);
  });
}

function crearServidor(compose) {
  const sh = (service, script, args = [], input, env = []) =>
    compose(['exec', '-T', ...env.flatMap((e) => ['-e', e]), service, 'sh', '-c', script, ...args], input);
  // Solo lectura: la sesión de PostgreSQL rechaza cualquier escritura.
  const consulta = (base, variable, valor, sql) => sh('postgres',
    `exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$0" -v ${variable}="$1" -tA`,
    [base, valor], sql, ['PGOPTIONS=-c default_transaction_read_only=on']);
  return {
    dominiosBloqueados: async () => (await sh('notification', 'printf %s "$TRAZATEX_MAIL_BLOCKED_DOMAINS"')).trim(),
    envioConfigurado: async () => (await sh('notification', 'if [ -n "$SENDGRID_API_KEY" ] && [ -n "$SENDGRID_FROM_EMAIL" ]; then echo si; else echo no; fi')).trim() === 'si',
    rucConfigurado: async () => (await sh('organization', 'if [ -n "$CHEQUEA_API_TOKEN" ]; then echo si; else echo no; fi')).trim() === 'si',
    postgresDisponible: async () => { await sh('postgres', 'true'); },
    tokenInvitacion: async (correo) => (await consulta('orgaccess_db', 'correo', correo,
      "SELECT token FROM invitations WHERE email = :'correo' AND status = 'PENDING' AND expires_at > now() ORDER BY created_at DESC LIMIT 1;\n")).trim(),
    async estadosCorreo(correos) {
      const salida = await consulta('notification_db', 'correos', correos.join(','),
        "SELECT recipient || '|' || status FROM deferred_email WHERE recipient = ANY (string_to_array(:'correos', ','));\n");
      return salida.split('\n').filter(Boolean).map((linea) => { const [correo, estado] = linea.trim().split('|'); return { correo, estado }; });
    },
  };
}

function crearApi({ baseUrl, fetchFn, dormir, redactar }) {
  let ultima = 0;
  return async function api(method, path, { sesion, body, quien } = {}) {
    const ruta = redactar(path.replace(/^\/invitations\/[^/]+\/accept$/, '/invitations/[token]/accept'));
    const clave = method === 'GET' ? null : randomUUID();
    for (let intento = 0; ; intento++) {
      const espera = PAUSA_MS - (Date.now() - ultima);
      if (espera > 0) await dormir(espera);
      ultima = Date.now();
      let response;
      let texto;
      try {
        response = await fetchFn(baseUrl + '/api' + path, {
          method,
          headers: {
            ...(sesion ? { Authorization: 'Bearer ' + sesion.token } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(clave ? { 'Idempotency-Key': clave } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(60000),
        });
        texto = await response.text();
      } catch (error) {
        throw new ErrorApi(method, ruta, 0, null, redactar(error.cause?.code ?? error.name));
      }
      let data = null;
      try { data = texto ? JSON.parse(texto) : null; } catch { /* respuesta sin JSON */ }
      if (response.status === 429 && intento < 5) {
        await dormir(1000 * Math.min(60, Number(response.headers.get('Retry-After')) || 10));
        continue;
      }
      if (response.ok) return data;
      if (response.status === 401 || response.status === 423) {
        throw new Aviso(`DETENIDO: ${response.status === 423 ? 'la cuenta está bloqueada' : 'el servidor rechazó las credenciales'}`
          + ` (${quien ?? ruta}, HTTP ${response.status}). No se reintenta: con 3 intentos fallidos la cuenta se bloquea 15 minutos.`
          + ' Comprueba la contraseña antes de volver a ejecutar.');
      }
      throw new ErrorApi(method, ruta, response.status, data?.code, redactar(data?.message ?? ''));
    }
  };
}

// ---------------------------------------------------------------- flujo

function contexto(opciones, config, deps) {
  const { consola, dormir, ahora, redactar } = deps;
  const api = crearApi({ baseUrl: config.baseUrl, fetchFn: deps.fetchFn, dormir, redactar });
  const servidor = crearServidor(deps.compose);

  const paginado = async (path, sesion) => {
    const items = [];
    for (let page = 0; ; page++) {
      const result = await api('GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&size=100`, { sesion });
      items.push(...result.items);
      if (page + 1 >= result.totalPages) return items;
    }
  };
  /** Reintenta mientras el fallo sea de propagación entre servicios o de disponibilidad momentánea. */
  const conEspera = async (accion) => {
    const limite = ahora() + ESPERA_SEGUNDOS * 1000;
    for (;;) {
      try { return await accion(); } catch (error) {
        const pasajero = error instanceof ErrorApi && error.code !== 'RUC_VALIDATION_UNAVAILABLE'
          && (error.status === 0 || [502, 503, 504].includes(error.status) || error.code === 'COMPANY_UNKNOWN');
        if (!pasajero || ahora() > limite) throw error;
        await dormir(2000);
      }
    }
  };
  const entrar = async (correo, password, rol) => {
    redactar.registrar(password);
    // Un inicio de sesión nunca se reintenta: cada fallo cuenta para el bloqueo.
    const sesion = await api('POST', '/auth/login', { body: { email: correo, password }, quien: correo });
    redactar.registrar(sesion.token);
    if (sesion.user.role !== rol) throw new Aviso(`${correo} no tiene el rol ${rol}.`);
    return sesion;
  };
  const claveDueno = async () => redactar.registrar(deps.env.TRAZATEX_OWNER_PASSWORD
    || await consola.preguntarOculta(`Contraseña del Dueño de Licencia (${config.dueno.correo}): `));

  return { api, servidor, paginado, conEspera, entrar, claveDueno, consola, config, opciones, redactar, dormir, ahora };
}

async function proteccionCorreos(ctx) {
  const dominios = await ctx.servidor.dominiosBloqueados();
  const expuestos = correosExpuestos(ctx.config, dominios);
  ctx.consola.log(`Protección de correos: dominios bloqueados por notification = ${dominios || '(ninguno)'}`);
  ctx.consola.log(expuestos.length
    ? `  AVISO: NO están bloqueados: ${expuestos.join(', ')}`
    : `  Los ${cuentas(ctx.config).length} correos de la configuración quedan bloqueados.`);
  return expuestos;
}

async function pedirContrasenaDemo(ctx) {
  for (let intento = 0; intento < 3; intento++) {
    const primera = ctx.redactar.registrar(await ctx.consola.preguntarOculta('Contraseña demo para todas las cuentas: '));
    const segunda = ctx.redactar.registrar(await ctx.consola.preguntarOculta('Repítela: '));
    const problema = problemaContrasena(primera, segunda);
    if (!problema) return primera;
    ctx.consola.log(`  La contraseña ${problema}.`);
  }
  throw new Aviso('No se recibió una contraseña válida.');
}

async function activar(ctx, persona, claves) {
  const token = ctx.redactar.registrar(await ctx.conEspera(async () => {
    const encontrado = await ctx.servidor.tokenInvitacion(persona.correo);
    if (!encontrado) throw new ErrorApi('SELECT', 'invitations', 0, null, 'no hay una invitación pendiente de ' + persona.correo);
    return encontrado;
  }));
  const password = claves.crear(persona.correo);
  try {
    await ctx.api('POST', `/invitations/${token}/accept`, {
      body: { firstName: persona.nombres, lastName: persona.apellidos, password, passwordConfirmation: password },
    });
  } catch (error) {
    if (error.code === 'PASSWORD_COMPROMISED')
      throw new Aviso('El sistema rechazó la contraseña porque aparece en filtraciones conocidas. Vuelve a ejecutar «cargar» y elige otra.');
    if (error.code !== 'INVITATION_ALREADY_ACCEPTED') throw error;
  }
}

async function cargar(ctx) {
  const { config, consola, api, servidor, opciones } = ctx;
  const respuesta = (await consola.preguntar(`Se van a ESCRIBIR datos en ${config.baseUrl}. ¿Continuar? (S/N): `)).trim().toUpperCase();
  if (respuesta !== 'S') throw new Aviso('Cancelado: no se hizo ningún cambio.');

  // Comprobaciones previas: nada se crea hasta que pasen todas.
  const expuestos = await proteccionCorreos(ctx);
  if (expuestos.length) {
    if (!opciones.envioReal) throw new Aviso('DETENIDO: sin la protección se enviarían correos reales a esas direcciones. '
      + 'Añade su dominio a TRAZATEX_MAIL_BLOCKED_DOMAINS y recrea el servicio notification (o usa --permitir-envio-real a propósito).');
    consola.log('  Se continúa por --permitir-envio-real: esas direcciones PUEDEN recibir correos reales.');
  }
  await servidor.postgresDisponible();

  const dueno = await ctx.entrar(config.dueno.correo, await ctx.claveDueno(), 'LICENSE_OWNER');
  consola.log('Sesión del Dueño de Licencia: correcta.');
  const licencia = await api('GET', '/license', { sesion: dueno });
  let empresas = await api('GET', '/companies', { sesion: dueno });
  let invitaciones = await ctx.paginado('/invitations', dueno);
  const existentes = config.empresas.map((e) => buscarEmpresa(empresas, e));
  const nuevas = existentes.filter((e) => !e).length;
  if (empresas.length + nuevas > licencia.maxCompanies)
    throw new Aviso(`La licencia admite ${licencia.maxCompanies} empresas: hay ${empresas.length} y faltan ${nuevas}.`);
  if (licencia.maxUsersPerCompany < 3) throw new Aviso('La licencia no admite 3 usuarios por empresa.');
  const claves = opciones.aleatorias ? almacenAleatorio(opciones.salida, ctx.redactar) : null;
  config.empresas.forEach((empresa, i) => {
    const { estado, invitacion } = estadoInvitacion(invitaciones, empresa.administrador.correo);
    if (invitacion && existentes[i] && invitacion.companyId !== existentes[i].id)
      throw new Aviso(`${empresa.administrador.correo} ya está invitado en otra empresa.`);
    if (invitacion && !existentes[i]) throw new Aviso(`${empresa.administrador.correo} ya está invitado en otra empresa.`);
    if (existentes[i] && !invitacion) throw new Aviso(`«${empresa.nombre}» ya existe, pero ${empresa.administrador.correo} no tiene `
      + `una invitación utilizable (${estado.toLowerCase()}). Corrige el correo o resuélvelo a mano; las invitaciones vencen a los 7 días.`);
    if (estado === 'ACCEPTED') claves?.de(empresa.administrador.correo);
  });
  if (nuevas && !(await servidor.rucConfigurado()))
    consola.log('AVISO: CHEQUEA_API_TOKEN está vacío; el alta de empresas fallará salvo que el RUC ya esté validado en caché.');
  const almacen = claves ?? almacenUnico(await pedirContrasenaDemo(ctx));

  // 1. Empresas
  for (const [i, empresa] of config.empresas.entries()) {
    if (existentes[i]) { consola.log(`Empresa ya existente: ${empresa.nombre}`); continue; }
    await ctx.conEspera(async () => {
      if (buscarEmpresa(await api('GET', '/companies', { sesion: dueno }), empresa)) return;
      await api('POST', '/companies', { sesion: dueno,
        body: { ruc: empresa.ruc, businessName: empresa.nombre, activities: empresa.actividades, adminEmail: empresa.administrador.correo } });
    });
    consola.log(`Empresa registrada: ${empresa.nombre}`);
  }
  empresas = await api('GET', '/companies', { sesion: dueno });
  const registradas = config.empresas.map((e) => buscarEmpresa(empresas, e));

  // 2. Administradores
  const admins = [];
  for (const [i, empresa] of config.empresas.entries()) {
    const persona = empresa.administrador;
    invitaciones = await ctx.paginado('/invitations', dueno);
    const { estado } = estadoInvitacion(invitaciones, persona.correo);
    if (estado === 'ACCEPTED') consola.log(`Administrador ya activo: ${persona.correo}`);
    else if (estado === 'PENDING') {
      await activar(ctx, persona, almacen);
      consola.log(`Administrador activado: ${persona.correo} (${empresa.nombre})`);
    } else throw new Aviso(`No hay una invitación utilizable para ${persona.correo}.`);
    const sesion = await ctx.entrar(persona.correo, almacen.de(persona.correo), 'COMPANY_ADMIN');
    if (sesion.user.companyId !== registradas[i].id) throw new Aviso(`${persona.correo} pertenece a otra empresa.`);
    admins.push(sesion);
  }

  // 3. Máquinas
  for (const [i, empresa] of config.empresas.entries()) {
    const sesion = admins[i];
    const faltan = maquinasFaltantes(await ctx.conEspera(() => api('GET', '/machines', { sesion })), empresa.maquinas);
    for (const maquina of empresa.maquinas) {
      if (!faltan.includes(maquina)) { consola.log(`Máquina ya existente: ${maquina.codigo} (${empresa.nombre})`); continue; }
      await ctx.conEspera(async () => {
        if (!maquinasFaltantes(await api('GET', '/machines', { sesion }), [maquina]).length) return;
        await api('POST', '/machines', { sesion, body: { internalCode: maquina.codigo, name: maquina.nombre, type: maquina.tipo } });
      });
      consola.log(`Máquina registrada: ${maquina.codigo} ${maquina.nombre} (${empresa.nombre})`);
    }
  }

  // 4. Operarios
  for (const [i, empresa] of config.empresas.entries()) {
    const sesion = admins[i];
    for (const persona of empresa.operarios) {
      const usuarios = await api('GET', '/users', { sesion });
      if (usuarios.some((u) => u.email.toLowerCase() === persona.correo)) { consola.log(`Operario ya activo: ${persona.correo}`); continue; }
      await ctx.conEspera(async () => {
        if (estadoInvitacion(await ctx.paginado('/invitations', sesion), persona.correo).estado === 'PENDING') return;
        await api('POST', '/invitations/operators', { sesion,
          body: { firstName: persona.nombres, lastName: persona.apellidos, email: persona.correo, position: persona.puesto } });
      });
      await activar(ctx, persona, almacen);
      consola.log(`Operario activado: ${persona.correo} (${empresa.nombre})`);
    }
  }

  // 5. Lotes, solo en la primera empresa y registrados por su primer operario
  const inicial = config.empresas[0];
  const operario = await ctx.entrar(inicial.operarios[0].correo, almacen.de(inicial.operarios[0].correo), 'OPERATOR');
  const nombres = await ctx.conEspera(() => nombresDeLotes(ctx, operario));
  const pendientes = lotesFaltantes(nombres, config.lotes);
  for (const lote of config.lotes) {
    if (!pendientes.includes(lote)) { consola.log(`Lote ya existente: ${lote.nombre}`); continue; }
    await ctx.conEspera(async () => {
      const actuales = (await ctx.paginado('/batches', operario)).map((b) => b.name);
      if (!lotesFaltantes(actuales, [lote]).length) return;
      await api('POST', '/batches', { sesion: operario, body: {
        name: lote.nombre, materialType: lote.material, quantityKg: lote.kilos,
        composition: lote.composicion.map((c) => ({ name: c.nombre, percentage: c.porcentaje })),
        origin: lote.origen, supplierName: lote.proveedor, receptionCharacteristics: lote.caracteristicas } });
    });
    consola.log(`Lote registrado: ${lote.nombre} (${lote.kilos} kg)`);
  }

  await esperarDestinatarios(ctx, operario);
  await resumen(ctx, dueno, admins.map((sesion, i) => ({ empresa: registradas[i], sesion })));
  await verificarCorreos(ctx);
  consola.log('\nCarga terminada.');
}

/** Un lote ya transferido deja de estar en /batches: se miran también los envíos para no volver a crearlo. */
async function nombresDeLotes(ctx, sesion) {
  const nombres = (await ctx.paginado('/batches', sesion)).map((b) => b.name);
  for (const envio of await ctx.paginado('/transfers?direction=OUTGOING', sesion)) {
    const detalle = await ctx.api('GET', '/transfers/' + envio.id, { sesion });
    nombres.push(...detalle.batches.map((b) => b.name));
  }
  return nombres;
}

async function esperarDestinatarios(ctx, sesion) {
  const esperadas = ctx.config.empresas.slice(1).map((e) => e.nombre);
  const limite = ctx.ahora() + ESPERA_SEGUNDOS * 1000;
  for (;;) {
    const nombres = (await ctx.paginado('/transfers/recipients', sesion)).map((r) => r.businessName);
    const faltan = esperadas.filter((n) => !nombres.some((x) => x.toLowerCase() === n.toLowerCase()));
    if (!faltan.length) { ctx.consola.log(`Destinatarios disponibles para transferir: ${esperadas.join(', ')}`); return; }
    if (ctx.ahora() > limite) { ctx.consola.log(`AVISO: producción aún no ofrece como destino: ${faltan.join(', ')}`); return; }
    await ctx.dormir(3000);
  }
}

async function resumen(ctx, dueno, detalle) {
  const { consola, api } = ctx;
  const licencia = await api('GET', '/license', { sesion: dueno });
  consola.log(`\n=== Resumen (${ctx.config.baseUrl}) — empresas usadas: ${licencia.companiesUsed} de ${licencia.maxCompanies} ===`);
  for (const { empresa, sesion } of detalle) {
    consola.log(`\n${empresa.businessName}`);
    if (!sesion) { consola.log('  (sin detalle: no se inició sesión como su administrador)'); continue; }
    consola.log('  Usuarios:');
    for (const u of await api('GET', '/users', { sesion }))
      consola.log(`    ${u.role.padEnd(14)} ${u.firstName} ${u.lastName} <${u.email}>${u.status === 'ACTIVE' ? '' : ' (inactivo)'}`);
    consola.log('  Máquinas:');
    const maquinas = await api('GET', '/machines', { sesion });
    for (const m of maquinas) consola.log(`    ${m.internalCode}  ${m.name} (${m.type}, ${m.status})`);
    if (!maquinas.length) consola.log('    ninguna');
    consola.log('  Lotes:');
    const lotes = await ctx.paginado('/batches', sesion);
    for (const l of lotes) consola.log(`    ${l.name} — ${Number(l.quantityKg)} kg (${l.phase})`);
    if (!lotes.length) consola.log('    ninguno');
  }
}

async function verificarCorreos(ctx) {
  const { consola, servidor } = ctx;
  const correos = cuentas(ctx.config).map((c) => c.correo);
  const configurado = await servidor.envioConfigurado();
  const limite = ctx.ahora() + 45000;
  let filas;
  for (;;) {
    filas = await servidor.estadosCorreo(correos);
    const registrados = correos.every((c) => filas.some((f) => f.correo === c));
    if ((registrados && (!configurado || !filas.some((f) => f.estado === 'PENDING'))) || ctx.ahora() > limite) break;
    await ctx.dormir(3000);
  }
  const cuenta = filas.reduce((acc, f) => ({ ...acc, [f.estado]: (acc[f.estado] ?? 0) + 1 }), {});
  consola.log(`\nCorreos en deferred_email para estas cuentas: ${Object.entries(cuenta).map(([k, v]) => `${k}=${v}`).join(', ') || 'ninguno'}`);
  const sinFila = correos.filter((c) => !filas.some((f) => f.correo === c));
  if (sinFila.length) consola.log(`  AVISO: sin registro todavía: ${sinFila.join(', ')}. Repite «estado» en un minuto.`);
  if (!configurado) consola.log('  SendGrid no está configurado: lo pendiente no se envía. Si lo configuras, los dominios bloqueados pasan a UNDELIVERABLE.');
  else if (filas.some((f) => f.estado === 'PENDING')) consola.log('  AVISO: quedan correos PENDING; repite «estado» en un minuto.');
  const enviados = [...new Set(filas.filter((f) => f.estado === 'SENT').map((f) => f.correo))];
  if (!enviados.length) consola.log('  Ninguno figura como SENT.');
  else if (ctx.opciones.envioReal) consola.log(`  Enviados de verdad (--permitir-envio-real): ${enviados.join(', ')}`);
  else throw new Aviso(`ATENCIÓN: figuran como SENT correos a ${enviados.join(', ')}. Revisa TRAZATEX_MAIL_BLOCKED_DOMAINS.`);
}

async function estado(ctx) {
  const { config, consola, api, servidor, opciones } = ctx;
  const expuestos = await proteccionCorreos(ctx);
  consola.log(`  SendGrid configurado: ${(await servidor.envioConfigurado()) ? 'sí' : 'no'} · Validación de RUC (Chequea) configurada: ${(await servidor.rucConfigurado()) ? 'sí' : 'no'}`);
  await servidor.postgresDisponible();

  const dueno = await ctx.entrar(config.dueno.correo, await ctx.claveDueno(), 'LICENSE_OWNER');
  consola.log('Conectividad y sesión del Dueño de Licencia: correctas.');
  const licencia = await api('GET', '/license', { sesion: dueno });
  const empresas = await api('GET', '/companies', { sesion: dueno });
  const invitaciones = await ctx.paginado('/invitations', dueno);
  consola.log(`Licencia: ${empresas.length} de ${licencia.maxCompanies} empresas, hasta ${licencia.maxUsersPerCompany} usuarios por empresa.`);
  consola.log(`Empresas existentes: ${empresas.map((e) => e.businessName).join(', ') || 'ninguna'}`);

  const activos = [];
  for (const empresa of config.empresas) {
    const registrada = buscarEmpresa(empresas, empresa);
    const invitacion = estadoInvitacion(invitaciones, empresa.administrador.correo).estado;
    consola.log(`  ${empresa.nombre}: ${registrada ? 'registrada' : 'falta'}; administrador ${empresa.administrador.correo}: `
      + ({ ACCEPTED: 'activo', PENDING: 'invitado, sin activar', CADUCADA: 'invitación caducada', NINGUNA: 'sin invitar' })[invitacion]);
    if (registrada && invitacion === 'ACCEPTED') activos.push({ empresa: registrada, correo: empresa.administrador.correo });
  }
  if (!activos.length) return;

  let claves = opciones.aleatorias ? almacenAleatorio(opciones.salida, ctx.redactar) : null;
  if (!claves) {
    const password = ctx.redactar.registrar(await consola.preguntarOculta(
      'Contraseña demo para ver usuarios, máquinas y lotes (Enter para omitir): '));
    if (!password) return;
    claves = almacenUnico(password);
  }
  const detalle = [];
  for (const { empresa, correo } of activos) detalle.push({ empresa, sesion: await ctx.entrar(correo, claves.de(correo), 'COMPANY_ADMIN') });
  await resumen(ctx, dueno, detalle);
}

export async function ejecutar(argv, deps = {}) {
  const redactar = deps.redactar ?? crearRedactor();
  const consola = deps.consola ?? terminal();
  try {
    const opciones = leerArgumentos(argv);
    if (dentroDeRepositorio(opciones.config)) throw new Aviso('La configuración real debe estar fuera del repositorio (copia el ejemplo a otra carpeta).');
    let raw;
    try { raw = JSON.parse(readFileSync(opciones.config, 'utf8')); }
    catch { throw new Aviso('No se pudo leer --config como JSON: ' + opciones.config); }
    const { config, errores } = validarConfiguracion(raw);
    if (errores.length) throw new Aviso('Configuración no válida:\n  - ' + errores.join('\n  - '));
    if (!deps.compose) {
      const faltan = [...opciones.compose, ...(opciones.envFile ? [opciones.envFile] : [])].filter((f) => !existsSync(f));
      if (faltan.length) throw new Aviso(`No existe: ${faltan.join(', ')}. Ejecuta desde la raíz del repositorio o indica --compose.`);
    }
    consola.log(`Destino: ${config.baseUrl}`);
    const ctx = contexto(opciones, config, {
      consola, redactar, env: deps.env ?? process.env,
      fetchFn: deps.fetchFn ?? fetch,
      compose: deps.compose ?? ejecutorCompose(opciones),
      dormir: deps.dormir ?? ((ms) => new Promise((done) => setTimeout(done, ms))),
      ahora: deps.ahora ?? Date.now,
    });
    await (opciones.comando === 'cargar' ? cargar(ctx) : estado(ctx));
    return 0;
  } catch (error) {
    consola.log('ERROR: ' + redactar(error instanceof Aviso ? error.message : `${error.name}: ${error.message}`));
    return 1;
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await ejecutar(process.argv.slice(2));
}
