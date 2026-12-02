#!/usr/bin/env node
// Datos de demostración de genealogía. SOLO para un entorno local: se niega a usar otro destino.
// Todo se crea por el API Gateway (se generan los eventos de Kafka y la genealogía en Neo4j).
//
//   node scripts/seed-genealogia-demo.mjs --preparar-entorno   genera demo/.local/demo.env (stack aislado)
//   node scripts/seed-genealogia-demo.mjs --crear-cuentas      crea las empresas y cuentas que falten y carga los datos
//   node scripts/seed-genealogia-demo.mjs                      carga los datos con cuentas que ya existen
//
// Contraseñas: DEMO_PASSWORDS_FILE (JSON fuera de git; por defecto demo/.local/cuentas-demo.json) con
// {"carlos.r@upc.pe": "..."} o {"accounts":[{"email":"...","password":"..."}]}; o bien variables
// DEMO_PASSWORD_CARLOS_R, DEMO_PASSWORD_BRIGITTE_C, etc.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = process.env.DEMO_COMPOSE_PROJECT ?? 'trazatex-genealogia';
const appUrl = process.env.TRAZATEX_APP_URL ?? 'http://127.0.0.1:14200';
const passwordsPath = resolve(process.env.DEMO_PASSWORDS_FILE ?? resolve(root, 'demo/.local/cuentas-demo.json'));
const envPath = resolve(root, 'demo/.local/demo.env');
const OWNER_EMAIL = 'owner.demo@example.test';

const COMPANIES = {
  pima: { name: 'Hilandería Pima', ruc: '20133530003', activities: ['SPINNING'],
    people: ['carlos.r:Carlos:Ramírez', 'brigitte.c:Brigitte:Cárdenas', 'lucia.v:Lucía:Vargas'] },
  andina: { name: 'Tejeduría Andina', ruc: '20100064571', activities: ['WEAVING'],
    people: ['martin.s:Martín:Salazar', 'diego.t:Diego:Torres', 'valeria.r:Valeria:Rojas'] },
  indigo: { name: 'Tintorería Índigo', ruc: '20293847038', activities: ['DYEING', 'FINISHING'],
    people: ['paola.m:Paola:Mendoza', 'andres.c:Andrés:Castillo', 'camila.p:Camila:Paredes'] },
  valle: { name: 'Confección del Valle', ruc: '20104498044', activities: ['WEAVING', 'CUTTING', 'SEWING'],
    people: ['gabriela.f:Gabriela:Flores', 'javier.n:Javier:Navarro', 'daniela.r:Daniela:Ríos'] },
};

// Otros scripts de datos reutilizan estas utilidades; la carga propia solo corre si este archivo es el principal.
const isMain = resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

