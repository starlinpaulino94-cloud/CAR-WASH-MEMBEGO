import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ANIO_MAXIMO, ANIO_MINIMO, anioAMedioEscribir, normalizarFechaEscrita
} from '../../lib/rangosFecha';

/**
 * El campo de fecha de toda la aplicación.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * POR QUÉ NO SE USA `<input type="date">` A PELO
 *
 * El campo nativo entrega un valor «completo» con CADA tecla. Quien escribe el
 * año 2026 hace pasar al campo por `0002`, `0020` y `0202`; quien escribe solo
 * «26» lo deja en el año 26. Las pantallas que reaccionaban a cada cambio
 * hacían tres cosas mal a la vez:
 *
 *   1. Consultaban el servidor con el año a medias: «desde el año 2» es toda la
 *      historia del negocio.
 *   2. Se bloqueaban mientras cargaban, y un campo bloqueado pierde el cursor:
 *      el usuario tecleaba «2», el reporte recargaba, el campo se apagaba y el
 *      resto del año caía en el vacío. Resultado: NO SE PODÍA escribir 2026, y
 *      el campo quedaba en `0026`.
 *   3. Imprimían con ese rango, y el papel decía «14/12/0026 – 29/12/2026».
 *
 * QUÉ HACE ESTE CAMPO
 *
 *   · Guarda lo que se va tecleando en un borrador propio y solo avisa hacia
 *     arriba cuando hay una fecha de verdad: año de cuatro cifras dentro de
 *     rango, tras una pausa corta; o al salir del campo; o con Enter.
 *   · Al salir, «26» se convierte en 2026 (ver normalizarFechaEscrita).
 *   · Una fecha imposible (año 1026, año 20261) no se emite nunca: al salir del
 *     campo vuelve la última fecha buena.
 *   · Lleva `min`/`max` para que el calendario del navegador tampoco ofrezca
 *     años absurdos y el año no admita más de cuatro cifras.
 *
 * Emite el valor como texto (`YYYY-MM-DD`, `YYYY-MM` o `YYYY-MM-DDTHH:MM`) o
 * '' si el usuario vació el campo.
 */

type Tipo = 'date' | 'month' | 'datetime-local';

const LIMITES: Record<Tipo, { min: string; max: string }> = {
  'date': { min: `${ANIO_MINIMO}-01-01`, max: `${ANIO_MAXIMO}-12-31` },
  'month': { min: `${ANIO_MINIMO}-01`, max: `${ANIO_MAXIMO}-12` },
  'datetime-local': { min: `${ANIO_MINIMO}-01-01T00:00`, max: `${ANIO_MAXIMO}-12-31T23:59` }
};

/** Pausa tras la última tecla antes de dar la fecha por escrita. */
const PAUSA_MS = 500;

export const CampoFecha: React.FC<{
  value: string;
  onChange: (valor: string) => void;
  tipo?: Tipo;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'>> = ({
  value, onChange, tipo = 'date', min, max, className, onBlur, onKeyDown, ...resto
}) => {
  const [borrador, setBorrador] = useState(value);
  const borradorRef = useRef(value);
  const reloj = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fijarBorrador = useCallback((v: string) => {
    borradorRef.current = v;
    setBorrador(v);
  }, []);

  // Si la fecha cambia desde fuera (un atajo, «limpiar», abrir otro registro),
  // el campo la sigue.
  useEffect(() => { fijarBorrador(value); }, [value, fijarBorrador]);

  const parar = () => {
    if (reloj.current) { clearTimeout(reloj.current); reloj.current = null; }
  };
  useEffect(() => parar, []);

  const emitir = (v: string) => { if (v !== value) onChange(v); };

  /** Interpreta el borrador YA: lo que hay se da por terminado. */
  const resolver = () => {
    parar();
    const v = borradorRef.current;
    if (v === '') { emitir(''); return; }
    const buena = normalizarFechaEscrita(v);
    if (buena) { fijarBorrador(buena); emitir(buena); }
    else fijarBorrador(value);   // no era una fecha: vuelve la última buena
  };

  const alCambiar = (v: string) => {
    fijarBorrador(v);
    parar();
    // El año va por la mitad: no se sabe aún si «0020» es el año 20 o el
    // principio del 2026. Se decide al salir del campo.
    if (v !== '' && anioAMedioEscribir(v)) return;
    const destino = v === '' ? '' : normalizarFechaEscrita(v);
    if (destino === null) return;   // año fuera de rango: no se emite
    // Con pausa, y no en el acto: teclear «14» pasa por el día 1, y vaciar el
    // año para reescribirlo pasa por el campo vacío. Ninguno es una decisión.
    reloj.current = setTimeout(() => { reloj.current = null; emitir(destino); }, PAUSA_MS);
  };

  const fueraDeRango = borrador !== '' && !anioAMedioEscribir(borrador)
    && normalizarFechaEscrita(borrador) === null;

  return (
    <input
      {...resto}
      type={tipo}
      className={`${className ?? ''}${fueraDeRango ? ' border-danger' : ''}`}
      value={borrador}
      min={min ?? LIMITES[tipo].min}
      max={max ?? LIMITES[tipo].max}
      aria-invalid={fueraDeRango || undefined}
      title={fueraDeRango ? `El año debe estar entre ${ANIO_MINIMO} y ${ANIO_MAXIMO}.` : resto.title}
      onChange={e => alCambiar(e.target.value)}
      onBlur={e => { resolver(); onBlur?.(e); }}
      onKeyDown={e => { if (e.key === 'Enter') resolver(); onKeyDown?.(e); }}
    />
  );
};
