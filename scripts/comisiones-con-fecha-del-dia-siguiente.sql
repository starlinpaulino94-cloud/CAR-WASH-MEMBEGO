-- ¿Cuántas comisiones quedaron guardadas con la fecha del día siguiente?
--
-- Solo lee. Pegar en Supabase → SQL Editor.
--
-- Hasta la migración 20261229130000, una comisión ganada entre las 8 p. m. y la
-- medianoche se guardaba con la fecha del servidor, que a esa hora ya era la
-- del día siguiente. Las que cayeron en el último día de una quincena se
-- pagaron (o se pagarán) en la siguiente.
--
-- La migración corrige las comisiones NUEVAS. Estas, las ya guardadas, no las
-- toca: moverlas cambia quincenas pasadas y eso lo decide el propietario.
-- Esta consulta dice cuántas son y cuánto suman, para poder decidir.

with afectadas as (
  select c.id, c.profile_id, c.amount_cents, c.is_paid, c.payroll_item_id,
         c.earned_on                                         as fecha_guardada,
         app.dia_operativo(c.created_at, co.timezone)        as fecha_del_negocio
    from public.commissions c
    join public.companies co on co.id = c.company_id
   where c.earned_on = (c.created_at at time zone 'UTC')::date
     and c.earned_on <> app.dia_operativo(c.created_at, co.timezone)
)
select 'Comisiones con la fecha del día siguiente'            as dato,
       count(*)::text                                         as valor
  from afectadas
union all
select 'Importe total (RD$)',
       to_char(coalesce(sum(amount_cents), 0) / 100.0, 'FM999,999,990.00')
  from afectadas
union all
select 'De ellas, las que además cambiaron de QUINCENA',
       count(*)::text
  from afectadas
 where (extract(day from fecha_del_negocio) <= 15) <> (extract(day from fecha_guardada) <= 15)
    or date_trunc('month', fecha_del_negocio) <> date_trunc('month', fecha_guardada)
union all
select 'De esas, todavía sin pagar ni meter en una nómina',
       count(*)::text
  from afectadas
 where not is_paid and payroll_item_id is null
   and ((extract(day from fecha_del_negocio) <= 15) <> (extract(day from fecha_guardada) <= 15)
     or date_trunc('month', fecha_del_negocio) <> date_trunc('month', fecha_guardada));
