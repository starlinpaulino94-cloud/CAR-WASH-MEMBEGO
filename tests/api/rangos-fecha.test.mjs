/**
 * Rangos de fecha, con el reloj en la mano.
 * Ejecutar: node --import tsx --test tests/api/rangos-fecha.test.mjs
 *
 * La prueba que importa es la de las 21:30: la versión anterior serializaba
 * con toISOString() (UTC) y a esa hora, en República Dominicana, «Hoy» ya era
 * mañana. El dueño que miraba las ventas al cerrar veía cero.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

const { rangoDeFechas, describirRango, ymdLocal } = await import('../../src/lib/rangosFecha.ts')

// Las 21:30 del 11/09/2026 en el huso del proceso. La prueba corre con
// TZ=America/Santo_Domingo en CI y localmente da igual el huso: lo que se
// comprueba es que el resultado use los componentes LOCALES de esta fecha.
const NOCHE = new Date(2026, 8, 11, 21, 30, 0)

test('«Hoy» a las 21:30 sigue siendo hoy, no mañana', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'hoy' }, NOCHE),
    { desde: '2026-09-11', hasta: '2026-09-11' })
})

test('«Ayer» es el día anterior completo', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'ayer' }, NOCHE),
    { desde: '2026-09-10', hasta: '2026-09-10' })
})

test('«Últimos 7 días» incluye hoy y seis días atrás', () => {
  assert.deepEqual(rangoDeFechas({ preset: '7dias' }, NOCHE),
    { desde: '2026-09-05', hasta: '2026-09-11' })
})

test('«Este mes» va del 1 a hoy', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'este_mes' }, NOCHE),
    { desde: '2026-09-01', hasta: '2026-09-11' })
})

test('«Mes anterior» es agosto entero', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'mes_anterior' }, NOCHE),
    { desde: '2026-08-01', hasta: '2026-08-31' })
})

test('«Mes anterior» en enero cruza de año', () => {
  const enero = new Date(2027, 0, 5, 9, 0, 0)
  assert.deepEqual(rangoDeFechas({ preset: 'mes_anterior' }, enero),
    { desde: '2026-12-01', hasta: '2026-12-31' })
})

test('«Ayer» el 1 de marzo tras febrero bisiesto da 29/02', () => {
  const m1 = new Date(2028, 2, 1, 8, 0, 0)
  assert.deepEqual(rangoDeFechas({ preset: 'ayer' }, m1),
    { desde: '2028-02-29', hasta: '2028-02-29' })
})

test('fecha exacta: un solo día', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'fecha', desde: '2026-09-03' }, NOCHE),
    { desde: '2026-09-03', hasta: '2026-09-03' })
})

test('rango al revés se endereza en vez de quedar vacío', () => {
  assert.deepEqual(
    rangoDeFechas({ preset: 'rango', desde: '2026-09-10', hasta: '2026-09-01' }, NOCHE),
    { desde: '2026-09-01', hasta: '2026-09-10' })
})

test('rango sin fechas todavía: hoy, nunca un universo vacío', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'rango' }, NOCHE),
    { desde: '2026-09-11', hasta: '2026-09-11' })
})

test('mes concreto: entero, también febrero bisiesto', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'mes', mes: '2028-02' }, NOCHE),
    { desde: '2028-02-01', hasta: '2028-02-29' })
})

test('año concreto: del 1 de enero al 31 de diciembre', () => {
  assert.deepEqual(rangoDeFechas({ preset: 'anio', anio: 2025 }, NOCHE),
    { desde: '2025-01-01', hasta: '2025-12-31' })
})

test('ymdLocal nunca usa UTC', () => {
  assert.equal(ymdLocal(NOCHE), '2026-09-11')
})

test('describirRango: un día con nombre, un rango con dos fechas', () => {
  assert.equal(describirRango({ preset: 'hoy' }, NOCHE), 'Hoy, 11/09/2026')
  assert.equal(
    describirRango({ preset: 'rango', desde: '2026-09-01', hasta: '2026-09-10' }, NOCHE),
    '01/09/2026 – 10/09/2026')
  assert.equal(describirRango({ preset: 'fecha', desde: '2026-09-03' }, NOCHE), '03/09/2026')
})

// ─────────────────────────────────────────── La fecha escrita a mano
//
// El reporte impreso que dio origen a esto decía «Periodo: 14/12/0026 –
// 29/12/2026». Un <input type="date"> entrega `0026-12-14` a quien teclea el
// año como «26», y la pantalla consultaba desde el año 26: toda la historia.

const { normalizarFechaEscrita, anioAMedioEscribir } = await import('../../src/lib/rangosFecha.ts')

test('año de dos cifras es de este siglo: 0026 es 2026', () => {
  assert.equal(normalizarFechaEscrita('0026-12-14'), '2026-12-14')
  assert.equal(normalizarFechaEscrita('0026-12'), '2026-12')
  assert.equal(normalizarFechaEscrita('0026-12-14T08:30'), '2026-12-14T08:30')
})

test('una fecha bien escrita no se toca', () => {
  assert.equal(normalizarFechaEscrita('2026-12-14'), '2026-12-14')
  assert.equal(normalizarFechaEscrita('2028-02-29'), '2028-02-29')
})

test('año fuera de rango no es una fecha', () => {
  assert.equal(normalizarFechaEscrita('0202-12-14'), null)   // a medio teclear 2026
  assert.equal(normalizarFechaEscrita('1026-12-14'), null)
  assert.equal(normalizarFechaEscrita('20261-12-14'), null)  // el año admite 6 cifras
  assert.equal(normalizarFechaEscrita('2101-01-01'), null)
})

test('lo que no es una fecha, tampoco', () => {
  for (const v of ['', null, undefined, 'hola', '2026-13-01', '2026-02-30', '2027-02-29', '2026-12T08:30'])
    assert.equal(normalizarFechaEscrita(v), null, String(v))
})

test('el año a medio teclear se reconoce', () => {
  for (const v of ['0002-12-14', '0020-12-14', '0202-12-14', '0026-12'])
    assert.equal(anioAMedioEscribir(v), true, v)
  assert.equal(anioAMedioEscribir('2026-12-14'), false)
  assert.equal(anioAMedioEscribir(''), false)
})

test('EL CASO DEL REPORTE: un rango con el año 0026 no llega al servidor', () => {
  const HOY = new Date(2026, 11, 29, 10, 28, 0)
  assert.deepEqual(
    rangoDeFechas({ preset: 'rango', desde: '0026-12-14', hasta: '2026-12-29' }, HOY),
    { desde: '2026-12-14', hasta: '2026-12-29' })
  assert.equal(
    describirRango({ preset: 'rango', desde: '0026-12-14', hasta: '2026-12-29' }, HOY),
    '14/12/2026 – 29/12/2026')
  assert.deepEqual(rangoDeFechas({ preset: 'fecha', desde: '0026-11-12' }, HOY),
    { desde: '2026-11-12', hasta: '2026-11-12' })
  assert.deepEqual(rangoDeFechas({ preset: 'mes', mes: '0026-11' }, HOY),
    { desde: '2026-11-01', hasta: '2026-11-30' })
})

test('un año a medias cuenta como «todavía no eligió»: hoy, nunca toda la historia', () => {
  const HOY = new Date(2026, 11, 29, 10, 28, 0)
  assert.deepEqual(rangoDeFechas({ preset: 'fecha', desde: '0202-11-12' }, HOY),
    { desde: '2026-12-29', hasta: '2026-12-29' })
  assert.deepEqual(rangoDeFechas({ preset: 'anio', anio: 26 }, HOY),
    { desde: '2026-01-01', hasta: '2026-12-31' })
})
