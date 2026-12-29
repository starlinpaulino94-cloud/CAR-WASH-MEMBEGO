/**
 * Rangos de fecha de toda la aplicación.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * POR QUÉ EXISTE (y por qué sustituye a reportRanges.ts)
 *
 * Había TRES implementaciones de rangos —reportRanges.ts, una copia local en
 * Auditoría y la quincena de Comisiones— y la principal tenía un error grave:
 * construía las fechas en hora local y las serializaba con toISOString(), que
 * es UTC. En República Dominicana (UTC−4), a partir de las 20:00 el día UTC ya
 * es mañana: el dueño que miraba «Hoy» a las 9 de la noche veía las ventas de
 * un día que no había empezado — es decir, CERO. Reproducido con reloj fijo
 * antes de escribir esto.
 *
 * La regla de este módulo: las fechas se arman SIEMPRE con los componentes
 * locales (getFullYear/getMonth/getDate). toISOString() está prohibido aquí.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * QUÉ ES UN RANGO
 *
 * Un par {desde, hasta} de fechas YYYY-MM-DD, ambas inclusive, en el día
 * OPERATIVO del negocio. El servidor es quien convierte esos días a instantes
 * usando la zona horaria de la empresa; este módulo no toca zonas.
 *
 * Todas las funciones aceptan `hoy` como parámetro para poder probarse con
 * reloj fijo. En producción se omite y vale el reloj real.
 */

export type PresetFecha =
  | 'hoy' | 'ayer' | '7dias' | 'este_mes' | 'mes_anterior'
  | 'fecha'      // un día concreto
  | 'rango'      // desde–hasta libres
  | 'mes'        // un mes concreto (YYYY-MM)
  | 'anio';      // un año concreto

export interface SeleccionFecha {
  preset: PresetFecha;
  /** Para 'fecha' (se usa como día único) y para 'rango'. */
  desde?: string;
  hasta?: string;
  /** Para 'mes': 'YYYY-MM'. */
  mes?: string;
  /** Para 'anio'. */
  anio?: number;
}

export interface RangoFechas { desde: string; hasta: string }

export const PRESETS_RAPIDOS: { id: PresetFecha; label: string }[] = [
  { id: 'hoy', label: 'Hoy' },
  { id: 'ayer', label: 'Ayer' },
  { id: '7dias', label: 'Últimos 7 días' },
  { id: 'este_mes', label: 'Este mes' },
  { id: 'mes_anterior', label: 'Mes anterior' }
];

export const PRESETS_LIBRES: { id: PresetFecha; label: string }[] = [
  { id: 'fecha', label: 'Fecha exacta' },
  { id: 'rango', label: 'Rango' },
  { id: 'mes', label: 'Mes' },
  { id: 'anio', label: 'Año' }
];

const pad = (n: number) => String(n).padStart(2, '0');

/** YYYY-MM-DD con los componentes LOCALES. Nunca toISOString: eso es UTC. */
export const ymdLocal = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * Los años que este sistema acepta en una fecha escrita a mano.
 *
 * No es una regla del negocio sino una barrera contra el teclado: ninguna
 * venta, nómina ni cita de este lavadero es anterior al 2000 ni posterior al
 * 2100, así que una fecha fuera de ahí es siempre un dedazo.
 */
export const ANIO_MINIMO = 2000;
export const ANIO_MAXIMO = 2100;

/**
 * Lo que el usuario QUISO escribir en un campo de fecha.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUÉ EXISTE
 *
 * Un `<input type="date">` acepta el año con los dígitos que se tecleen. Quien
 * escribe «14/12/26» —como se escribe una fecha en cualquier papel— no obtiene
 * el 2026 sino el AÑO 26: el navegador entrega `0026-12-14`. La pantalla lo
 * tomaba tal cual y el reporte salía «del 14/12/0026 al 29/12/2026», es decir,
 * con TODA la historia del negocio, mientras quien lo imprimía creía estar
 * viendo quince días. Reproducido con un navegador real antes de escribir esto.
 *
 * Y hay un segundo efecto: mientras se teclea «2026» el navegador va
 * entregando `0002`, `0020`, `0202`… cada uno una fecha «completa».
 *
 * LA REGLA
 *
 *   · año de uno o dos dígitos → es del siglo actual: 26 es 2026.
 *   · año fuera de [ANIO_MINIMO, ANIO_MAXIMO] → no es una fecha: null.
 *   · día que no existe (31 de febrero) → null.
 *
 * Acepta las tres formas que entregan los campos nativos: `YYYY-MM-DD` (date),
 * `YYYY-MM` (month) y `YYYY-MM-DDTHH:MM` (datetime-local). Devuelve la misma
 * forma, con el año de cuatro dígitos, o null si no hay fecha que rescatar.
 */
