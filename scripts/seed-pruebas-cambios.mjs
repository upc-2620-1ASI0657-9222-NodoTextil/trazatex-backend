#!/usr/bin/env node
// Escenarios para revisar a mano los cambios de esta rama. SOLO entorno local (hereda la protección del seed base).
// Es idempotente: cada lote se identifica por su nombre y solo se hace lo que falte. Nunca deshace lo que ya
// se probó a mano; para volver a empezar hay que borrar los volúmenes del proyecto local (ver la guía).
//
//   node scripts/seed-pruebas-cambios.mjs                  con las cuentas que ya existen
//   node scripts/seed-pruebas-cambios.mjs --crear-cuentas  además crea las empresas y cuentas que falten
//
// Las contraseñas se leen de demo/.local/cuentas-demo.json (o DEMO_PASSWORDS_FILE). No se imprimen.
import {
  COMPANIES, all, api, appUrl, createAccounts, ensureAccounts, fail, openSessions, sessions, waitFor,
} from './seed-genealogia-demo.mjs';

const KEYS = Object.keys(COMPANIES);
const user = (company, role) => COMPANIES[company].people[role === 'admin' ? 0 : 1].split(':')[0];

// ---------- inventario (en caché para no gastar el límite de peticiones) ----------
const cache = new Map();
const forget = () => cache.clear();
async function cached(key, load) {
  if (!cache.has(key)) cache.set(key, await load());
  return cache.get(key);
}
const batchesOf = (company) => cached('batches/' + company, () => all('/batches', sessions[company].operator));
async function findLot(name) {
  for (const company of KEYS) {
    const lot = (await batchesOf(company)).find((b) => b.name === name);
    if (lot) return { ...lot, owner: company };
  }
}
const need = async (name) => (await findLot(name)) ?? fail('No se encontró el lote ' + name);
const transfersOf = (company) => cached('transfers/' + company, () => all('/transfers', sessions[company].operator));
const controlsOf = (company) => cached('controls/' + company, () => all('/quality/controls', sessions[company].admin));
const failuresOf = (company) => cached('failures/' + company, () => all('/quality/failures', sessions[company].admin));

// La propagación entre servicios es asíncrona: se reintenta lo que todavía no está listo (404 o 409).
const eventually = (what, action) => waitFor(what, async () => {
  try {
    return (await action()) ?? true;
  } catch (error) {
    if (![404, 409].includes(error.status)) fail(error.message);
    return false;
  }
}, 120);

// ---------- producción ----------
const PIMA_ALGODON = [{ name: 'Algodón Pima', percentage: 100 }];
const TRIO = [{ name: 'Algodón Pima', percentage: 50 }, { name: 'Alpaca', percentage: 30 }, { name: 'Lana', percentage: 20 }];

