-- =====================================================================
--  LUNARIA · BOUTIQUE DE ROPA
--  Agrega la ropa equipada (cabello, ropa principal, capa, botas, accesorio).
--  Las prendas compradas se guardan en la tabla inventario con tipo 'ropa'.
--  Se puede correr varias veces: no borra ni pisa nada.
-- =====================================================================
alter table public.jugadores add column if not exists ropa text not null default '{}';