export function normalizarFechaEscrita(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const m = /^(\d{1,6})-(\d{2})(?:-(\d{2}))?(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.exec(valor.trim());
  if (!m) return null;
  let anio = Number(m[1]);
  const mes = Number(m[2]);
  const diaDelMes = m[3] === undefined ? null : Number(m[3]);
  // Una hora sin día no es ninguna de las tres formas.
  if (m[4] !== undefined && diaDelMes === null) return null;
  if (anio < 100) anio += 2000;
  if (anio < ANIO_MINIMO || anio > ANIO_MAXIMO) return null;
  if (mes < 1 || mes > 12) return null;
  if (diaDelMes !== null) {
    const ultimo = new Date(anio, mes, 0).getDate();
    if (diaDelMes < 1 || diaDelMes > ultimo) return null;
  }
  return `${anio}-${pad(mes)}${diaDelMes === null ? '' : `-${pad(diaDelMes)}`}${m[4] ?? ''}`;
}

/**
 * ¿Sigue el usuario tecleando el año? El navegador entrega `0002`, `0020` y
 * `0202` camino de `2026`. Mientras el año no tenga cuatro cifras de verdad no
 * se puede saber si «0020» es el año 20 o el principio del 2026, así que quien
 * recibe el valor espera a que el campo pierda el foco para interpretarlo.
 */
export function anioAMedioEscribir(valor: string): boolean {
  const m = /^(\d{1,6})-/.exec(valor);
  return !!m && Number(m[1]) < 1000;
}

const dia = (base: Date, delta: number): Date => {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  d.setDate(d.getDate() + delta);
  return d;
};

/**
 * El {desde, hasta} de una selección. Para los presets libres sin datos aún
 * (el usuario acaba de cambiar a «Rango» y no eligió fechas) devuelve el día
 * de hoy: una pantalla nunca se queda sin universo mientras se decide.
 */
export function rangoDeFechas(sel: SeleccionFecha, hoy: Date = new Date()): RangoFechas {
  const hoyStr = ymdLocal(hoy);
  switch (sel.preset) {
    case 'hoy':
      return { desde: hoyStr, hasta: hoyStr };
    case 'ayer': {
      const a = ymdLocal(dia(hoy, -1));
      return { desde: a, hasta: a };
    }
    case '7dias':
      return { desde: ymdLocal(dia(hoy, -6)), hasta: hoyStr };
    case 'este_mes':
      return { desde: ymdLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta: hoyStr };
    case 'mes_anterior':
      return {
        desde: ymdLocal(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)),
        hasta: ymdLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 0))
      };
    // Las fechas libres pasan SIEMPRE por normalizarFechaEscrita, venga de
    // donde venga la selección: un año 0026 no puede llegar al servidor ni
    // aunque una pantalla se salte el campo compartido. Lo que no es una fecha
    // cuenta como «todavía no eligió», igual que el vacío.
    case 'fecha': {
      const f = normalizarFechaEscrita(sel.desde) ?? hoyStr;
      return { desde: f, hasta: f };
    }
    case 'rango': {
      const desde = normalizarFechaEscrita(sel.desde) ?? hoyStr;
      const hasta = normalizarFechaEscrita(sel.hasta) ?? desde;
      // Un rango al revés no revienta: se endereza. Equivocarse eligiendo no
      // puede dejar la pantalla en un estado sin datos e inexplicable.
      return desde <= hasta ? { desde, hasta } : { desde: hasta, hasta: desde };
    }
    case 'mes': {
      const [y, m] = (normalizarFechaEscrita(sel.mes) ?? `${hoy.getFullYear()}-${pad(hoy.getMonth() + 1)}`)
        .split('-').map(Number);
      return {
        desde: ymdLocal(new Date(y, (m || 1) - 1, 1)),
        hasta: ymdLocal(new Date(y, m || 1, 0))
      };
    }
    case 'anio': {
      const elegido = sel.anio ?? hoy.getFullYear();
      const y = elegido >= ANIO_MINIMO && elegido <= ANIO_MAXIMO ? elegido : hoy.getFullYear();
      return { desde: `${y}-01-01`, hasta: `${y}-12-31` };
    }
  }
}