async function ensureLot(company, name, quantityKg, extra = {}) {
  if (await findLot(name)) return;
  await api('POST', '/batches', sessions[company].operator, {
    name, quantityKg, materialType: 'Fibra de algodón Pima', composition: PIMA_ALGODON, origin: 'Piura',
    supplierName: 'Cooperativa Piura', receptionCharacteristics: 'Lote de pruebas', ...extra,
  });
  forget();
}
async function ensureSplit(company, parentName, children) {
  if (await findLot(children[0].name)) return;
  const parent = await need(parentName);
  if (parent.phase === 'SPLIT') return;
  await api('POST', `/batches/${parent.id}/split`, sessions[company].operator, { children });
  forget();
}
async function ensureTransfer(from, to, names, outcome = 'ACCEPTED') {
  const lots = [];
  for (const name of names) lots.push(await need(name));
  const ids = lots.map((l) => l.id);
  const existing = (await transfersOf(from))
    .filter((t) => t.targetCompanyId === sessions[to].id && ids.every((id) => t.batchIds.includes(id)));
  if (existing.some((t) => t.status === outcome)) return;
  let transfer = existing.find((t) => t.status === 'PENDING');
  if (!transfer) {
    if (lots.some((l) => l.owner !== from)) return; // ya se movió a mano
    await eventually('que ' + names.join(', ') + ' se pueda transferir', async () => {
      transfer = await api('POST', '/transfers', sessions[from].operator, { targetCompanyId: sessions[to].id, batchIds: ids });
    });
    forget();
  }
  if (outcome === 'ACCEPTED') await api('POST', `/transfers/${transfer.id}/accept`, sessions[to].admin);
  if (outcome === 'REJECTED') {
    await api('POST', `/transfers/${transfer.id}/reject`, sessions[to].admin, { reason: 'Humedad fuera de rango (dato de pruebas)' });
  }
  forget();
}
async function ensureMachine(company, internalCode, name, type, status = 'ACTIVE') {
  const { admin } = sessions[company];
  const machines = await cached('machines/' + company, () => api('GET', '/machines', admin));
  let machine = machines.find((m) => m.internalCode === internalCode);
  if (!machine) {
    machine = await api('POST', '/machines', admin, { internalCode, name, type });
    forget();
  }
  if (machine.status !== status && status !== 'ACTIVE') {
    await api('PATCH', `/machines/${machine.id}/status`, admin, { status });
    forget();
  }
  return machine;
}
async function ensureTransformation(company, type, machine, inputNames, outputs, wasteKg) {
  if (await findLot(outputs[0].name)) return;
  const { operator } = sessions[company];
  const ids = [];
  for (const name of inputNames) ids.push((await need(name)).id);
  let process = (await all('/transformations', operator))
    .find((t) => !t.endTime && ids.every((id) => t.inputs.some((i) => i.batchId === id)));
  if (!process) {
    await eventually('que ' + inputNames.join(', ') + ' se pueda transformar', async () => {
      process = await api('POST', '/transformations', operator, { type, machineId: machine.id, batchIds: ids });
    });
  }
  await api('POST', `/transformations/${process.id}/complete`, operator,
    { outputs, wasteKg, wasteReason: wasteKg ? 'Retazos y borra (dato de pruebas)' : '' });
  forget();
}

// ---------- calidad ----------
async function activeControl(company, batchId) {
  forget();
  return (await controlsOf(company)).find((c) => c.batchId === batchId && !c.endDate && c.status !== 'CANCELLED');
}
/** Control completo sobre un lote que todavía no se revisó. */
async function ensureControl(company, name, passes) {
  const lot = await need(name);
  const { admin } = sessions[company];
  const finished = (await controlsOf(company)).some((c) => c.batchId === lot.id && c.status === 'FINISHED');
  if (finished) return;
  let control = await activeControl(company, lot.id);
  if (!control) {
    await eventually('control de calidad de ' + name, async () => {
      await api('POST', `/quality/batches/${lot.id}/controls`, admin, {});
    });
  }
  control = await waitFor('control en curso de ' + name, async () => {
    const found = await activeControl(company, lot.id);
    return found?.status === 'IN_PROGRESS' && found;
  }, 120);
  if (!control.tests.length) {
    await eventually('prueba de ' + name, () => api('POST', `/quality/controls/${control.id}/tests`, admin, {
      criterionName: passes ? 'Longitud de fibra' : 'Humedad', expectedValue: passes ? '34' : '8',
      obtainedValue: passes ? '35' : '14', unit: passes ? 'mm' : '%', testResult: passes ? 'CONFORMING' : 'FAILED',
    }));
  }
  await eventually('cierre del control de ' + name, () => api('POST', `/quality/controls/${control.id}/finish`, admin));
  await waitFor('resultado del control de ' + name, async () => {
    forget();
    return (await controlsOf(company)).find((c) => c.id === control.id)?.status === 'FINISHED';
  }, 120);
}
async function failureOf(company, name) {
  const lot = await need(name);
  return waitFor('falla de ' + name, async () => {
    forget();
    return (await failuresOf(company)).find((f) => f.batchId === lot.id);
  }, 120);
}
async function ensureFailed(company, name, rootCause) {
  await ensureControl(company, name, false);
  const failure = await failureOf(company, name);
  if (rootCause && failure.status === 'OPEN' && !failure.rootCause) {
    await eventually('registro de la falla de ' + name, () => api('PUT', `/quality/failures/${failure.id}`,
      sessions[company].admin, { rootCause, affectedQtyKg: 20, observations: 'Dato de pruebas' }));
    forget();
  }
  return failureOf(company, name);
}
async function ensureReevaluation(company, name, rootCause) {
  const failure = await ensureFailed(company, name, rootCause);
  const lot = await need(name);
  if (failure.status !== 'OPEN' || lot.qualityStatus === 'PENDING_REEVALUATION') return;
  await eventually('envío a reevaluación de ' + name,
    () => api('POST', `/quality/failures/${failure.id}/reevaluation`, sessions[company].admin));
  forget();
}
async function ensureDiscarded(company, name, rootCause) {
  const failure = await ensureFailed(company, name, rootCause);
  if (failure.status !== 'OPEN') return;
  if (!failure.discardPending) {
    await eventually('descarte de ' + name,
      () => api('POST', `/quality/failures/${failure.id}/discard`, sessions[company].admin));
  }
  await waitFor('confirmación del descarte de ' + name, async () => (await failureOf(company, name)).status === 'CONFIRMED', 120);
  forget();
}

