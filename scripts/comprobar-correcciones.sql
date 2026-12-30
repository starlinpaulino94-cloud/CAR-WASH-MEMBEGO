-- ════════════════════════════════════════════════════════════════════
-- COMPROBAR QUE LAS CORRECCIONES LLEGARON A LA BASE
--
-- `npm run db:verificar` responde a «¿existe esta función?». Esta consulta
-- responde a otra pregunta, que es la que falla en la práctica: «¿la función
-- que existe es la NUEVA?». Una migración que se dio por aplicada sin aplicarse
-- deja el nombre en su sitio y el cuerpo viejo dentro, y entonces la primera
-- comprobación dice que sí y la pantalla sigue rota.
--
-- Por eso mira DENTRO: si `orders_page` todavía crea una tabla temporal, si
-- conoce la variable que arregló el filtro «Activas», y si las funciones del
-- canje son `security definer` —lo único que permite al cajero anotarlo—.
--
-- Solo lee. Pegar en Supabase → SQL Editor. Las ocho filas deben decir «OK».
-- ════════════════════════════════════════════════════════════════════
select
  'Órdenes, Kardex, Calidad y Caja' as que_se_arregla,
  case when count(*) = 0 then 'OK'
       else 'FALTA: ' || string_agg(proname, ', ') end as estado
from pg_proc
where proname in ('orders_page','kardex_page','qc_history_page','cash_sessions_page')
  and prosrc ilike '%create temporary table%'

union all
select 'Filtro «Activas» en Órdenes',
  case when exists (select 1 from pg_proc
                     where proname = 'orders_page' and prosrc ilike '%v_status%')
       then 'OK' else 'FALTA: la migración 20260912120000 no llegó' end

union all
select 'El cajero puede anotar el canje',
  case when (select bool_and(prosecdef) from pg_proc
              where proname in ('record_membego_redemption','record_membego_reversal'))
       then 'OK' else 'FALTA: la migración 20260912130000 no llegó' end

union all
select 'Rentabilidad no resta dos veces lo anulado',
  case when exists (select 1 from pg_proc
                     where proname = 'profit_report' and prosrc ilike '%credits_invoice_id%')
       then 'OK' else 'FALTA: la migración 20261229120000 no llegó' end

union all
select 'Un solo día del negocio (nómina, comisiones, vencimientos)',
  case when to_regprocedure('app.hoy_del_negocio(uuid)') is null
         then 'FALTA: la migración 20261229130000 no llegó'
       when exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'commissions'
                       and column_name = 'earned_on' and column_default ilike '%hoy_del_negocio%')
         then 'OK'
       else 'A MEDIAS: la función existe pero la comisión sigue tomando la fecha del servidor' end

union all
select 'Ventas por forma de pago cuadra con las ventas',
  case when to_regclass('public.invoice_payments') is null
         then 'FALTA: la migración 20261229140000 no llegó'
       when (select prosrc from pg_proc where proname = 'sales_report'
               and pronamespace = 'public'::regnamespace) like '%invoice_payments%'
        and (select prosrc from pg_proc where proname = 'create_invoice'
               and pronamespace = 'public'::regnamespace) like '%invoice_payments%'
         then 'OK'
       else 'A MEDIAS: la tabla existe pero la venta o el reporte siguen sin usarla' end

union all
select 'El Kardex no repite movimientos al pasar de página',
  case when exists (select 1 from pg_proc
                     where proname = 'kardex_page' and prosrc ilike '%k.created_at desc, k.id desc%')
       then 'OK' else 'FALTA: la migración 20261230120000 no llegó' end

union all
select 'Servicios que puede pagar una membresía',
  case when (select count(*) from public.services
              where included_in_membego and is_active) = 0
       then 'NINGUNO marcado: la caja cobrará completo a todos los socios'
       else 'OK · ' || (select string_agg(name, ', ') from public.services
                         where included_in_membego and is_active) end;
