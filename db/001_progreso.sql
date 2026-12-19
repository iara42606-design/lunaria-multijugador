-- =====================================================================
--  LUNARIA · ESQUEMA DE LA BASE DE DATOS (PostgreSQL de Supabase)
--  Guarda el progreso permanente de cada cuenta.
--  Se puede correr varias veces: no borra ni pisa nada que ya exista.
--  El servidor lo corre solo al arrancar; también podés pegarlo en
--  Supabase → SQL Editor → Run.
-- =====================================================================

-- Una fila por cuenta y por entorno.
-- 'normal' = el juego de verdad · 'prueba' = monedas de desarrollo (nunca se mezclan)
create table if not exists public.jugadores (
  usuario_id        uuid    not null references auth.users (id) on delete cascade,
  entorno           text    not null default 'normal' check (entorno in ('normal', 'prueba')),
  nombre            text    not null default '' check (char_length(nombre) <= 12),
  conjunto          integer not null default 0 check (conjunto between 0 and 9),   -- personaje / ropa elegida
  mascota           text    not null default 'gato',
  nivel             integer not null default 1 check (nivel >= 1),
  experiencia       integer not null default 0 check (experiencia >= 0),
  monedas           integer not null default 0 check (monedas >= 0),               -- nunca puede quedar negativo
  balas             integer not null default 0 check (balas >= 0),
  arma              text    not null default 'espada',                              -- equipo seleccionado
  bono_prueba       integer not null default 0,                                     -- bono de desarrollo dado (solo entorno 'prueba')
  ultima_recompensa bigint  not null default 0,
  version           integer not null default 0,                                     -- sube con cada cambio guardado
  creado            bigint  not null,
  actualizado       bigint  not null,
  primary key (usuario_id, entorno)
);

-- Armas, escudos, ropa y objetos comprados (una fila por artículo del catálogo)
create table if not exists public.inventario (
  usuario_id uuid    not null,
  entorno    text    not null,
  articulo   text    not null,
  tipo       text    not null,
  cantidad   integer not null default 1 check (cantidad >= 0),
  primary key (usuario_id, entorno, articulo),
  foreign key (usuario_id, entorno) references public.jugadores (usuario_id, entorno) on delete cascade
);

-- Cada compra, recompensa o paquete cobrado queda anotado con su identificador:
-- si el mismo pedido llega dos veces, la segunda vez no cobra ni entrega nada.
create table if not exists public.operaciones (
  usuario_id uuid   not null,
  entorno    text   not null,
  op_id      text   not null,
  tipo       text   not null,
  detalle    text   not null default '',
  resultado  text   not null default '',
  creado     bigint not null,
  primary key (usuario_id, entorno, op_id),
  foreign key (usuario_id, entorno) references public.jugadores (usuario_id, entorno) on delete cascade
);

-- Misiones completadas y animales rescatados
create table if not exists public.misiones (
  usuario_id uuid    not null,
  entorno    text    not null,
  mision     text    not null,
  veces      integer not null default 0 check (veces >= 0),
  animales   integer not null default 0 check (animales >= 0),
  primary key (usuario_id, entorno, mision),
  foreign key (usuario_id, entorno) references public.jugadores (usuario_id, entorno) on delete cascade
);

-- Seguridad: con RLS activado y SIN políticas, nadie puede leer ni escribir estas tablas
-- desde el navegador (ni con la clave pública). Solo el servidor, que se conecta con la
-- contraseña de la base guardada en sus variables de entorno.
alter table public.jugadores   enable row level security;
alter table public.inventario  enable row level security;
alter table public.operaciones enable row level security;
alter table public.misiones    enable row level security;