// ---------- escenarios ----------
const machines = {};
async function ensureMachines() {
  const plan = {
    pima: ['HIL-01', 'Continua de anillos', 'Hiladora', 'HIL'],
    andina: ['TEL-01', 'Telar circular', 'Telar', 'TEL'],
    indigo: ['TIN-01', 'Barca de teñido', 'Teñidora', 'TIN'],
    valle: ['TEJ-01', 'Tejedora rectilínea', 'Tejedora', 'TEJ'],
  };
  const spare = {
    pima: ['Mechera antigua', 'Hiladora de reserva'],
    andina: ['Telar antiguo', 'Telar de reserva'],
    indigo: ['Autoclave antigua', 'Jigger de reserva'],
    valle: ['Cortadora antigua', 'Remalladora libre'],
  };
  for (const company of KEYS) {
    const [code, name, type, prefix] = plan[company];
    machines[company] = await ensureMachine(company, code, name, type);
    await ensureMachine(company, prefix + '-INA', spare[company][0], type, 'INACTIVE');
    await ensureMachine(company, prefix + '-LIB', spare[company][1], type);
  }
}

async function fullChain() {
  await ensureLot('pima', 'Fibra Cadena', 800);
  await ensureTransformation('pima', 'SPINNING', machines.pima, ['Fibra Cadena'],
    [{ name: 'Hilo Cadena', materialType: 'Hilo peinado', quantityKg: 700 }], 40);
  await ensureTransfer('pima', 'andina', ['Hilo Cadena']);
  await ensureTransformation('andina', 'WEAVING', machines.andina, ['Hilo Cadena'],
    [{ name: 'Tela Cadena', materialType: 'Tela jersey', quantityKg: 640 }], 20);
  await ensureTransfer('andina', 'indigo', ['Tela Cadena']);
  await ensureTransformation('indigo', 'DYEING', machines.indigo, ['Tela Cadena'],
    [{ name: 'Tela Teñida', materialType: 'Tela jersey teñida', quantityKg: 600 }], 10);
  await ensureTransfer('indigo', 'valle', ['Tela Teñida']);
}

async function splitInThree() {
  await ensureLot('pima', 'Fibra Rumbos', 900);
  await ensureSplit('pima', 'Fibra Rumbos', ['Lote Norte', 'Lote Centro', 'Lote Sur'].map((name) => ({ name, quantityKg: 300 })));
  await ensureTransfer('pima', 'andina', ['Lote Norte', 'Lote Centro']);
}

