import { useCallback, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

/**
 * Turnos para las consultas que dependen de un filtro.
 *
 * El servidor no contesta en orden: si se cambia un filtro dos veces seguidas,
 * la respuesta de la primera consulta puede llegar DESPUÉS de la segunda. Sin
 * turnos, la pantalla se queda con los datos viejos mientras el filtro marca lo
 * nuevo («Ventas» marcado y en la tabla, ajustes).
 *
 *     const pedirTurno = useUltimaPeticion();
 *     const vigente = pedirTurno();          // deja sin efecto a las anteriores
 *     fetchAlgo().then(r => { if (vigente()) setDatos(r); });
 *
 * Lo que llega tarde se ignora entero: datos, error y el «cargando».
 */
export function useUltimaPeticion(): () => () => boolean {
  const turno = useRef(0);
  return useCallback(() => {
    const mio = ++turno.current;
    return () => mio === turno.current;
  }, []);
}

/**
 * La página de un listado, que vuelve a la primera cuando cambian los filtros.
 *
 * Vuelve EN EL MISMO render, no en un efecto posterior: con un efecto, la
 * pantalla pedía primero la página vieja con el filtro nuevo y luego la primera,
 * dos consultas por cada cambio hecho desde la página 2 en adelante.
 */
export function usePagina(filtros: unknown[]): [number, Dispatch<SetStateAction<number>>] {
  const clave = JSON.stringify(filtros);
  const [estado, setEstado] = useState({ clave, pagina: 0 });
  // Ajustar el estado durante el render es el patrón que React recomienda para
  // «reiniciar algo cuando cambia una entrada».
  if (estado.clave !== clave) setEstado({ clave, pagina: 0 });

  const setPagina = useCallback((valor: SetStateAction<number>) => {
    setEstado(e => ({ ...e, pagina: typeof valor === 'function' ? valor(e.pagina) : valor }));
  }, []);

  return [estado.clave === clave ? estado.pagina : 0, setPagina];
}
