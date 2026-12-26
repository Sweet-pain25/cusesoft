-- Cobros con Yape por Mercado Pago. Solo agrega; no modifica pedidos existentes.
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders add constraint orders_status_check
  check (status in ('pending', 'verifying', 'paid', 'expired', 'refunded'));

create table if not exists public.payment_attempts (
  id uuid primary key,
  order_id uuid not null references public.orders(id) on delete restrict,
  mp_order_id text,
  amount numeric(10, 2) not null check (amount > 0),
  status text not null default 'processing' check (status in ('processing', 'approved', 'rejected', 'refunded')),
  status_detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Un pedido no puede tener dos cobros en curso, aunque haya varias instancias.
create unique index if not exists idx_payment_attempts_one_open
  on public.payment_attempts (order_id) where status = 'processing';
create index if not exists idx_payment_attempts_order_id
  on public.payment_attempts (order_id, created_at desc);

drop trigger if exists trg_payment_attempts_updated_at on public.payment_attempts;
create trigger trg_payment_attempts_updated_at
  before update on public.payment_attempts
  for each row execute function public.set_updated_at();

alter table public.payment_attempts enable row level security;
revoke all on table public.payment_attempts from anon, authenticated;
grant all privileges on table public.payment_attempts to service_role;

notify pgrst, 'reload schema';