async function failures() {
  await ensureLot('pima', 'Fibra Con Falla', 250);
  await ensureFailed('pima', 'Fibra Con Falla');
  await ensureLot('pima', 'Fibra Reevaluar', 260);
  await ensureReevaluation('pima', 'Fibra Reevaluar', 'Longitud de fibra corta');
}

async function derivedAndDiscarded() {
  await ensureLot('pima', 'Fibra Origen', 600);
  await ensureSplit('pima', 'Fibra Origen',
    ['Rama Descartada', 'Rama Andina', 'Rama Indigo'].map((name) => ({ name, quantityKg: 200 })));
  await ensureTransfer('pima', 'andina', ['Rama Andina']);
  await ensureTransfer('pima', 'indigo', ['Rama Indigo']);
  await ensureDiscarded('pima', 'Rama Descartada', 'Contaminación con fibra ajena');
  await waitFor('posibles fallas derivadas en Andina e Índigo (hasta 2 min)', async () => {
    forget();
    const derived = [await need('Rama Andina'), await need('Rama Indigo')];
    return derived.every((l) => l.qualityStatus === 'POTENTIAL_DERIVED_FAILURE');
  }, 150);
}

async function transfers() {
  await ensureLot('pima', 'Envio Pend A', 120);
  await ensureLot('pima', 'Envio Pend B', 130);
  await ensureTransfer('pima', 'andina', ['Envio Pend A', 'Envio Pend B'], 'PENDING');
  await ensureLot('pima', 'Envio Rech A', 140);
  await ensureLot('pima', 'Envio Rech B', 150);
  await ensureTransfer('pima', 'indigo', ['Envio Rech A', 'Envio Rech B'], 'REJECTED');
}

async function compositions() {
  const mezcla = { composition: TRIO, materialType: 'Fibra mezcla andina', supplierName: 'Comunidad Puno', origin: 'Puno' };
  await ensureLot('pima', 'Mezcla Trio 1', 320, mezcla);
  await ensureLot('pima', 'Mezcla Trio 2', 330, mezcla);
  await ensureLot('andina', 'Mezcla Andina', 210, mezcla);
}

async function analytics() {
  await ensureLot('pima', 'Fibra QA 1', 100);
  await ensureControl('pima', 'Fibra QA 1', true);
  await ensureLot('pima', 'Fibra QA 2', 110);
  await ensureControl('pima', 'Fibra QA 2', true);
  await ensureLot('pima', 'Fibra QA Falla', 90);
  await ensureFailed('pima', 'Fibra QA Falla', 'Humedad alta');

  const others = [
    ['andina', 'Hilo Andina', 'WEAVING', 'Tela Andina', 'Hilo Andina QA', 'Tensión irregular'],
    ['indigo', 'Crudo Indigo', 'DYEING', 'Teñido Indigo', 'Crudo Indigo QA', 'Tono desigual'],
    ['valle', 'Hilo Valle', 'WEAVING', 'Tela Valle', 'Hilo Valle QA', 'Manchas de aceite'],
  ];
  const raw = { materialType: 'Hilo peinado', supplierName: 'Hilandería Pima', origin: 'Lima' };
  for (const [company, input, type, output, qa, cause] of others) {
    await ensureLot(company, input, 300, raw);
    await ensureTransformation(company, type, machines[company], [input],
      [{ name: output, materialType: 'Tela jersey', quantityKg: 255 }], 15);
    await ensureControl(company, output, true);
    await ensureLot(company, qa, 80, raw);
    await ensureFailed(company, qa, cause);
  }
  await ensureLot('valle', 'Retorno Valle', 70, raw);
  await ensureTransfer('valle', 'andina', ['Retorno Valle']);
}

