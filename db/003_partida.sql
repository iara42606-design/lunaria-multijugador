-- =====================================================================
--  LUNARIA · PARTIDAS GUARDADAS (se suma a 001 y 002; no borra ni pisa nada)
--  Zonas desbloqueadas, último punto seguro, objetivos parciales y peleas.
-- =====================================================================
alter table public.jugadores add column if not exists zonas        text not null default '["plaza"]';
alter table public.jugadores add column if not exists punto_seguro text not null default 'plaza';
alter table public.jugadores add column if not exists objetivos    text not null default '{}';

-- Cada pelea es un "encuentro" que abre el servidor. La recompensa se cobra UNA vez por encuentro.
-- Si la pelea se corta (se cerró la pestaña, se fue la conexión), el encuentro queda abandonado:
-- no paga nada y la próxima vez empieza uno nuevo. La vida del monstruo NO se guarda.
create table if not exists public.encuentros (
  usuario_id uuid   not null,
  entorno    text   not null,
  id         text   not null,
  mision     text   not null,
  empezado   bigint not null,
  terminado  bigint,
  resultado  text   not null default 'abierto',     -- abierto · ganado · abandonado
  primary key (usuario_id, entorno, id),
  foreign key (usuario_id, entorno) references public.jugadores (usuario_id, entorno) on delete cascade
);
alter table public.encuentros enable row level security;
