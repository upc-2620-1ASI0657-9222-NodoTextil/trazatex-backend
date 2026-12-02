// Flujos de falla y formularios sobre los datos de scripts/seed-pruebas-cambios.mjs. Solo entorno local.
// No guarda nada: abre pantallas y diálogos y comprueba lo que se ofrece.
//   TRAZATEX_SEED_PRUEBAS=true npx playwright test e2e/cambios-seed.spec.ts --project=browser --no-deps
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const activo = process.env['TRAZATEX_SEED_PRUEBAS'] === 'true';
test.skip(!activo, 'Requiere el entorno local con los datos de scripts/seed-pruebas-cambios.mjs');
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const passwords = (): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.env['DEMO_PASSWORDS_FILE'] ?? resolve(__dirname, '../../demo/.local/cuentas-demo.json')), 'utf8'));

async function entrar(page: Page, request: APIRequestContext, user: string) {
  const email = user + '@upc.pe';
  const response = await request.post('/api/auth/login', { data: { email, password: passwords()[email] } });
  expect(response.ok(), 'inicio de sesión de ' + user).toBeTruthy();
  const session = await response.json();
  await page.addInitScript((value) => sessionStorage.setItem('trazatex.auth', value), JSON.stringify(session));
  const get = async (path: string) => (await request.get('/api' + path, { headers: { Authorization: 'Bearer ' + session.token } })).json();
  const lot = async (name: string) => (await get('/batches?size=100')).items.find((b: { name: string }) => b.name === name);
  return { get, lot };
}

test('lote con falla: panel de acciones, entrada «Fallas» y control con falla', async ({ page, request }) => {
  const { get, lot } = await entrar(page, request, 'carlos.r');
  const falla = await lot('Fibra Con Falla');
  await page.goto('/lotes/' + falla.traceabilityId);
  const panel = page.getByRole('region', { name: 'Acciones ante la falla' });
  await expect(panel.getByRole('button', { name: 'Ver en genealogía' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Reevaluar' })).toBeEnabled();
  await expect(panel.getByRole('button', { name: 'Descartar' })).toBeEnabled();

  await page.getByRole('complementary', { name: 'Navegación principal' }).getByRole('link', { name: 'Fallas', exact: true }).click();
  await expect(page).toHaveURL(/\/fallas$/);

  const control = (await get('/quality/controls?size=100')).items.find((c: { batchId: string }) => c.batchId === falla.id);
  await page.goto('/calidad/' + control.id);
  await expect(panel.getByRole('button', { name: 'Reevaluar' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Descartar' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Ir al apartado de fallas' })).toBeVisible();
  // «Descartar» lleva a la falla; sin causa registrada pide completarla antes (no guarda nada).
  await panel.getByRole('button', { name: 'Descartar' }).click();
  await expect(page.getByText('Código de falla:')).toBeVisible();
  await expect(page.getByText('Para descartar, registra primero la causa')).toBeVisible();
  await expect(page.getByLabel('Cantidad afectada (kg)')).toBeVisible();
});

test('en reevaluación: decisiones deshabilitadas con motivo y enlace a la reevaluación', async ({ page, request }) => {
  const { get, lot } = await entrar(page, request, 'carlos.r');
  const batch = await lot('Fibra Reevaluar');
  const falla = (await get('/quality/failures?size=100')).items.find((f: { batchId: string }) => f.batchId === batch.id);
  await page.goto('/fallas/' + falla.id);
  await expect(page.getByRole('button', { name: 'Enviar a reevaluación' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Descartar lote' })).toBeDisabled();
  await page.getByRole('link', { name: 'Ir a la reevaluación' }).click();
  await expect(page.getByRole('dialog').getByLabel('Lote a controlar')).toHaveValue(batch.traceabilityId);
});

test('posible falla derivada: «Evaluar» preselecciona el lote y «Descartar» queda deshabilitado', async ({ page, request }) => {
  const { lot } = await entrar(page, request, 'martin.s');
  const batch = await lot('Rama Andina');
  await page.goto('/lotes/' + batch.traceabilityId);
  const panel = page.getByRole('region', { name: 'Acciones ante la falla' });
  await expect(panel.getByRole('button', { name: 'Descartar' })).toBeDisabled();
  await expect(panel).toContainText('Primero evalúalo; si el control sale con falla podrás descartarlo');
  await panel.getByRole('button', { name: 'Evaluar', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('Lote a controlar')).toHaveValue(batch.traceabilityId);
});

test('el operario ve el estado y la explicación, sin botones de decisión', async ({ page, request }) => {
  const { lot } = await entrar(page, request, 'diego.t');
  const batch = await lot('Rama Andina');
  await page.goto('/lotes/' + batch.traceabilityId);
  const panel = page.getByRole('region', { name: 'Acciones ante la falla' });
  await expect(panel).toContainText('Solo el Administrador de Empresa');
  await expect(panel.getByRole('button', { name: /Evaluar|Reevaluar|Descartar/ })).toHaveCount(0);
});

test('formularios: pesos de 0,1 en 0,1, sugerencia con Tab y composición', async ({ page, request }) => {
  await entrar(page, request, 'brigitte.c');
  await page.goto('/lotes');
  await page.getByRole('button', { name: 'Registrar lote', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const kilos = dialog.getByLabel('Cantidad (kg)');
  await expect(kilos).toHaveAttribute('min', '0.1');
  await expect(kilos).toHaveAttribute('step', '0.1');

  const proveedor = dialog.getByLabel(/Proveedor/);
  await proveedor.click();
  await proveedor.pressSequentially('comu');
  await expect(proveedor).toHaveValue('comu');
  await proveedor.press('Tab');
  await expect(proveedor).toHaveValue('Comunidad Puno');

  await kilos.fill('50');
  await dialog.getByLabel('Origen geográfico').fill('Puno');
  await dialog.getByLabel('Características técnicas de recepción').fill('Prueba sin guardar');
  await dialog.getByRole('button', { name: 'Continuar' }).click();
  await dialog.getByRole('button', { name: 'Agregar componente' }).click();
  const segundo = dialog.getByLabel('Porcentaje 2');
  await expect(segundo).toHaveAttribute('step', '1');
  await expect(segundo).toHaveAttribute('min', '1');
  await segundo.pressSequentially('30');
  await expect(dialog.getByLabel('Porcentaje 1')).toHaveValue('70');
  await dialog.getByLabel('Porcentaje 1').fill('60');
  await expect(segundo).toHaveValue('30');
});

test('división: exige un nombre distinto para cada hijo', async ({ page, request }) => {
  const { lot } = await entrar(page, request, 'brigitte.c');
  await page.goto('/lotes/' + (await lot('Lote Sur')).traceabilityId);
  await page.getByRole('button', { name: 'Dividir', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const continuar = dialog.getByRole('button', { name: 'Continuar' });
  await continuar.click();
  await expect(continuar).toBeDisabled();
  await dialog.getByLabel('Nombre hijo 1').fill('Sur A');
  await dialog.getByLabel('Nombre hijo 2').fill('sur a');
  await expect(continuar).toBeDisabled();
  await dialog.getByLabel('Nombre hijo 2').fill('Sur B');
  await expect(continuar).toBeEnabled();
});