// ---------- resumen ----------
const STATUS = {
  NOT_REVIEWED: 'No revisado', CONFORMING: 'Conforme', FAILED: 'Con falla',
  PENDING_REEVALUATION: 'Por reevaluar', POTENTIAL_DERIVED_FAILURE: 'Posible falla derivada',
};
const PHASE = {
  AVAILABLE: 'Disponible', IN_TRANSFORMATION: 'En transformación', IN_TRANSFER: 'En transferencia',
  IN_QUALITY_CONTROL: 'En control', PROCESSED: 'Procesado', SPLIT: 'Dividido', DISCARDED: 'Descartado',
};

async function summary() {
  const scenarios = [
    ['1. Cadena de 4 empresas (puntos 3, 6)', ['Fibra Cadena', 'Hilo Cadena', 'Tela Cadena', 'Tela Teñida']],
    ['2. División en 3 hijos (puntos 3, 8)', ['Fibra Rumbos', 'Lote Norte', 'Lote Centro', 'Lote Sur']],
    ['3. Falla pendiente de decisión (puntos 0/1)', ['Fibra Con Falla']],
    ['4. En reevaluación (puntos 0/1)', ['Fibra Reevaluar']],
    ['5. Posible falla derivada sin control (puntos 0/1, 6)', ['Rama Andina', 'Rama Indigo']],
    ['6. Lote descartado (puntos 0/1)', ['Rama Descartada']],
    ['7. Transferencia pendiente con 2 lotes (punto 9)', ['Envio Pend A', 'Envio Pend B']],
    ['7. Transferencia rechazada con 2 lotes (punto 9)', ['Envio Rech A', 'Envio Rech B']],
    ['8. Composición de 3 componentes (puntos 5, 11)', ['Mezcla Trio 1', 'Mezcla Trio 2', 'Mezcla Andina']],
    ['9. Datos de analítica (punto 10)', ['Fibra QA 1', 'Fibra QA Falla', 'Tela Andina', 'Teñido Indigo', 'Tela Valle']],
  ];
  forget();
  console.log('\n=== RESUMEN DE ESCENARIOS (' + appUrl + ') ===');
  for (const [title, names] of scenarios) {
    console.log('\n' + title);
    for (const name of names) {
      const lot = await need(name);
      console.log(`  ${name.padEnd(17)} ${sessions[lot.owner].name.padEnd(20)} ${(PHASE[lot.phase] ?? lot.phase).padEnd(18)} `
        + `${(STATUS[lot.qualityStatus] ?? lot.qualityStatus).padEnd(23)} admin ${user(lot.owner, 'admin')} · operario ${user(lot.owner, 'operator')}`);
    }
  }
  console.log('\n7. Transferencia aceptada con 2 lotes: «Lote Norte» y «Lote Centro» (Pima → Andina); admin martin.s o carlos.r.');
  console.log('\n10. Maquinaria por empresa (activa en uso, «-INA» inactiva, «-LIB» activa sin uso):');
  for (const company of KEYS) {
    const list = await api('GET', '/machines', sessions[company].admin);
    console.log(`  ${sessions[company].name.padEnd(20)} ${list.map((m) => m.name + ' [' + m.internalCode + ']').join(' · ')}`
      + `   (admin ${user(company, 'admin')})`);
  }
  console.log('\nEl correo de cada usuario es <usuario>@upc.pe; las contraseñas están en tu archivo local de cuentas demo.');
}

try {
  if (createAccounts) await ensureAccounts();
  await openSessions();
  await waitFor('empresas visibles en Producción', async () => {
    const recipients = await all('/transfers/recipients', sessions.pima.operator);
    return ['andina', 'indigo', 'valle'].every((key) => recipients.some((r) => r.id === sessions[key].id));
  });
  for (const [title, step] of [
    ['maquinaria', ensureMachines], ['cadena completa', fullChain], ['división en tres', splitInThree],
    ['fallas', failures], ['falla derivada y descarte', derivedAndDiscarded], ['transferencias', transfers],
    ['composiciones', compositions], ['analítica', analytics],
  ]) {
    console.log('Preparando: ' + title + '…');
    await step();
  }
  await summary();
} catch (error) {
  fail(error.message);
}