const fail = (message) => { console.error('ERROR: ' + message); process.exit(1); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const secret = () => 'Tx9!' + randomBytes(18).toString('hex');

if (!['127.0.0.1', 'localhost'].includes(new URL(appUrl).hostname)) fail('Este script solo funciona contra un entorno local.');

// ---------- entorno aislado ----------
function prepareEnvironment() {
  if (existsSync(envPath)) return console.log('Ya existe ' + envPath + ' (se conserva).');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const values = {
    JWT_PRIVATE_KEY: Buffer.from(privateKey).toString('base64'),
    JWT_PUBLIC_KEY: Buffer.from(publicKey).toString('base64'),
    JWT_KEY_ID: 'demo-' + randomBytes(4).toString('hex'),
    TRAZATEX_OWNER_EMAIL: OWNER_EMAIL,
    TRAZATEX_OWNER_NAME: 'Dueño Demo',
    HIBP_ENABLED: 'false',
  };
  const lines = readFileSync(resolve(root, '.env.example'), 'utf8').split(/\r?\n/).map((line) => {
    const key = line.split('=')[0];
    if (key in values) return key + '=' + values[key];
    return /^[A-Z0-9_]*PASSWORD=$/.test(line) ? line + secret() : line;
  });
  // Contenedores y volúmenes propios: no comparte datos con otras copias del proyecto.
  lines.push('TRAZATEX_CONTAINER_PREFIX=' + project);
  for (const volume of ['POSTGRES', 'NEO4J', 'NEO4J_LOGS', 'KAFKA', 'KAFKA_SECRETS', 'KAFKA_CONFIG'])
    lines.push(`TRAZATEX_${volume}_VOLUME=${project}_${volume.toLowerCase()}`);
  mkdirSync(dirname(envPath), { recursive: true, mode: 0o700 });
  writeFileSync(envPath, lines.join('\n') + '\n', { mode: 0o600 });
  console.log(`Entorno creado en ${envPath}. Arranca el stack con:\n  docker compose -p ${project} --env-file demo/.local/demo.env up -d --build web`);
}

if (isMain && process.argv.includes('--preparar-entorno')) {
  prepareEnvironment();
  process.exit(0);
}
const createAccounts = process.argv.includes('--crear-cuentas');

// ---------- contraseñas ----------
const stored = existsSync(passwordsPath) ? JSON.parse(readFileSync(passwordsPath, 'utf8')) : {};
const passwords = Array.isArray(stored.accounts)
  ? Object.fromEntries(stored.accounts.map((a) => [a.email, a.password])) : stored;
function passwordOf(email) {
  const user = email.split('@')[0];
  const found = passwords[email] ?? passwords[user] ?? process.env['DEMO_PASSWORD_' + user.toUpperCase().replace(/\W/g, '_')];
  if (found) return found;
  if (!createAccounts) fail(`Falta la contraseña de ${email}. Define DEMO_PASSWORDS_FILE o usa --crear-cuentas.`);
  passwords[email] = secret();
  mkdirSync(dirname(passwordsPath), { recursive: true, mode: 0o700 });
  writeFileSync(passwordsPath, JSON.stringify(passwords, null, 2) + '\n', { mode: 0o600 });
  return passwords[email];
}

// ---------- HTTP ----------
let last = 0;
async function api(method, path, session, body) {
  const safePath = path.replace(/^\/invitations\/[^/]+\/accept$/, '/invitations/[token]/accept');
  const requestId = method === 'GET' ? null : randomUUID();
  for (let attempt = 0; ; attempt++) {
    await sleep(Math.max(0, 520 - (Date.now() - last)));
    last = Date.now();
    const response = await fetch(appUrl + '/api' + path, {
      method,
      headers: { ...(session ? { Authorization: 'Bearer ' + session.token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(requestId ? { 'Idempotency-Key': requestId } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60000),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* respuesta sin JSON */ }
    if (response.status === 429 && attempt < 5) {
      await sleep(1000 * Number(response.headers.get('Retry-After') || 10));
      continue;
    }
    if (response.ok) return data;
    const error = new Error(`${method} ${safePath}: HTTP ${response.status} ${data?.code ?? ''} ${data?.message ?? ''}`);
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
}
async function all(path, session) {
  const items = [];
  for (let page = 0; ; page++) {
    const result = await api('GET', `${path}?page=${page}&size=100`, session);
    items.push(...result.items);
    if (page + 1 >= result.totalPages) return items;
  }
}
async function waitFor(what, check, seconds = 90) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const result = await check().catch((error) => { if (Date.now() > end) throw error; });
    if (result) return result;
    if (Date.now() > end) fail('Se agotó la espera: ' + what);
    await sleep(1500);
  }
}
const login = (email) => api('POST', '/auth/login', null, { email, password: passwordOf(email) });

// ---------- creación de cuentas (invitaciones leídas del outbox del stack local) ----------
function sql(database, query) {
  const ids = execFileSync('docker', ['ps', '-q', '--filter', 'label=com.docker.compose.project=' + project,
    '--filter', 'label=com.docker.compose.service=postgres'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  if (ids.length !== 1) fail(`No hay un PostgreSQL en ejecución en el proyecto ${project} (DEMO_COMPOSE_PROJECT).`);
  return execFileSync('docker', ['exec', '-i', ids[0], 'sh', '-c',
    `psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d ${database} -tA`], { input: query, encoding: 'utf8' }).trim();
}
function findToken(value, email) {
  if (!value || typeof value !== 'object') return null;
  if (value.email === email && typeof value.acceptUrl === 'string') return value.acceptUrl.split('/').pop();
  return Object.values(value).map((child) => findToken(child, email)).find(Boolean) ?? null;
}
async function activate(email, firstName, lastName) {
  const token = await waitFor('invitación de ' + email, async () =>
    sql('orgaccess_db', "SELECT payload::text FROM outbox WHERE topic='orgaccess.invitation' ORDER BY created_at DESC;")
      .split('\n').filter(Boolean).map((line) => findToken(JSON.parse(line), email)).find(Boolean));
  const password = passwordOf(email);
  await api('POST', `/invitations/${token}/accept`, null,
    { firstName, lastName, password, passwordConfirmation: password });
}
const tryLogin = (email) => login(email).catch((error) => { if (![400, 401].includes(error.status)) throw error; });

async function ensureAccounts() {
  if (!(await tryLogin(OWNER_EMAIL))) await activate(OWNER_EMAIL, 'Dueño', 'Demo');
  const owner = await login(OWNER_EMAIL);
  const existing = await api('GET', '/companies', owner);
  for (const company of Object.values(COMPANIES)) {
    const [admin, ...operators] = company.people.map((p) => p.split(':'));
    const adminEmail = admin[0] + '@upc.pe';
    passwordOf(adminEmail);
    if (!existing.some((c) => c.ruc === company.ruc)) {
      // Sin token de Chequea.pe en local: se deja el RUC ficticio como ya validado.
      sql('orgaccess_db', `INSERT INTO validated_ruc_cache VALUES ('${company.ruc}','${company.name}','ACTIVO','HABIDO',now())
        ON CONFLICT (ruc) DO UPDATE SET validated_at = now();`);
      await api('POST', '/companies', owner,
        { ruc: company.ruc, businessName: company.name, activities: company.activities, adminEmail });
    }
    if (!(await tryLogin(adminEmail))) await activate(adminEmail, admin[1], admin[2]);
    const adminSession = await login(adminEmail);
    for (const [user, firstName, lastName] of operators) {
      const email = user + '@upc.pe';
      if (await tryLogin(email)) continue;
      await api('POST', '/invitations/operators', adminSession, { firstName, lastName, email, position: 'Producción' })
        .catch((error) => { if (error.status !== 409) throw error; });
      await activate(email, firstName, lastName);
    }
    console.log(`Cuentas listas: ${company.name}`);
  }
}

// ---------- datos de demostración ----------
const sessions = {};
async function openSessions() {
  for (const [key, company] of Object.entries(COMPANIES)) {
    const [admin, operator] = company.people.map((p) => p.split(':')[0] + '@upc.pe');
    sessions[key] = { name: company.name, admin: await login(admin), operator: await login(operator) };
    sessions[key].id = sessions[key].operator.user.companyId;
  }
}
// Un lote puede haber cambiado de empresa: se busca por nombre en las cuatro.
async function findLot(name) {
  for (const key of Object.keys(sessions)) {
    const lot = (await all('/batches', sessions[key].operator)).find((b) => b.name === name);
    if (lot) return { ...lot, owner: key };
  }
}
const need = async (name) => (await findLot(name)) ?? fail('No se encontró el lote ' + name);

async function ensureLot(company, name, quantityKg) {
  if (await findLot(name)) return;
  await api('POST', '/batches', sessions[company].operator, {
    name, materialType: 'Fibra de algodón Pima', quantityKg, composition: [{ name: 'Algodón', percentage: 100 }],
    origin: 'Piura', supplierName: 'Cooperativa Demo', receptionCharacteristics: 'Fibra larga, lote de demostración',
  });
}
async function ensureSplit(company, parentName, children) {
  const parent = await need(parentName);
  if (parent.phase === 'SPLIT' || await findLot(children[0].name)) return;
  await api('POST', `/batches/${parent.id}/split`, sessions[company].operator, { children });
}
async function ensureTransfer(from, to, names) {
  const lots = await Promise.all(names.map(need));
  if (lots.every((l) => l.owner !== from)) return;
  const ids = lots.map((l) => l.id);
  let transfer = (await all('/transfers', sessions[from].operator))
    .find((t) => t.status === 'PENDING' && ids.every((id) => t.batchIds.includes(id)));
  transfer ??= await api('POST', '/transfers', sessions[from].operator, { targetCompanyId: sessions[to].id, batchIds: ids });
  await api('POST', `/transfers/${transfer.id}/accept`, sessions[to].admin);
}
async function ensureMachine(company, internalCode, name, type) {
  const { admin } = sessions[company];
  const machine = (await api('GET', '/machines', admin)).find((m) => m.internalCode === internalCode);
  return machine ?? api('POST', '/machines', admin, { internalCode, name, type });
}
async function ensureTransformation(company, type, machine, inputNames, outputs) {
  if (await findLot(outputs[0].name)) return;
  const { operator } = sessions[company];
  const ids = (await Promise.all(inputNames.map(need))).map((l) => l.id);
  let process = (await all('/transformations', operator))
    .find((t) => !t.endTime && ids.every((id) => t.inputs.some((i) => i.batchId === id)));
  process ??= await api('POST', '/transformations', operator, { type, machineId: machine.id, batchIds: ids });
  await api('POST', `/transformations/${process.id}/complete`, operator, { outputs, wasteKg: 0 });
}

async function seed() {
  await openSessions();
  await waitFor('empresas visibles en Producción', async () => {
    const recipients = await all('/transfers/recipients', sessions.pima.operator);
    return ['andina', 'indigo'].every((key) => recipients.some((r) => r.id === sessions[key].id));
  });
  const hil = await ensureMachine('pima', 'HIL-01', 'Continua de anillos', 'Hiladora');
  const tel = await ensureMachine('andina', 'TEL-01', 'Telar circular', 'Telar');
  const tin = await ensureMachine('indigo', 'TIN-01', 'Barca de teñido', 'Teñidora');

  // A) Hermanos: de tres hijos de una división, dos se transfieren y uno se queda en Pima.
  await ensureLot('pima', 'LA-900', 900);
  await ensureSplit('pima', 'LA-900', ['LA-900-1', 'LA-900-2', 'LA-900-3'].map((name) => ({ name, quantityKg: 300 })));
  await ensureTransfer('pima', 'andina', ['LA-900-1', 'LA-900-2']);

  // B) Cadena completa: Pima → Andina → Índigo.
  await ensureLot('pima', 'LA-001', 1000);
  await ensureLot('pima', 'LA-002', 600);
  await ensureTransformation('pima', 'SPINNING', hil, ['LA-001', 'LA-002'], [
    { name: 'H1', materialType: 'Hilo peinado', quantityKg: 600 },
    { name: 'H2', materialType: 'Hilo peinado', quantityKg: 450 },
  ]);
  await ensureTransfer('pima', 'andina', ['H1', 'H2']);
  await ensureTransformation('andina', 'WEAVING', tel, ['H1'], [{ name: 'T1', materialType: 'Tela jersey', quantityKg: 500 }]);
  await ensureTransfer('andina', 'indigo', ['T1']);
  await ensureTransformation('indigo', 'DYEING', tin, ['T1'], [{ name: 'TT1', materialType: 'Tela jersey', quantityKg: 420 }]);

  // C) A y B son dos genealogías independientes: dos bloques en el selector.
  await summary();
}

async function summary() {
  const families = [
    { title: 'A · división y transferencia parcial', roots: ['LA-900'], names: ['LA-900', 'LA-900-1', 'LA-900-2', 'LA-900-3'] },
    { title: 'B · cadena completa', roots: ['LA-001', 'LA-002'], names: ['LA-001', 'LA-002', 'H1', 'H2', 'T1', 'TT1'] },
  ];
  console.log('\nEsperando a que Trazabilidad reciba los eventos de Kafka…');
  for (const { title, roots, names } of families) {
    const lots = await Promise.all(names.map(need));
    await waitFor('genealogía ' + title, async () => {
      // El linaje de un lote no trae las demás entradas de una mezcla: se une el de cada raíz.
      const nodes = new Map();
      for (const root of roots) {
        const id = lots.find((l) => l.name === root).id;
        const graph = await api('GET', `/traceability/batches/${id}/lineage`, sessions.pima.operator);
        if (!graph.complete) return false;
        graph.nodes.forEach((n) => nodes.set(n.id, n));
      }
      return lots.every((l) => nodes.get(l.id)?.companyId === sessions[l.owner].id);
    }, 180);
    console.log('\n' + title);
    for (const lot of lots)
      console.log(`  ${lot.name.padEnd(9)} ${lot.traceabilityId}  ${String(lot.quantityKg).padStart(5)} kg  ${sessions[lot.owner].name}`);
  }
  console.log('\nListo. Entra con un usuario de Hilandería Pima y abre ' + appUrl + '/trazabilidad');
}

if (isMain) {
  try {
    if (createAccounts) await ensureAccounts();
    await seed();
  } catch (error) {
    fail(error.message);
  }
}

export { COMPANIES, all, api, appUrl, createAccounts, ensureAccounts, fail, openSessions, sessions, sleep, waitFor };