const SOLO_FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Una fecha para mostrar o exportar, sin que se corra un día.
 *
 * La base guarda dos cosas distintas y las dos llegan como texto:
 *
 *   · un DÍA de calendario («2026-12-01»: la fecha de un gasto, un vencimiento).
 *     No tiene hora ni huso. `new Date('2026-12-01')` lo lee como medianoche en
 *     UTC, que en República Dominicana son las 8 p. m. del 30 de noviembre: la
 *     pantalla enseñaba el día anterior. Aquí se muestra tal cual, sin pasarlo
 *     por ningún huso.
 *   · un INSTANTE («2026-12-01T15:30:00+00:00»: cuándo se creó algo). Ese sí se
 *     convierte al huso del equipo, como siempre.
 *
 * Vacío o ilegible devuelve cadena vacía; quien llama pone su raya si la quiere.
 */
export function formatoFecha(
  valor: string | null | undefined,
  opciones: Intl.DateTimeFormatOptions = {}
): string {
  if (!valor) return '';
  const dia = SOLO_FECHA.exec(valor.trim());
  if (dia) {
    const fecha = new Date(Date.UTC(Number(dia[1]), Number(dia[2]) - 1, Number(dia[3])));
    return fecha.toLocaleDateString('es-DO', { ...opciones, timeZone: 'UTC' });
  }
  const instante = new Date(valor);
  return Number.isNaN(instante.getTime()) ? '' : instante.toLocaleDateString('es-DO', opciones);
}

const DMA = (iso: string): string => {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};

/**
 * El periodo en palabras, para cabeceras de pantalla y de impresión.
 * «Hoy, 11/09/2026» dice más que dos fechas iguales.
 */
export function describirRango(sel: SeleccionFecha, hoy: Date = new Date()): string {
  const r = rangoDeFechas(sel, hoy);
  const preset = [...PRESETS_RAPIDOS, ...PRESETS_LIBRES].find(p => p.id === sel.preset);
  if (r.desde === r.hasta) {
    const nombre = sel.preset === 'hoy' || sel.preset === 'ayer' ? `${preset?.label}, ` : '';
    return `${nombre}${DMA(r.desde)}`;
  }
  return `${DMA(r.desde)} – ${DMA(r.hasta)}`;
}

/** Cuánto va por delante de UTC una zona en un instante dado, en milisegundos. */
function desfaseDeZona(instante: Date, zona: string): number {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: zona, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(instante);
  const n = (tipo: string) => Number(partes.find(p => p.type === tipo)?.value ?? 0);
  const comoUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return comoUtc - Math.floor(instante.getTime() / 1000) * 1000;
}

/** El instante en que empieza un día del calendario (YYYY-MM-DD) en una zona. */
function inicioDelDiaEnZona(ymd: string, zona: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const medianocheUtc = Date.UTC(y, m - 1, d);
  // Dos pasadas: el desfase se mide en el instante supuesto y se corrige una
  // vez, por si ese día la zona cambia de hora.
  let instante = medianocheUtc - desfaseDeZona(new Date(medianocheUtc), zona);
  instante = medianocheUtc - desfaseDeZona(new Date(instante), zona);
  return new Date(instante);
}

/**
 * Un rango de DÍAS convertido en los dos instantes que lo delimitan en la zona
 * del negocio: el primero del día `desde` y el último del día `hasta`.
 *
 * Es para filtrar una columna de fecha y hora. Mandar «2026-12-28T00:00:00» sin
 * zona deja que el servidor (UTC) decida qué medianoche es: la venta de las
 * 9 p. m. caía en el listado del día siguiente mientras los totales, que sí
 * cortan con la zona de la empresa, la contaban en su día.
 */
export function limitesDelRango(
  rango: RangoFechas,
  zona: string | null | undefined
): { desdeIso: string; hastaIso: string } {
  const z = zona && zona.trim() ? zona : 'America/Santo_Domingo';
  const [y, m, d] = rango.hasta.split('-').map(Number);
  const siguiente = new Date(Date.UTC(y, m - 1, d + 1));
  const diaSiguiente =
    `${siguiente.getUTCFullYear()}-${pad(siguiente.getUTCMonth() + 1)}-${pad(siguiente.getUTCDate())}`;
  return {
    desdeIso: inicioDelDiaEnZona(rango.desde, z).toISOString(),
    hastaIso: new Date(inicioDelDiaEnZona(diaSiguiente, z).getTime() - 1).toISOString()
  };
}
