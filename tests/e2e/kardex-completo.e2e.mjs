/**
 * Ensayo de extremo a extremo: el Kardex exporta e imprime TODO lo filtrado.
 *
 * La avería que cubre: con 252 movimientos en el mes, «Exportar filtrado»
 * bajaba 200 y el papel decía «Movimientos: 200», con las sumas hechas sobre
 * esos 200 y sin avisar. La pantalla pedía páginas de 500, el servidor nunca
 * entrega más de 200 y la primera parecía la última.
 *
 * Los movimientos comparten hora de cuatro en cuatro, como las líneas de una
 * misma factura: así se comprueba de paso que ninguno sale dos veces.
 *
 * Mismo montaje que el resto de suites (reset.sh + PostgREST + proxy + preview).
 */

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const URL = 'http://127.0.0.1:4174/';
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(`  ${pass ? 'PASA ' : 'FALLA'}  ${name}${detail ? `  [${detail}]` : ''}`);
};

const sql = (q) =>
  execFileSync('psql', ['-h', process.env.PGHOST ?? '/tmp', '-p', process.env.PGPORT ?? '5433',
    '-U', process.env.PGUSER ?? 'postgres', '-d', 'membego_e2e', '-tA', '-c', q])
    .toString().trim();

sql(`
  insert into public.inventory_movements
    (company_id, branch_id, product_id, kind, qty_change, qty_before, qty_after, reason, created_by, created_at)
  select '11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',
         '55555555-5555-5555-5555-555555555555', 'ajuste', 1, 50, 51, 'KDX-' || g || '-fin',
         '66666666-6666-6666-6666-666666666666', now() - ((g / 4) || ' seconds')::interval
    from generate_series(1, 252) g;
`);
const HAY = Number(sql(`select count(*) from public.inventory_movements
  where company_id = '11111111-1111-1111-1111-111111111111'`));

const CHROMIUM = process.env.E2E_CHROMIUM ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const browser = await chromium.launch(existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {});
const ctx = await browser.newContext({ locale: 'es-DO', timezoneId: 'America/Santo_Domingo' });
const page = await ctx.newPage();

await page.goto(URL, { waitUntil: 'networkidle' });
await page.getByLabel('Correo electrónico').fill('dueno@example.com');
await page.getByLabel('Contraseña').fill('clave-de-prueba');
await page.getByRole('button', { name: /Entrar/ }).click();
await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: /^Inicio/ }).waitFor({ timeout: 15000 });
await page.locator('nav[aria-label="Módulos"]').getByRole('link', { name: /^Inventario/ }).click();
await page.locator('nav[aria-label="Submódulos"]').getByRole('link', { name: /^Movimientos/ }).click();
// «Todo el periodo»: que el cambio de día no deje movimientos fuera.
await page.locator('main').getByRole('button', { name: /^(Todo|Siempre|Histórico)/ }).first()
  .click({ timeout: 3000 }).catch(() => {});
await page.waitForTimeout(1500);

console.log(`\n[1] Exportar con ${HAY} movimientos`);
const descarga = page.waitForEvent('download', { timeout: 15000 });
await page.getByRole('button', { name: /^Exportar/ }).click();
const csv = readFileSync(await (await descarga).path(), 'utf8');
const motivos = csv.match(/KDX-\d+-fin/g) ?? [];
const lineas = csv.trim().split(/\r?\n/).length - 1;
check('el CSV trae todos los movimientos', lineas === HAY, `${lineas} de ${HAY}`);
check('los 252 sembrados, cada uno una vez', motivos.length === 252 && new Set(motivos).size === 252,
  `${motivos.length} líneas, ${new Set(motivos).size} distintas`);
check('y no se declara incompleto', !csv.includes('INCOMPLETO'));

console.log('\n[2] Imprimir');
await page.evaluate(() => { window.__imprimio = 0; window.print = () => { window.__imprimio++; }; });
await page.getByRole('button', { name: /^Imprimir/ }).click();
await page.waitForFunction(() => window.__imprimio > 0, null, { timeout: 15000 });
const filas = await page.locator('.print-report tbody tr').count();
const papel = await page.locator('.print-report').textContent();
check('el papel trae todas las líneas', filas === HAY, `${filas} de ${HAY}`);
const cifra = (papel.match(/Movimientos:\s*(\d+( de \d+)?)/) ?? [])[1];
check('y la cabecera dice cuántas son', cifra === String(HAY), cifra ?? 'sin cifra');
check('sin aviso de incompleto', !papel.includes('INCOMPLETO'));

await browser.close();

const failed = results.filter(r => !r.pass);
console.log(`\n${'='.repeat(62)}`);
console.log(`RESULTADO: ${results.length - failed.length}/${results.length} comprobaciones pasan`);
if (failed.length) { console.log('\nFALLOS:'); failed.forEach(f => console.log(`  - ${f.name}`)); process.exit(1); }
