-- Tacoa admin backend: run AFTER schema.sql. Safe to re-run.
-- Adds: admin allow-list, admin-only RLS, atomic stock/accounting functions, P&L report.

-- ---------------------------------------------------------------------------
-- Admin allow-list. Only these emails can read or change business data.
-- No RLS policies on purpose: the table is managed from the SQL editor only.
-- ---------------------------------------------------------------------------
create table if not exists public.admins (
  email text primary key check (email = lower(email))
);
alter table public.admins enable row level security;

insert into public.admins (email) values ('info@tacoatrading.com')
on conflict do nothing;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.admins
    where email = lower(auth.jwt() ->> 'email')
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- "Slim line handle (Black)": the name plus the colour, unless the name already says it.
create or replace function public.product_label(p_name text, p_colour text)
returns text
language sql
immutable
as $$
  select case when nullif(trim(p_colour), '') is null or position(lower(trim(p_colour)) in lower(p_name)) > 0
              then p_name else p_name || ' (' || trim(p_colour) || ')' end;
$$;

-- ---------------------------------------------------------------------------
-- Schema additions
-- ---------------------------------------------------------------------------
alter table public.sales add column if not exists unit_cost numeric(12,2) not null default 0;

-- Two ways to sell glass: whole sheets (selling_price per sqm) or cut to size (cut_price per sqm).
-- Stock is always in sqm. sheet_*_mm is the full sheet size used to convert sheets to sqm.
alter table public.inventory add column if not exists cut_price numeric(12,2) not null default 0 check (cut_price >= 0);
alter table public.inventory add column if not exists sheet_width_mm integer not null default 1830 check (sheet_width_mm > 0);
alter table public.inventory add column if not exists sheet_height_mm integer not null default 2440 check (sheet_height_mm > 0);
-- How a line was sold, e.g. "2 whole sheets (1830 x 2440 mm)" or "9 cut pieces of 890 x 500 mm".
alter table public.sales add column if not exists detail text;

-- One receipt can cover several sale lines (one line per product).
create table if not exists public.receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_no bigint generated always as identity unique,
  customer_name text,
  customer_phone text,
  customer_email text,
  total_amount numeric(12,2) not null default 0,
  created_by text,
  emailed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.receipts enable row level security;
alter table public.sales add column if not exists receipt_id uuid references public.receipts(id);
create index if not exists idx_sales_receipt on public.sales(receipt_id);

-- All quantities are square metres (sqm), so they need decimals.
alter table public.inventory alter column stock_on_hand type numeric(12,2);
alter table public.inventory alter column reorder_level type numeric(12,2);
alter table public.purchases alter column qty_bought type numeric(12,2);
alter table public.sales alter column qty_sold type numeric(12,2);
alter table public.stock_adjustments alter column qty type numeric(12,2);

alter table public.leads add column if not exists status text not null default 'new';
alter table public.leads drop constraint if exists leads_status_check;
alter table public.leads add constraint leads_status_check
  check (status in ('new', 'contacted', 'won', 'lost'));

alter table public.inventory drop constraint if exists inventory_stock_nonneg;
alter table public.inventory add constraint inventory_stock_nonneg check (stock_on_hand >= 0);

alter table public.accounting_entries drop constraint if exists accounting_entries_entry_type_check;
alter table public.accounting_entries add constraint accounting_entries_entry_type_check
  check (entry_type in ('sale', 'purchase', 'breakage', 'loss', 'manual_adjustment', 'expense', 'income', 'job_payment', 'delivery'));

-- Cost per sqm at the time of a breakage/loss, so a void reverses the exact write-off.
alter table public.stock_adjustments add column if not exists unit_cost numeric(12,2);

-- Voids: mistakes are never deleted. A void reverses the stock and money effect,
-- marks the original row, and keeps the reason and a snapshot here for audit.
-- Written only by the void_* functions; admins can read; nobody can edit or delete.
create table if not exists public.voids (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null check (entity_type in ('purchase', 'receipt', 'adjustment')),
  entity_id uuid not null,
  reason text not null check (char_length(trim(reason)) between 5 and 500),
  voided_by text not null,
  snapshot jsonb not null,
  voided_at timestamptz not null default now(),
  unique (entity_type, entity_id)
);
create index if not exists idx_voids_voided_at on public.voids(voided_at desc);
alter table public.voids enable row level security;

alter table public.purchases add column if not exists voided_at timestamptz;
alter table public.purchases add column if not exists void_id uuid references public.voids(id);
alter table public.receipts add column if not exists voided_at timestamptz;
alter table public.receipts add column if not exists void_id uuid references public.voids(id);
alter table public.sales add column if not exists voided_at timestamptz;
alter table public.stock_adjustments add column if not exists voided_at timestamptz;
alter table public.stock_adjustments add column if not exists void_id uuid references public.voids(id);

-- Product types. Glass is stocked in sqm, aluminium profiles in metres (sold as
-- full lengths of length_mm or cut to length), accessories in whole pieces.
alter table public.inventory add column if not exists kind text not null default 'glass';
alter table public.inventory drop constraint if exists inventory_kind_check;
alter table public.inventory add constraint inventory_kind_check check (kind in ('glass', 'profile', 'accessory'));
alter table public.inventory add column if not exists length_mm integer check (length_mm > 0);
alter table public.inventory add column if not exists colour text;

alter table public.voids drop constraint if exists voids_entity_type_check;
-- Every entity type that can be voided. Keep this the only definition, so re-running the file never fails.
alter table public.voids add constraint voids_entity_type_check
  check (entity_type in ('purchase', 'receipt', 'adjustment', 'job_payment', 'product', 'supplier_invoice', 'expense'));

-- Archived products are hidden from pick lists but keep all their history.
alter table public.inventory add column if not exists archived_at timestamptz;

-- ---------------------------------------------------------------------------
-- Fabrication jobs (custom windows, doors...). job_lines are what the customer
-- is quoted; job_materials is the internal list of stock used, taken out of
-- stock when production starts. Written only by the job functions below.
-- ---------------------------------------------------------------------------
create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  job_no bigint generated always as identity unique,
  lead_id uuid references public.leads(id) on delete set null,
  title text not null,
  customer_name text,
  customer_phone text,
  customer_email text,
  site_address text,
  notes text,
  status text not null default 'quote'
    check (status in ('quote', 'accepted', 'in_production', 'ready', 'completed', 'cancelled')),
  valid_until date,
  total_amount numeric(12,2) not null default 0,
  labour_cost numeric(12,2) not null default 0 check (labour_cost >= 0),
  cancel_reason text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  accepted_at timestamptz,
  production_at timestamptz,
  ready_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz
);

create table if not exists public.job_lines (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  position integer not null default 0,
  line_type text not null default 'item' check (line_type in ('item', 'installation', 'other')),
  description text not null,
  width_mm integer check (width_mm > 0),
  height_mm integer check (height_mm > 0),
  colour text,
  qty numeric(12,2) not null check (qty > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  total_amount numeric(12,2) not null
);

create table if not exists public.job_materials (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  product_id uuid not null references public.inventory(id),
  qty numeric(12,2) not null check (qty > 0),
  detail text,
  unit_cost numeric(12,2) not null default 0,
  issued_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.job_payments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id),
  amount numeric(12,2) not null check (amount > 0),
  method text,
  note text,
  received_by text,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  void_id uuid references public.voids(id)
);

create index if not exists idx_jobs_created_at on public.jobs(created_at desc);
alter table public.job_lines drop constraint if exists job_lines_line_type_check;
alter table public.job_lines add constraint job_lines_line_type_check check (line_type in ('item', 'installation', 'delivery', 'other'));
create index if not exists idx_job_lines_job on public.job_lines(job_id, position);
create index if not exists idx_job_materials_job on public.job_materials(job_id);
create index if not exists idx_job_payments_job on public.job_payments(job_id, created_at);
alter table public.jobs enable row level security;
alter table public.job_lines enable row level security;
alter table public.job_materials enable row level security;
alter table public.job_payments enable row level security;

-- ---------------------------------------------------------------------------
-- Row level security: replace the old "any authenticated user" policies.
-- Leads are inserted only by the submit-quote edge function (service role),
-- so the public insert policy is removed.
-- Ledger tables (sales, purchases, adjustments, accounting) are insert-only.
-- ---------------------------------------------------------------------------
drop policy if exists "Allow anonymous quote submissions" on public.leads;
drop policy if exists "Allow authenticated reads for inventory" on public.inventory;
drop policy if exists "Allow authenticated writes for inventory" on public.inventory;
drop policy if exists "Allow authenticated updates for inventory" on public.inventory;
drop policy if exists "Allow authenticated reads for sales" on public.sales;
drop policy if exists "Allow authenticated writes for sales" on public.sales;
drop policy if exists "Allow authenticated reads for purchases" on public.purchases;
drop policy if exists "Allow authenticated writes for purchases" on public.purchases;
drop policy if exists "Allow authenticated reads for stock adjustments" on public.stock_adjustments;
drop policy if exists "Allow authenticated writes for stock adjustments" on public.stock_adjustments;
drop policy if exists "Allow authenticated reads for accounting entries" on public.accounting_entries;
drop policy if exists "Allow authenticated writes for accounting entries" on public.accounting_entries;

drop policy if exists "Admins read leads" on public.leads;
drop policy if exists "Admins update leads" on public.leads;
create policy "Admins read leads" on public.leads for select to authenticated using (public.is_admin());
create policy "Admins update leads" on public.leads for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Admins read inventory" on public.inventory;
drop policy if exists "Admins insert inventory" on public.inventory;
drop policy if exists "Admins update inventory" on public.inventory;
create policy "Admins read inventory" on public.inventory for select to authenticated using (public.is_admin());
create policy "Admins insert inventory" on public.inventory for insert to authenticated with check (public.is_admin());
create policy "Admins update inventory" on public.inventory for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Admins read sales" on public.sales;
drop policy if exists "Admins insert sales" on public.sales;
create policy "Admins read sales" on public.sales for select to authenticated using (public.is_admin());
create policy "Admins insert sales" on public.sales for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins read receipts" on public.receipts;
drop policy if exists "Admins insert receipts" on public.receipts;
create policy "Admins read receipts" on public.receipts for select to authenticated using (public.is_admin());
create policy "Admins insert receipts" on public.receipts for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins read purchases" on public.purchases;
drop policy if exists "Admins insert purchases" on public.purchases;
create policy "Admins read purchases" on public.purchases for select to authenticated using (public.is_admin());
create policy "Admins insert purchases" on public.purchases for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins read adjustments" on public.stock_adjustments;
drop policy if exists "Admins insert adjustments" on public.stock_adjustments;
create policy "Admins read adjustments" on public.stock_adjustments for select to authenticated using (public.is_admin());
create policy "Admins insert adjustments" on public.stock_adjustments for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins read accounting" on public.accounting_entries;
drop policy if exists "Admins insert accounting" on public.accounting_entries;
create policy "Admins read accounting" on public.accounting_entries for select to authenticated using (public.is_admin());
create policy "Admins insert accounting" on public.accounting_entries for insert to authenticated with check (public.is_admin());

drop policy if exists "Admins read voids" on public.voids;
create policy "Admins read voids" on public.voids for select to authenticated using (public.is_admin());

drop policy if exists "Admins read jobs" on public.jobs;
create policy "Admins read jobs" on public.jobs for select to authenticated using (public.is_admin());
drop policy if exists "Admins read job lines" on public.job_lines;
create policy "Admins read job lines" on public.job_lines for select to authenticated using (public.is_admin());
drop policy if exists "Admins read job materials" on public.job_materials;
create policy "Admins read job materials" on public.job_materials for select to authenticated using (public.is_admin());
drop policy if exists "Admins read job payments" on public.job_payments;
create policy "Admins read job payments" on public.job_payments for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Atomic operations. Each runs in one transaction and locks the product row,
-- so stock and the books can never get out of step.
-- Accounting sign convention: money in is positive, money out / write-offs negative.
-- ---------------------------------------------------------------------------
drop function if exists public.record_sale(uuid, integer, numeric, text);
drop function if exists public.record_sale(uuid, numeric, numeric, text);
drop function if exists public.record_sale(uuid, numeric, numeric, text, uuid);
drop function if exists public.record_purchase(uuid, integer, numeric, text);
drop function if exists public.record_adjustment(uuid, text, integer, text);

-- Whole sheets (glass) and full lengths (profiles) have a fixed price per sheet / length.
-- It is the price of record: a line of 3 sheets at $47 is exactly $141.00. selling_price
-- (per sqm / per m) is kept in step for reference and reports. Stock stays in sqm / m.
alter table public.inventory add column if not exists whole_price numeric(12,2);
alter table public.inventory drop constraint if exists inventory_whole_price_check;
alter table public.inventory add constraint inventory_whole_price_check check (whole_price is null or whole_price >= 0);
alter table public.sales add column if not exists whole_qty integer;
alter table public.sales add column if not exists whole_price numeric(12,2);

-- sqm in one sheet (glass) or metres in one full length (profile); null if not sold whole.
create or replace function public.whole_size(p_inv public.inventory)
returns numeric
language sql
immutable
as $$
  select case when p_inv.kind = 'glass' then p_inv.sheet_width_mm::numeric * p_inv.sheet_height_mm / 1e6
              when p_inv.kind = 'profile' and p_inv.length_mm > 0 then p_inv.length_mm::numeric / 1000 end;
$$;

-- First time only: price each sheet / length from today's per-sqm price, rounded UP to a whole dollar.
update public.inventory i
   set whole_price = ceil(i.selling_price * public.whole_size(i)),
       selling_price = round(ceil(i.selling_price * public.whole_size(i)) / public.whole_size(i), 2)
 where i.whole_price is null and i.selling_price > 0 and public.whole_size(i) > 0;

drop function if exists public.record_sale(uuid, numeric, numeric, text, uuid, text);
create or replace function public.record_sale(
  p_product_id uuid,
  p_qty numeric,
  p_unit_price numeric,
  p_customer text default null,
  p_receipt_id uuid default null,
  p_detail text default null,
  p_whole_qty integer default null,
  p_whole_price numeric default null
)
returns public.sales
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_inv public.inventory%rowtype;
  v_sale public.sales%rowtype;
  v_size numeric;
  v_total numeric(12,2);
  v_label text;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;

  select * into v_inv from public.inventory where id = p_product_id for update;
  if not found then raise exception 'Product not found'; end if;

  if p_whole_qty is not null then
    -- whole sheets / lengths: the line is exactly count x price; the quantity comes from the product size
    v_size := public.whole_size(v_inv);
    if v_size is null then raise exception '% is not sold in whole sheets or lengths', v_inv.product_name; end if;
    if p_whole_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
    if p_whole_price is null or p_whole_price < 0 then raise exception 'Price cannot be negative'; end if;
    p_whole_price := round(p_whole_price, 2);
    p_qty := round(p_whole_qty * v_size, 2);
    v_total := round(p_whole_qty * p_whole_price, 2);
    p_unit_price := round(v_total / p_qty, 2);
    v_label := format('%s x %s @ %s per %s', p_whole_qty, public.product_label(v_inv.product_name, v_inv.colour), p_whole_price,
                      case when v_inv.kind = 'glass' then 'sheet' else 'length' end);
  else
    p_qty := round(p_qty, 2);
    p_unit_price := round(p_unit_price, 2);
    if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
    if p_unit_price is null or p_unit_price < 0 then raise exception 'Price cannot be negative'; end if;
    v_total := round(p_qty * p_unit_price, 2);
    v_label := format('%s x %s @ %s', p_qty, public.product_label(v_inv.product_name, v_inv.colour), p_unit_price);
  end if;

  if v_inv.kind = 'accessory' and p_qty <> trunc(p_qty) then raise exception 'Accessories are sold in whole pieces'; end if;
  if v_inv.stock_on_hand < p_qty then
    raise exception 'Insufficient stock: % on hand, % requested', v_inv.stock_on_hand, p_qty;
  end if;

  update public.inventory
     set stock_on_hand = stock_on_hand - p_qty, updated_at = now()
   where id = p_product_id;

  insert into public.sales (product_id, qty_sold, unit_price, unit_cost, total_amount, customer_name, receipt_id, detail, whole_qty, whole_price)
  values (p_product_id, p_qty, p_unit_price, v_inv.unit_cost, v_total, nullif(trim(p_customer), ''), p_receipt_id,
          nullif(left(trim(p_detail), 200), ''), p_whole_qty, case when p_whole_qty is not null then p_whole_price end)
  returning * into v_sale;

  insert into public.accounting_entries (entry_type, amount, description)
  values ('sale', v_sale.total_amount, 'Sale: ' || v_label);

  return v_sale;
end;
$$;

-- Line total of a sale / quote item: whole units x whole price, otherwise qty x price.
create or replace function public.item_total(p_item jsonb)
returns numeric
language sql
immutable
as $$
  select case when nullif(p_item ->> 'whole_qty', '') is not null
              then round((p_item ->> 'whole_qty')::integer * round((p_item ->> 'whole_price')::numeric, 2), 2)
              else round(round((p_item ->> 'qty')::numeric, 2) * round((p_item ->> 'unit_price')::numeric, 2), 2) end;
$$;

-- A whole receipt in one transaction: every line is recorded (stock out, ledger entry)
-- or none are. p_items = [{"product_id": "...", "qty": 2.5, "unit_price": 4.5}, ...]
-- An optional delivery fee is added to the total and booked as 'delivery' revenue.
alter table public.receipts add column if not exists delivery_fee numeric(12,2) not null default 0;
alter table public.receipts drop constraint if exists receipts_delivery_fee_check;
alter table public.receipts add constraint receipts_delivery_fee_check check (delivery_fee >= 0);

drop function if exists public.record_sale_receipt(jsonb, text, text, text);
create or replace function public.record_sale_receipt(
  p_items jsonb,
  p_customer text default null,
  p_phone text default null,
  p_email text default null,
  p_delivery_fee numeric default 0
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_receipt public.receipts%rowtype;
  v_item jsonb;
  v_total numeric(12,2);
  v_fee numeric(12,2) := round(coalesce(p_delivery_fee, 0), 2);
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one item';
  end if;
  if jsonb_array_length(p_items) > 50 then raise exception 'Too many items on one receipt'; end if;
  if v_fee < 0 then raise exception 'The delivery fee cannot be negative'; end if;

  select coalesce(sum(public.item_total(i)), 0)
    into v_total
    from jsonb_array_elements(p_items) as i;

  insert into public.receipts (customer_name, customer_phone, customer_email, total_amount, delivery_fee, created_by)
  values (nullif(trim(p_customer), ''), nullif(trim(p_phone), ''), nullif(lower(trim(p_email)), ''),
          v_total + v_fee, v_fee, auth.jwt() ->> 'email')
  returning * into v_receipt;

  for v_item in select * from jsonb_array_elements(p_items) loop
    perform public.record_sale(
      (v_item ->> 'product_id')::uuid,
      (v_item ->> 'qty')::numeric,
      (v_item ->> 'unit_price')::numeric,
      p_customer,
      v_receipt.id,
      v_item ->> 'detail',
      nullif(v_item ->> 'whole_qty', '')::integer,
      nullif(v_item ->> 'whole_price', '')::numeric);
  end loop;

  if v_fee > 0 then
    insert into public.accounting_entries (entry_type, amount, description)
    values ('delivery', v_fee, format('Delivery fee: receipt TAC-%s', lpad(v_receipt.receipt_no::text, 6, '0')));
  end if;

  return v_receipt.id;
end;
$$;

-- created_at on a purchase is the date the stock was received (can be dated back);
-- entered_at is when it was typed in (NULL on older rows = created_at).
-- entry_id links the purchase to its ledger entry so both move together if the date is corrected.
alter table public.purchases add column if not exists entered_at timestamptz;
alter table public.purchases alter column entered_at set default now();
alter table public.purchases add column if not exists entry_id uuid references public.accounting_entries(id);

drop function if exists public.record_purchase(uuid, numeric, numeric, text);
create or replace function public.record_purchase(
  p_product_id uuid,
  p_qty numeric,
  p_unit_cost numeric,
  p_supplier text default null,
  p_received_on date default null
)
returns public.purchases
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_inv public.inventory%rowtype;
  v_purchase public.purchases%rowtype;
  v_entry_id uuid;
  v_new_cost numeric(12,2);
  v_today date := (now() at time zone 'Africa/Harare')::date;
  v_at timestamptz;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  p_qty := round(p_qty, 2);
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
  if p_unit_cost is null or p_unit_cost < 0 then raise exception 'Cost cannot be negative'; end if;
  if p_received_on > v_today then raise exception 'The date received cannot be in the future'; end if;
  if p_received_on < v_today - 366 then raise exception 'The date received can be at most a year ago'; end if;
  -- an earlier date is booked at midday Harare time on that day
  v_at := case when p_received_on is null or p_received_on = v_today then now()
               else (p_received_on + time '12:00') at time zone 'Africa/Harare' end;

  select * into v_inv from public.inventory where id = p_product_id for update;
  if not found then raise exception 'Product not found'; end if;
  if v_inv.kind = 'accessory' and p_qty <> trunc(p_qty) then raise exception 'Accessories are counted in whole pieces'; end if;

  -- weighted average cost across existing stock and the new batch
  v_new_cost := round((v_inv.stock_on_hand * v_inv.unit_cost + p_qty * p_unit_cost) / (v_inv.stock_on_hand + p_qty), 2);

  update public.inventory
     set stock_on_hand = stock_on_hand + p_qty, unit_cost = v_new_cost, updated_at = now()
   where id = p_product_id;

  insert into public.accounting_entries (entry_type, amount, description, created_at)
  values ('purchase', -round(p_qty * p_unit_cost, 2),
          format('Purchase: %s x %s @ %s', p_qty, public.product_label(v_inv.product_name, v_inv.colour), round(p_unit_cost, 2)), v_at)
  returning id into v_entry_id;

  insert into public.purchases (product_id, qty_bought, unit_cost, total_cost, supplier, created_at, entry_id)
  values (p_product_id, p_qty, p_unit_cost, round(p_qty * p_unit_cost, 2), nullif(trim(p_supplier), ''), v_at, v_entry_id)
  returning * into v_purchase;

  return v_purchase;
end;
$$;

-- breakage / loss: stock out, written off at current cost (hits the books)
-- return: stock back in (no financial entry; record any refund as an expense)
-- manual_adjustment: signed stock count correction (no financial entry)
create or replace function public.record_adjustment(
  p_product_id uuid,
  p_type text,
  p_qty numeric,
  p_reason text default null
)
returns public.stock_adjustments
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_inv public.inventory%rowtype;
  v_adj public.stock_adjustments%rowtype;
  v_delta numeric;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  p_qty := round(p_qty, 2);
  if p_type not in ('breakage', 'loss', 'return', 'manual_adjustment') then
    raise exception 'Invalid adjustment type';
  end if;
  if p_qty is null or p_qty = 0 then raise exception 'Quantity cannot be zero'; end if;
  if p_type <> 'manual_adjustment' and p_qty < 0 then
    raise exception 'Quantity must be greater than zero';
  end if;

  select * into v_inv from public.inventory where id = p_product_id for update;
  if not found then raise exception 'Product not found'; end if;
  if v_inv.kind = 'accessory' and p_qty <> trunc(p_qty) then raise exception 'Accessories are counted in whole pieces'; end if;

  v_delta := case when p_type in ('breakage', 'loss') then -p_qty else p_qty end;
  if v_inv.stock_on_hand + v_delta < 0 then
    raise exception 'Insufficient stock: % on hand', v_inv.stock_on_hand;
  end if;

  update public.inventory
     set stock_on_hand = stock_on_hand + v_delta, updated_at = now()
   where id = p_product_id;

  insert into public.stock_adjustments (product_id, adjustment_type, qty, reason, unit_cost)
  values (p_product_id, p_type, p_qty, nullif(trim(p_reason), ''), v_inv.unit_cost)
  returning * into v_adj;

  if p_type in ('breakage', 'loss') then
    insert into public.accounting_entries (entry_type, amount, description)
    values (p_type, -round(p_qty * v_inv.unit_cost, 2),
            format('%s: %s x %s%s', initcap(p_type), p_qty, v_inv.product_name,
                   case when nullif(trim(p_reason), '') is null then '' else ' (' || trim(p_reason) || ')' end));
  end if;

  return v_adj;
end;
$$;

-- Expense categories (wages, rent...) for the P&L breakdown. NULL on older entries = uncategorised.
alter table public.accounting_entries add column if not exists category text;
alter table public.accounting_entries drop constraint if exists accounting_entries_category_check;
alter table public.accounting_entries add constraint accounting_entries_category_check
  check (category is null or category in ('wages', 'rent', 'transport', 'fuel', 'utilities', 'repairs',
                                          'supplies', 'materials', 'marketing', 'bank_fees', 'taxes', 'other'));
-- Expenses and other income can be voided (void_expense): the original is stamped and an
-- opposite entry (reversal_of = original) is added, so the period totals net to zero.
alter table public.accounting_entries add column if not exists voided_at timestamptz;
alter table public.accounting_entries add column if not exists void_id uuid references public.voids(id);
alter table public.accounting_entries add column if not exists reversal_of uuid references public.accounting_entries(id);
-- created_at is when the money was paid (an expense can be dated back to its receipt);
-- entered_at is when it was typed in (NULL on older rows = created_at).
alter table public.accounting_entries add column if not exists entered_at timestamptz;
alter table public.accounting_entries alter column entered_at set default now();
-- Photo or PDF of the receipt, in the private "invoices" storage bucket.
alter table public.accounting_entries add column if not exists receipt_path text;

drop function if exists public.record_expense(text, numeric, text);
drop function if exists public.record_expense(text, numeric, text, text);
create or replace function public.record_expense(
  p_kind text,
  p_amount numeric,
  p_description text,
  p_category text default null,
  p_paid_on date default null,
  p_receipt_path text default null
)
returns public.accounting_entries
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_entry public.accounting_entries%rowtype;
  v_today date := (now() at time zone 'Africa/Harare')::date;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if p_kind not in ('expense', 'income') then raise exception 'Invalid entry type'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be greater than zero'; end if;
  if nullif(trim(p_description), '') is null then raise exception 'Description is required'; end if;
  if p_paid_on > v_today then raise exception 'The date cannot be in the future'; end if;
  if p_paid_on < v_today - 366 then raise exception 'The date can be at most a year ago'; end if;
  if p_receipt_path is not null and p_receipt_path !~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$' then
    raise exception 'Invalid receipt file';
  end if;

  insert into public.accounting_entries (entry_type, amount, description, category, created_at, receipt_path)
  values (p_kind, case when p_kind = 'expense' then -round(p_amount, 2) else round(p_amount, 2) end, trim(p_description),
          case when p_kind = 'expense' then coalesce(nullif(p_category, ''), 'other') end,
          -- an earlier date is booked at midday Harare time on that day
          case when p_paid_on is null or p_paid_on = v_today then now()
               else (p_paid_on + time '12:00') at time zone 'Africa/Harare' end,
          p_receipt_path)
  returning * into v_entry;

  return v_entry;
end;
$$;

-- ---------------------------------------------------------------------------
-- Voids. Each reverses the original's stock and money effect in one
-- transaction, stamps the original row and logs who, when and why.
-- security definer because the ledger tables have no update policy; every
-- function checks is_admin() itself. Reversals are dated now (when the
-- mistake was found), like a correcting journal entry.
-- ---------------------------------------------------------------------------
create or replace function public.void_purchase(p_purchase_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p public.purchases%rowtype;
  v_inv public.inventory%rowtype;
  v_void public.voids%rowtype;
  v_reason text := trim(p_reason);
  v_left numeric;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_p from public.purchases where id = p_purchase_id for update;
  if not found then raise exception 'Purchase not found'; end if;
  if v_p.voided_at is not null then raise exception 'This purchase is already voided'; end if;

  select * into v_inv from public.inventory where id = v_p.product_id for update;
  if not found then raise exception 'Product not found'; end if;
  if v_inv.stock_on_hand < v_p.qty_bought then
    raise exception 'Cannot void: only % sqm of % in stock but this purchase added % sqm. Some of it has already been sold.',
      v_inv.stock_on_hand, v_inv.product_name, v_p.qty_bought;
  end if;

  -- undo the weighted average cost that record_purchase blended in
  v_left := v_inv.stock_on_hand - v_p.qty_bought;
  update public.inventory
     set stock_on_hand = v_left,
         unit_cost = case when v_left > 0
                          then greatest(round((v_inv.stock_on_hand * v_inv.unit_cost - v_p.qty_bought * v_p.unit_cost) / v_left, 2), 0)
                          else v_inv.unit_cost end,
         updated_at = now()
   where id = v_inv.id;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('purchase', v_p.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'),
          to_jsonb(v_p) || jsonb_build_object('product_name', v_inv.product_name))
  returning * into v_void;

  update public.purchases set voided_at = v_void.voided_at, void_id = v_void.id where id = v_p.id;

  insert into public.accounting_entries (entry_type, amount, description)
  values ('purchase', v_p.total_cost,
          format('VOID purchase: %s x %s @ %s. Reason: %s', v_p.qty_bought, public.product_label(v_inv.product_name, v_inv.colour), v_p.unit_cost, v_reason));

  return v_void.id;
end;
$$;

-- Voids a whole receipt: every line goes back into stock and the sale is reversed.
create or replace function public.void_receipt(p_receipt_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_r public.receipts%rowtype;
  v_s public.sales%rowtype;
  v_inv public.inventory%rowtype;
  v_void public.voids%rowtype;
  v_reason text := trim(p_reason);
  v_lines jsonb;
  v_total numeric(12,2);
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_r from public.receipts where id = p_receipt_id for update;
  if not found then raise exception 'Receipt not found'; end if;
  if v_r.voided_at is not null then raise exception 'This receipt is already voided'; end if;

  select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('product_name', i.product_name)), '[]'::jsonb),
         coalesce(sum(s.total_amount), 0)
    into v_lines, v_total
    from public.sales s left join public.inventory i on i.id = s.product_id
   where s.receipt_id = v_r.id;

  -- stock comes back at the cost it left at, blended into the current average
  for v_s in select * from public.sales where receipt_id = v_r.id for update loop
    select * into v_inv from public.inventory where id = v_s.product_id for update;
    if found then
      update public.inventory
         set unit_cost = round((v_inv.stock_on_hand * v_inv.unit_cost + v_s.qty_sold * v_s.unit_cost) / (v_inv.stock_on_hand + v_s.qty_sold), 2),
             stock_on_hand = v_inv.stock_on_hand + v_s.qty_sold,
             updated_at = now()
       where id = v_inv.id;
    end if;
  end loop;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('receipt', v_r.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'),
          to_jsonb(v_r) || jsonb_build_object('lines', v_lines))
  returning * into v_void;

  update public.receipts set voided_at = v_void.voided_at, void_id = v_void.id where id = v_r.id;
  update public.sales set voided_at = v_void.voided_at where receipt_id = v_r.id;

  insert into public.accounting_entries (entry_type, amount, description)
  values ('sale', -v_total,
          format('VOID receipt TAC-%s. Reason: %s', lpad(v_r.receipt_no::text, 6, '0'), v_reason));
  if v_r.delivery_fee > 0 then
    insert into public.accounting_entries (entry_type, amount, description)
    values ('delivery', -v_r.delivery_fee,
            format('VOID delivery fee: receipt TAC-%s. Reason: %s', lpad(v_r.receipt_no::text, 6, '0'), v_reason));
  end if;

  return v_void.id;
end;
$$;

create or replace function public.void_adjustment(p_adjustment_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_a public.stock_adjustments%rowtype;
  v_inv public.inventory%rowtype;
  v_void public.voids%rowtype;
  v_reason text := trim(p_reason);
  v_delta numeric;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_a from public.stock_adjustments where id = p_adjustment_id for update;
  if not found then raise exception 'Adjustment not found'; end if;
  if v_a.voided_at is not null then raise exception 'This adjustment is already voided'; end if;

  select * into v_inv from public.inventory where id = v_a.product_id for update;
  if not found then raise exception 'Product not found'; end if;

  -- opposite of record_adjustment: breakage/loss come back in, return/correction go back out
  v_delta := case when v_a.adjustment_type in ('breakage', 'loss') then v_a.qty else -v_a.qty end;
  if v_inv.stock_on_hand + v_delta < 0 then
    raise exception 'Cannot void: % only has % sqm in stock, so it cannot go down by % sqm.',
      v_inv.product_name, v_inv.stock_on_hand, -v_delta;
  end if;

  update public.inventory
     set stock_on_hand = stock_on_hand + v_delta, updated_at = now()
   where id = v_inv.id;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('adjustment', v_a.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'),
          to_jsonb(v_a) || jsonb_build_object('product_name', v_inv.product_name))
  returning * into v_void;

  update public.stock_adjustments set voided_at = v_void.voided_at, void_id = v_void.id where id = v_a.id;

  if v_a.adjustment_type in ('breakage', 'loss') then
    -- older rows have no stored cost; fall back to the current cost
    insert into public.accounting_entries (entry_type, amount, description)
    values (v_a.adjustment_type, round(v_a.qty * coalesce(v_a.unit_cost, v_inv.unit_cost), 2),
            format('VOID %s: %s x %s. Reason: %s', v_a.adjustment_type, v_a.qty, public.product_label(v_inv.product_name, v_inv.colour), v_reason));
  end if;

  return v_void.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Fabrication jobs
-- Quote -> accepted -> in_production -> ready -> completed (or cancelled).
-- Lines and materials can be edited until production starts. Starting
-- production takes every listed material out of stock at its current cost.
-- Payments (deposits, balances) go to the ledger as job_payment entries.
-- ---------------------------------------------------------------------------
create or replace function public.unit_label(p_kind text)
returns text
language sql
immutable
as $$
  select case p_kind when 'profile' then 'm' when 'accessory' then 'pcs' else 'sqm' end;
$$;

create or replace function public.save_job(
  p_job_id uuid,
  p_title text,
  p_customer text,
  p_phone text,
  p_email text,
  p_site text,
  p_notes text,
  p_valid_days integer,
  p_labour_cost numeric,
  p_lines jsonb,
  p_materials jsonb,
  p_lead_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.jobs%rowtype;
  v_item jsonb;
  v_inv public.inventory%rowtype;
  v_type text;
  v_desc text;
  v_qty numeric;
  v_price numeric;
  v_w integer;
  v_h integer;
  v_pos integer := 0;
  v_total numeric(12,2) := 0;
  v_paid numeric(12,2);
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if nullif(trim(p_title), '') is null then raise exception 'Give the job a title, e.g. "Kitchen windows"'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to the job';
  end if;
  if jsonb_array_length(p_lines) > 100 then raise exception 'Too many items on one job'; end if;
  p_materials := coalesce(p_materials, '[]'::jsonb);
  if jsonb_typeof(p_materials) <> 'array' then raise exception 'Invalid materials list'; end if;
  if jsonb_array_length(p_materials) > 200 then raise exception 'Too many materials on one job'; end if;
  if p_valid_days is null or p_valid_days < 1 or p_valid_days > 365 then
    raise exception 'Validity must be between 1 and 365 days';
  end if;
  p_labour_cost := round(coalesce(p_labour_cost, 0), 2);
  if p_labour_cost < 0 then raise exception 'Labour cost cannot be negative'; end if;

  if p_job_id is null then
    insert into public.jobs (lead_id, title, customer_name, customer_phone, customer_email, site_address, notes,
                             valid_until, labour_cost, created_by)
    values (p_lead_id, left(trim(p_title), 200), nullif(trim(p_customer), ''), nullif(trim(p_phone), ''),
            nullif(lower(trim(p_email)), ''), nullif(trim(p_site), ''), nullif(trim(p_notes), ''),
            current_date + p_valid_days, p_labour_cost, auth.jwt() ->> 'email')
    returning * into v_job;
  else
    select * into v_job from public.jobs where id = p_job_id for update;
    if not found then raise exception 'Job not found'; end if;
    if v_job.status not in ('quote', 'accepted') then
      raise exception 'This job is already %, so it can no longer be edited. Add extra materials from the job instead.',
        replace(v_job.status, '_', ' ');
    end if;
    update public.jobs
       set title = left(trim(p_title), 200),
           customer_name = nullif(trim(p_customer), ''),
           customer_phone = nullif(trim(p_phone), ''),
           customer_email = nullif(lower(trim(p_email)), ''),
           site_address = nullif(trim(p_site), ''),
           notes = nullif(trim(p_notes), ''),
           labour_cost = p_labour_cost,
           valid_until = case when v_job.status = 'quote' then current_date + p_valid_days else v_job.valid_until end,
           updated_at = now()
     where id = v_job.id;
    -- nothing has left stock yet (status is quote/accepted), so the lists can be rebuilt
    delete from public.job_lines where job_id = v_job.id;
    delete from public.job_materials where job_id = v_job.id;
  end if;

  for v_item in select * from jsonb_array_elements(p_lines) loop
    v_type := coalesce(nullif(v_item ->> 'line_type', ''), 'item');
    if v_type not in ('item', 'installation', 'delivery', 'other') then raise exception 'Invalid line type'; end if;
    v_desc := nullif(left(trim(v_item ->> 'description'), 200), '');
    if v_desc is null then raise exception 'Every item needs a description'; end if;
    v_qty := round((v_item ->> 'qty')::numeric, 2);
    v_price := round((v_item ->> 'unit_price')::numeric, 2);
    if v_qty is null or v_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
    if v_price is null or v_price < 0 then raise exception 'Price cannot be negative'; end if;
    v_w := nullif(v_item ->> 'width_mm', '')::integer;
    v_h := nullif(v_item ->> 'height_mm', '')::integer;
    if (v_w is not null and v_w <= 0) or (v_h is not null and v_h <= 0) then raise exception 'Sizes must be greater than zero'; end if;
    v_pos := v_pos + 1;
    insert into public.job_lines (job_id, position, line_type, description, width_mm, height_mm, colour, qty, unit_price, total_amount)
    values (v_job.id, v_pos, v_type, v_desc, v_w, v_h, nullif(left(trim(v_item ->> 'colour'), 60), ''),
            v_qty, v_price, round(v_qty * v_price, 2));
    v_total := v_total + round(v_qty * v_price, 2);
  end loop;

  for v_item in select * from jsonb_array_elements(p_materials) loop
    v_qty := round((v_item ->> 'qty')::numeric, 2);
    if v_qty is null or v_qty <= 0 then raise exception 'Material quantity must be greater than zero'; end if;
    select * into v_inv from public.inventory where id = (v_item ->> 'product_id')::uuid;
    if not found then raise exception 'Product not found'; end if;
    if v_inv.kind = 'accessory' and v_qty <> trunc(v_qty) then raise exception 'Accessories are counted in whole pieces'; end if;
    insert into public.job_materials (job_id, product_id, qty, detail, unit_cost)
    values (v_job.id, v_inv.id, v_qty, nullif(left(trim(v_item ->> 'detail'), 200), ''), v_inv.unit_cost);
  end loop;

  select coalesce(sum(amount), 0) into v_paid from public.job_payments where job_id = v_job.id and voided_at is null;
  if v_total < v_paid then
    raise exception 'The new total (%) is less than the % the customer has already paid', v_total, v_paid;
  end if;

  update public.jobs set total_amount = v_total where id = v_job.id;

  if p_lead_id is not null then
    update public.leads set status = 'contacted' where id = p_lead_id and status = 'new';
  end if;

  return v_job.id;
end;
$$;

-- Internal: takes one job material out of stock at the current cost. Not callable by users.
create or replace function public.issue_job_material(p_material_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_m public.job_materials%rowtype;
  v_inv public.inventory%rowtype;
begin
  select * into v_m from public.job_materials where id = p_material_id for update;
  if not found or v_m.issued_at is not null then return; end if;
  select * into v_inv from public.inventory where id = v_m.product_id for update;
  if not found then raise exception 'Product not found'; end if;
  if v_inv.stock_on_hand < v_m.qty then
    raise exception 'Not enough % in stock: % % on hand, this job needs % %',
      v_inv.product_name, v_inv.stock_on_hand, public.unit_label(v_inv.kind), v_m.qty, public.unit_label(v_inv.kind);
  end if;
  update public.inventory set stock_on_hand = stock_on_hand - v_m.qty, updated_at = now() where id = v_inv.id;
  update public.job_materials set issued_at = now(), unit_cost = v_inv.unit_cost where id = v_m.id;
end;
$$;

create or replace function public.set_job_status(p_job_id uuid, p_status text, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.jobs%rowtype;
  v_mid uuid;
  v_ok boolean;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then raise exception 'Job not found'; end if;

  v_ok := case v_job.status
    when 'quote' then p_status in ('accepted', 'cancelled')
    when 'accepted' then p_status in ('in_production', 'cancelled')
    when 'in_production' then p_status in ('ready', 'cancelled')
    when 'ready' then p_status in ('completed', 'cancelled')
    else false end;
  if not v_ok then
    raise exception 'A job that is % cannot be moved to %', replace(v_job.status, '_', ' '), replace(coalesce(p_status, '?'), '_', ' ');
  end if;
  if p_status = 'cancelled' and char_length(coalesce(trim(p_reason), '')) < 5 then
    raise exception 'Please give a reason for cancelling (at least 5 characters)';
  end if;

  if p_status = 'in_production' then
    for v_mid in select id from public.job_materials where job_id = v_job.id and issued_at is null order by created_at loop
      perform public.issue_job_material(v_mid);
    end loop;
  end if;

  update public.jobs
     set status = p_status,
         updated_at = now(),
         accepted_at = case when p_status = 'accepted' then now() else accepted_at end,
         production_at = case when p_status = 'in_production' then now() else production_at end,
         ready_at = case when p_status = 'ready' then now() else ready_at end,
         completed_at = case when p_status = 'completed' then now() else completed_at end,
         cancelled_at = case when p_status = 'cancelled' then now() else cancelled_at end,
         cancel_reason = case when p_status = 'cancelled' then left(trim(p_reason), 500) else cancel_reason end
   where id = v_job.id;
end;
$$;

-- Extra material needed once production has started; it leaves stock straight away.
create or replace function public.add_job_material(p_job_id uuid, p_product_id uuid, p_qty numeric, p_detail text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.jobs%rowtype;
  v_inv public.inventory%rowtype;
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then raise exception 'Job not found'; end if;
  if v_job.status not in ('in_production', 'ready') then
    raise exception 'Extra materials can only be added while the job is in production or ready. Edit the job instead.';
  end if;
  p_qty := round(p_qty, 2);
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
  select * into v_inv from public.inventory where id = p_product_id;
  if not found then raise exception 'Product not found'; end if;
  if v_inv.kind = 'accessory' and p_qty <> trunc(p_qty) then raise exception 'Accessories are counted in whole pieces'; end if;

  insert into public.job_materials (job_id, product_id, qty, detail, unit_cost)
  values (v_job.id, v_inv.id, p_qty, nullif(left(trim(p_detail), 200), ''), v_inv.unit_cost)
  returning id into v_id;
  perform public.issue_job_material(v_id);
  update public.jobs set updated_at = now() where id = v_job.id;
  return v_id;
end;
$$;

-- A payment on a quote also marks it accepted (the deposit confirms the order).
create or replace function public.record_job_payment(p_job_id uuid, p_amount numeric, p_method text default null, p_note text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.jobs%rowtype;
  v_paid numeric(12,2);
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then raise exception 'Job not found'; end if;
  if v_job.status = 'cancelled' then raise exception 'This job is cancelled'; end if;
  p_amount := round(p_amount, 2);
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be greater than zero'; end if;

  select coalesce(sum(amount), 0) into v_paid from public.job_payments where job_id = v_job.id and voided_at is null;
  if v_paid + p_amount > v_job.total_amount then
    raise exception 'That is more than the balance of %', v_job.total_amount - v_paid;
  end if;

  if v_job.status = 'quote' then
    update public.jobs set status = 'accepted', accepted_at = now(), updated_at = now() where id = v_job.id;
  end if;

  insert into public.job_payments (job_id, amount, method, note, received_by)
  values (v_job.id, p_amount, nullif(left(trim(p_method), 40), ''), nullif(left(trim(p_note), 200), ''), auth.jwt() ->> 'email')
  returning id into v_id;

  insert into public.accounting_entries (entry_type, amount, description)
  values ('job_payment', p_amount,
          format('Job JOB-%s payment%s: %s', lpad(v_job.job_no::text, 6, '0'),
                 case when nullif(trim(p_method), '') is null then '' else ' (' || trim(p_method) || ')' end,
                 coalesce(v_job.customer_name, v_job.title)));
  return v_id;
end;
$$;

create or replace function public.void_job_payment(p_payment_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p public.job_payments%rowtype;
  v_job public.jobs%rowtype;
  v_void public.voids%rowtype;
  v_reason text := trim(p_reason);
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_p from public.job_payments where id = p_payment_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_p.voided_at is not null then raise exception 'This payment is already voided'; end if;
  select * into v_job from public.jobs where id = v_p.job_id for update;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('job_payment', v_p.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'),
          to_jsonb(v_p) || jsonb_build_object('job_no', v_job.job_no, 'title', v_job.title, 'customer_name', v_job.customer_name))
  returning * into v_void;

  update public.job_payments set voided_at = v_void.voided_at, void_id = v_void.id where id = v_p.id;

  insert into public.accounting_entries (entry_type, amount, description)
  values ('job_payment', -v_p.amount,
          format('VOID job JOB-%s payment. Reason: %s', lpad(v_job.job_no::text, 6, '0'), v_reason));
  return v_void.id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Profit and loss for a period (p_to is exclusive; null = open ended)
-- A voided sale or purchase counts in the period it happened and is taken
-- back out in the period it was voided, matching the ledger reversal.
-- Fabrication is counted as cash comes in (job payments) and as materials
-- leave stock for a job (at their cost when issued).
-- ---------------------------------------------------------------------------
drop function if exists public.accounting_report(timestamptz, timestamptz);
create function public.accounting_report(
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns table (
  revenue_total numeric,
  cogs_total numeric,
  writeoffs_total numeric,
  expenses_total numeric,
  income_total numeric,
  purchases_total numeric,
  gross_profit numeric,
  net_profit numeric,
  job_revenue_total numeric,
  job_materials_total numeric,
  delivery_total numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  with s as (
    select
      coalesce(sum(total_amount) filter (where (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to)), 0)
        - coalesce(sum(total_amount) filter (where voided_at is not null and (p_from is null or voided_at >= p_from) and (p_to is null or voided_at < p_to)), 0) as r,
      coalesce(sum(qty_sold * unit_cost) filter (where (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to)), 0)
        - coalesce(sum(qty_sold * unit_cost) filter (where voided_at is not null and (p_from is null or voided_at >= p_from) and (p_to is null or voided_at < p_to)), 0) as c
    from public.sales
  ),
  a as (
    select
      coalesce(-sum(amount) filter (where entry_type in ('breakage', 'loss')), 0) as w,
      coalesce(-sum(amount) filter (where entry_type = 'expense'), 0) as e,
      coalesce(sum(amount) filter (where entry_type = 'income'), 0) as i,
      coalesce(sum(amount) filter (where entry_type = 'delivery'), 0) as d
    from public.accounting_entries
    where (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to)
  ),
  p as (
    select
      coalesce(sum(total_cost) filter (where (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to)), 0)
        - coalesce(sum(total_cost) filter (where voided_at is not null and (p_from is null or voided_at >= p_from) and (p_to is null or voided_at < p_to)), 0) as t
    from public.purchases
  ),
  jp as (
    select
      coalesce(sum(amount) filter (where (p_from is null or created_at >= p_from) and (p_to is null or created_at < p_to)), 0)
        - coalesce(sum(amount) filter (where voided_at is not null and (p_from is null or voided_at >= p_from) and (p_to is null or voided_at < p_to)), 0) as r
    from public.job_payments
  ),
  jm as (
    select coalesce(sum(round(qty * unit_cost, 2)), 0) as c
    from public.job_materials
    where issued_at is not null and (p_from is null or issued_at >= p_from) and (p_to is null or issued_at < p_to)
  )
  select s.r, s.c, a.w, a.e, a.i, p.t,
         s.r - s.c - a.w + jp.r - jm.c + a.d,
         s.r - s.c - a.w + jp.r - jm.c + a.d - a.e + a.i,
         jp.r, jm.c, a.d
  from s, a, p, jp, jm;
$$;

-- ---------------------------------------------------------------------------
-- Only signed-in users may call the functions (and each also checks is_admin()).
-- ---------------------------------------------------------------------------
revoke all on function public.record_sale(uuid, numeric, numeric, text, uuid, text, integer, numeric) from public, anon;
revoke all on function public.record_sale_receipt(jsonb, text, text, text, numeric) from public, anon;
revoke all on function public.record_purchase(uuid, numeric, numeric, text, date) from public, anon;
revoke all on function public.record_adjustment(uuid, text, numeric, text) from public, anon;
revoke all on function public.record_expense(text, numeric, text, text, date, text) from public, anon;
revoke all on function public.accounting_report(timestamptz, timestamptz) from public, anon;
revoke all on function public.void_purchase(uuid, text) from public, anon;
revoke all on function public.void_receipt(uuid, text) from public, anon;
revoke all on function public.void_adjustment(uuid, text) from public, anon;
revoke all on function public.save_job(uuid, text, text, text, text, text, text, integer, numeric, jsonb, jsonb, uuid) from public, anon;
revoke all on function public.set_job_status(uuid, text, text) from public, anon;
revoke all on function public.add_job_material(uuid, uuid, numeric, text) from public, anon;
revoke all on function public.record_job_payment(uuid, numeric, text, text) from public, anon;
revoke all on function public.void_job_payment(uuid, text) from public, anon;
-- internal helper: only the job functions (running as owner) may call it
revoke all on function public.issue_job_material(uuid) from public, anon, authenticated;

grant execute on function public.record_sale(uuid, numeric, numeric, text, uuid, text, integer, numeric) to authenticated;
grant execute on function public.record_sale_receipt(jsonb, text, text, text, numeric) to authenticated;
grant execute on function public.record_purchase(uuid, numeric, numeric, text, date) to authenticated;
grant execute on function public.record_adjustment(uuid, text, numeric, text) to authenticated;
grant execute on function public.record_expense(text, numeric, text, text, date, text) to authenticated;
grant execute on function public.accounting_report(timestamptz, timestamptz) to authenticated;
grant execute on function public.void_purchase(uuid, text) to authenticated;
grant execute on function public.void_receipt(uuid, text) to authenticated;
grant execute on function public.void_adjustment(uuid, text) to authenticated;
grant execute on function public.save_job(uuid, text, text, text, text, text, text, integer, numeric, jsonb, jsonb, uuid) to authenticated;
grant execute on function public.set_job_status(uuid, text, text) to authenticated;
grant execute on function public.add_job_material(uuid, uuid, numeric, text) to authenticated;
grant execute on function public.record_job_payment(uuid, numeric, text, text) to authenticated;
grant execute on function public.void_job_payment(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Replies to enquiries, sent from the admin dashboard via the reply-lead
-- edge function (service role). Admins can read; nobody can edit or delete.
-- ---------------------------------------------------------------------------
create table if not exists public.lead_replies (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  sent_by text not null,
  to_email text not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_lead_replies_lead on public.lead_replies(lead_id, created_at);
alter table public.lead_replies enable row level security;
drop policy if exists "Admins read lead replies" on public.lead_replies;
create policy "Admins read lead replies" on public.lead_replies for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Quotes. A quote never touches stock or the accounts. When the customer
-- accepts and pays, accept_quote() turns it into a normal receipt (sale).
-- ---------------------------------------------------------------------------
create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  quote_no bigint generated always as identity unique,
  lead_id uuid references public.leads(id) on delete set null,
  customer_name text,
  customer_phone text,
  customer_email text,
  notes text,
  valid_until date not null,
  total_amount numeric(12,2) not null default 0,
  status text not null default 'open' check (status in ('open', 'accepted', 'declined')),
  receipt_id uuid references public.receipts(id),
  created_by text,
  emailed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.quote_items (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references public.quotes(id) on delete cascade,
  product_id uuid not null references public.inventory(id),
  description text not null,
  qty numeric(12,2) not null check (qty > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  total_amount numeric(12,2) not null
);
alter table public.quote_items add column if not exists detail text;
alter table public.quote_items add column if not exists whole_qty integer;
alter table public.quote_items add column if not exists whole_price numeric(12,2);
alter table public.quotes add column if not exists delivery_fee numeric(12,2) not null default 0;
alter table public.quotes drop constraint if exists quotes_delivery_fee_check;
alter table public.quotes add constraint quotes_delivery_fee_check check (delivery_fee >= 0);
create index if not exists idx_quote_items_quote on public.quote_items(quote_id);
create index if not exists idx_quotes_created_at on public.quotes(created_at desc);

alter table public.quotes enable row level security;
alter table public.quote_items enable row level security;

drop policy if exists "Admins read quotes" on public.quotes;
drop policy if exists "Admins insert quotes" on public.quotes;
drop policy if exists "Admins update quotes" on public.quotes;
create policy "Admins read quotes" on public.quotes for select to authenticated using (public.is_admin());
create policy "Admins insert quotes" on public.quotes for insert to authenticated with check (public.is_admin());
create policy "Admins update quotes" on public.quotes for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Admins read quote items" on public.quote_items;
drop policy if exists "Admins insert quote items" on public.quote_items;
create policy "Admins read quote items" on public.quote_items for select to authenticated using (public.is_admin());
create policy "Admins insert quote items" on public.quote_items for insert to authenticated with check (public.is_admin());

-- Only the workflow fields of a quote can change after it is created; prices and items are fixed.
revoke update on public.quotes from anon, authenticated;
grant update (status, receipt_id, emailed_at) on public.quotes to authenticated;

drop function if exists public.create_quote(jsonb, text, text, text, integer, text, uuid);
create or replace function public.create_quote(
  p_items jsonb,
  p_customer text default null,
  p_phone text default null,
  p_email text default null,
  p_valid_days integer default 14,
  p_notes text default null,
  p_lead_id uuid default null,
  p_delivery_fee numeric default 0
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_quote public.quotes%rowtype;
  v_item jsonb;
  v_inv public.inventory%rowtype;
  v_qty numeric;
  v_price numeric;
  v_total numeric(12,2) := 0;
  v_fee numeric(12,2) := round(coalesce(p_delivery_fee, 0), 2);
  v_whole integer;
  v_size numeric;
  v_wprice numeric(12,2);
  v_line numeric(12,2);
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one item';
  end if;
  if jsonb_array_length(p_items) > 50 then raise exception 'Too many items on one quote'; end if;
  if p_valid_days is null or p_valid_days < 1 or p_valid_days > 365 then
    raise exception 'Validity must be between 1 and 365 days';
  end if;
  if v_fee < 0 then raise exception 'The delivery fee cannot be negative'; end if;

  select coalesce(sum(public.item_total(i)), 0)
    into v_total
    from jsonb_array_elements(p_items) as i;

  for v_item in select * from jsonb_array_elements(p_items) loop
    if nullif(v_item ->> 'whole_qty', '') is not null then
      if (v_item ->> 'whole_qty')::integer <= 0 then raise exception 'Quantity must be greater than zero'; end if;
      if (v_item ->> 'whole_price')::numeric is null or (v_item ->> 'whole_price')::numeric < 0 then raise exception 'Price cannot be negative'; end if;
      continue;
    end if;
    v_qty := round((v_item ->> 'qty')::numeric, 2);
    v_price := round((v_item ->> 'unit_price')::numeric, 2);
    if v_qty is null or v_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
    if v_price is null or v_price < 0 then raise exception 'Price cannot be negative'; end if;
  end loop;

  insert into public.quotes (lead_id, customer_name, customer_phone, customer_email, notes, valid_until, total_amount, delivery_fee, created_by)
  values (p_lead_id, nullif(trim(p_customer), ''), nullif(trim(p_phone), ''), nullif(lower(trim(p_email)), ''),
          nullif(trim(p_notes), ''), current_date + p_valid_days, v_total + v_fee, v_fee, auth.jwt() ->> 'email')
  returning * into v_quote;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_inv from public.inventory where id = (v_item ->> 'product_id')::uuid;
    if not found then raise exception 'Product not found'; end if;
    v_whole := nullif(v_item ->> 'whole_qty', '')::integer;
    if v_whole is not null then
      v_size := public.whole_size(v_inv);
      if v_size is null then raise exception '% is not sold in whole sheets or lengths', v_inv.product_name; end if;
      v_qty := round(v_whole * v_size, 2);
      v_wprice := round((v_item ->> 'whole_price')::numeric, 2);
      v_line := round(v_whole * v_wprice, 2);
      v_price := round(v_line / v_qty, 2);
    else
      v_qty := round((v_item ->> 'qty')::numeric, 2);
      v_price := round((v_item ->> 'unit_price')::numeric, 2);
      v_wprice := null;
      v_line := round(v_qty * v_price, 2);
    end if;
    if v_inv.kind = 'accessory' and v_qty <> trunc(v_qty) then raise exception 'Accessories are sold in whole pieces'; end if;

    insert into public.quote_items (quote_id, product_id, description, qty, unit_price, total_amount, detail, whole_qty, whole_price)
    values (v_quote.id, v_inv.id, public.product_label(v_inv.product_name, v_inv.colour), v_qty, v_price, v_line,
            nullif(left(trim(v_item ->> 'detail'), 200), ''), v_whole, v_wprice);
  end loop;

  if p_lead_id is not null then
    update public.leads set status = 'contacted' where id = p_lead_id and status = 'new';
  end if;

  return v_quote.id;
end;
$$;

-- Customer accepted and paid: record it as a normal sale. Stock is checked and removed here.
create or replace function public.accept_quote(p_quote_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_q public.quotes%rowtype;
  v_items jsonb;
  v_receipt uuid;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  select * into v_q from public.quotes where id = p_quote_id for update;
  if not found then raise exception 'Quote not found'; end if;
  if v_q.status <> 'open' then raise exception 'This quote is already %', v_q.status; end if;

  select jsonb_agg(jsonb_build_object('product_id', product_id, 'qty', qty, 'unit_price', unit_price, 'detail', detail,
                                      'whole_qty', whole_qty, 'whole_price', whole_price))
    into v_items from public.quote_items where quote_id = p_quote_id;

  v_receipt := public.record_sale_receipt(v_items, v_q.customer_name, v_q.customer_phone, v_q.customer_email, v_q.delivery_fee);
  update public.quotes set status = 'accepted', receipt_id = v_receipt where id = p_quote_id;
  return v_receipt;
end;
$$;

create or replace function public.decline_quote(p_quote_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  update public.quotes set status = 'declined' where id = p_quote_id and status = 'open';
  if not found then raise exception 'Only an open quote can be marked declined'; end if;
end;
$$;

revoke all on function public.create_quote(jsonb, text, text, text, integer, text, uuid, numeric) from public, anon;
revoke all on function public.accept_quote(uuid) from public, anon;
revoke all on function public.decline_quote(uuid) from public, anon;
grant execute on function public.create_quote(jsonb, text, text, text, integer, text, uuid, numeric) to authenticated;
grant execute on function public.accept_quote(uuid) to authenticated;
grant execute on function public.decline_quote(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Admin app alerts. Each device that turns on alerts stores its web-push
-- subscription here; submit-quote (service role) sends a push to every row
-- when an enquiry arrives. Admins manage their own devices via the functions
-- below; there is no direct table access.
-- ---------------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_email text not null,
  device text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.push_subscriptions enable row level security;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_device text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000 then raise exception 'Invalid subscription'; end if;
  if nullif(p_p256dh, '') is null or nullif(p_auth, '') is null then raise exception 'Invalid subscription'; end if;
  insert into public.push_subscriptions (endpoint, p256dh, auth, user_email, device)
  values (p_endpoint, p_p256dh, p_auth, lower(auth.jwt() ->> 'email'), left(p_device, 120))
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, user_email = excluded.user_email, device = excluded.device;
end;
$$;

create or replace function public.delete_push_subscription(p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint;
end;
$$;

revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke all on function public.delete_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.delete_push_subscription(text) to authenticated;

-- Live updates: the admin app listens for new enquiries (RLS still applies, so only admins receive them).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'leads') then
    alter publication supabase_realtime add table public.leads;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Careers. Admins write vacancies; careers.html shows a vacancy while it is
-- open and not past its closing date (Harare time). Applications are inserted
-- only by the submit-application edge function (service role), which stores
-- CVs and other documents in the private "applications" storage bucket.
-- Section fields (responsibilities, qualifications...) hold one point per line.
-- ---------------------------------------------------------------------------
create table if not exists public.vacancies (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 150),
  location text not null default 'Kwekwe, Zimbabwe',
  job_type text not null default 'Full-time',
  about text not null default '',
  responsibilities text not null default '',
  qualifications text not null default '',
  competencies text not null default '',
  benefits text not null default '',
  how_to_apply text not null default '',
  apply_email text,
  apply_phone text,
  closing_date date,
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_vacancies_status on public.vacancies(status, created_at desc);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists vacancies_touch on public.vacancies;
create trigger vacancies_touch before update on public.vacancies
for each row execute function public.touch_updated_at();

create table if not exists public.job_applications (
  id uuid primary key default gen_random_uuid(),
  -- a vacancy with applications can't be deleted, only closed
  vacancy_id uuid not null references public.vacancies(id) on delete restrict,
  vacancy_title text not null,
  full_name text not null,
  phone text not null,
  email text,
  location text,
  experience text,
  message text,
  -- [{ "path": "<id>/1-cv.pdf", "name": "cv.pdf", "size": 12345, "type": "application/pdf", "kind": "cv" }]
  files jsonb not null default '[]'::jsonb,
  status text not null default 'new' check (status in ('new', 'shortlisted', 'interviewed', 'hired', 'rejected')),
  created_at timestamptz not null default now()
);
create index if not exists idx_job_applications_created on public.job_applications(created_at desc);
create index if not exists idx_job_applications_vacancy on public.job_applications(vacancy_id);

alter table public.vacancies enable row level security;
alter table public.job_applications enable row level security;

drop policy if exists "Public reads open vacancies" on public.vacancies;
drop policy if exists "Admins read vacancies" on public.vacancies;
drop policy if exists "Admins insert vacancies" on public.vacancies;
drop policy if exists "Admins update vacancies" on public.vacancies;
drop policy if exists "Admins delete vacancies" on public.vacancies;
create policy "Public reads open vacancies" on public.vacancies for select to anon, authenticated
  using (status = 'open' and (closing_date is null or closing_date >= (now() at time zone 'Africa/Harare')::date));
create policy "Admins read vacancies" on public.vacancies for select to authenticated using (public.is_admin());
create policy "Admins insert vacancies" on public.vacancies for insert to authenticated with check (public.is_admin());
create policy "Admins update vacancies" on public.vacancies for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admins delete vacancies" on public.vacancies for delete to authenticated using (public.is_admin());

drop policy if exists "Admins read applications" on public.job_applications;
drop policy if exists "Admins update applications" on public.job_applications;
drop policy if exists "Admins delete applications" on public.job_applications;
create policy "Admins read applications" on public.job_applications for select to authenticated using (public.is_admin());
create policy "Admins update applications" on public.job_applications for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "Admins delete applications" on public.job_applications for delete to authenticated using (public.is_admin());

-- Only the status of an application can change; what the applicant sent is kept as sent.
create or replace function public.job_application_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (new.vacancy_id, new.vacancy_title, new.full_name, new.phone, new.email, new.location,
      new.experience, new.message, new.files, new.created_at)
     is distinct from
     (old.vacancy_id, old.vacancy_title, old.full_name, old.phone, old.email, old.location,
      old.experience, old.message, old.files, old.created_at) then
    raise exception 'Only the status of an application can be changed';
  end if;
  return new;
end;
$$;
drop trigger if exists job_applications_guard on public.job_applications;
create trigger job_applications_guard before update on public.job_applications
for each row execute function public.job_application_guard();

-- Private bucket for CVs, certificates and project photos (5 MB per file).
-- Uploads come only from the edge function; admins can read (signed links) and delete.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('applications', 'applications', false, 5242880, array[
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Admins read application files" on storage.objects;
drop policy if exists "Admins delete application files" on storage.objects;
create policy "Admins read application files" on storage.objects for select to authenticated
  using (bucket_id = 'applications' and public.is_admin());
create policy "Admins delete application files" on storage.objects for delete to authenticated
  using (bucket_id = 'applications' and public.is_admin());

-- Live updates for new applications in the admin app (RLS still applies).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'job_applications') then
    alter publication supabase_realtime add table public.job_applications;
  end if;
end $$;
-- ---------------------------------------------------------------------------
-- Removing products. A product can be deleted only if nothing that touches
-- money or a customer document refers to it (purchases, sales, quotes, jobs,
-- breakages/losses/returns). Opening-stock and count corrections are removed
-- with it. The deletion and a snapshot are logged in public.voids.
-- Products with history are archived instead: hidden, history kept.
-- ---------------------------------------------------------------------------
create or replace function public.delete_product(p_product_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.inventory%rowtype;
  v_reason text := trim(p_reason);
  v_adj jsonb;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_inv from public.inventory where id = p_product_id for update;
  if not found then raise exception 'Product not found'; end if;

  if exists (select 1 from public.purchases where product_id = v_inv.id)
     or exists (select 1 from public.sales where product_id = v_inv.id)
     or exists (select 1 from public.quote_items where product_id = v_inv.id)
     or exists (select 1 from public.job_materials where product_id = v_inv.id)
     or exists (select 1 from public.stock_adjustments where product_id = v_inv.id and adjustment_type <> 'manual_adjustment') then
    raise exception '% has purchases, sales, quotes, jobs or breakages recorded, so it cannot be deleted. Archive it instead.', v_inv.product_name;
  end if;

  select coalesce(jsonb_agg(to_jsonb(a)), '[]'::jsonb) into v_adj from public.stock_adjustments a where a.product_id = v_inv.id;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('product', v_inv.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'),
          to_jsonb(v_inv) || jsonb_build_object('stock_adjustments', v_adj));

  delete from public.stock_adjustments where product_id = v_inv.id;
  delete from public.inventory where id = v_inv.id;
end;
$$;

create or replace function public.set_product_archived(p_product_id uuid, p_archived boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  update public.inventory
     set archived_at = case when p_archived then coalesce(archived_at, now()) else null end, updated_at = now()
   where id = p_product_id;
  if not found then raise exception 'Product not found'; end if;
end;
$$;

revoke all on function public.delete_product(uuid, text) from public, anon;
revoke all on function public.set_product_archived(uuid, boolean) from public, anon;
grant execute on function public.delete_product(uuid, text) to authenticated;
grant execute on function public.set_product_archived(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Settings edited in the admin: terms & conditions printed on quotes, and the
-- deposit percentage ({deposit} in the terms text is replaced with it).
-- Defaults are only inserted once, so edits survive re-running this file.
-- ---------------------------------------------------------------------------
create table if not exists public.settings (
  key text primary key,
  value text not null,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table public.settings enable row level security;
drop policy if exists "Admins read settings" on public.settings;
create policy "Admins read settings" on public.settings for select to authenticated using (public.is_admin());

insert into public.settings (key, value) values
('deposit_percent', '50'),
('terms_fabrication',
'Payment: a {deposit}% deposit is required before any work begins. The balance is due on completion, or on the date agreed with us, whichever comes first.
Deposits: once manufacturing has started, the deposit is non-refundable.
Glass and finishes: please confirm your glass type, colour and finish before manufacturing begins. Changes requested after manufacturing has started may be charged.
Measurements: we take final measurements on site before manufacturing. The final price and timelines are based on these measurements.
Special items: non-standard items, such as specialised doors, are priced separately and made only on the customer''s written request.
Lead times: orders of more than 20 windows need about 14 working days for manufacturing and delivery.
Ownership: all goods remain the property of Tacoa General Trading until paid for in full.
Breakage: once goods are installed or collected, glass breakage is the customer''s responsibility.
Collection: orders not collected within 30 days of being ready may incur storage charges.'),
('terms_quote',
'Prices are valid until the date shown and are subject to stock availability.
Payment: payment in full is due before goods are cut or collected.
Cut glass: glass cut to your measurements cannot be returned or exchanged.
Ownership: all goods remain the property of Tacoa General Trading until paid for in full.
Breakage: once goods are collected, glass breakage is the customer''s responsibility.
Collection: orders not collected within 30 days may incur storage charges.')
on conflict (key) do nothing;

create or replace function public.save_setting(p_key text, p_value text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v text := trim(coalesce(p_value, ''));
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if p_key not in ('deposit_percent', 'terms_fabrication', 'terms_quote') then raise exception 'Unknown setting'; end if;
  if p_key = 'deposit_percent' and (v !~ '^\d{1,3}$' or v::int > 100) then raise exception 'Deposit must be a whole number from 0 to 100'; end if;
  if char_length(v) > 5000 then raise exception 'That text is too long (5000 characters at most)'; end if;
  insert into public.settings (key, value, updated_by, updated_at)
  values (p_key, v, auth.jwt() ->> 'email', now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end;
$$;
revoke all on function public.save_setting(text, text) from public, anon;
grant execute on function public.save_setting(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Supplier invoices (Purchases tab > Scan a supplier invoice). The admin
-- uploads a photo or PDF to the private "invoices" bucket; the scan-invoice
-- edge function reads it with OpenAI and suggests where each line goes.
-- Nothing is recorded until the admin checks the lines and confirms, which
-- calls post_supplier_invoice: stock lines go through record_purchase and
-- other charges through record_expense, all in one transaction.
-- supplier_item_aliases remembers how each supplier words each item, so the
-- next invoice from that supplier is matched the same way.
-- ---------------------------------------------------------------------------
create table if not exists public.supplier_invoices (
  id uuid primary key default gen_random_uuid(),
  supplier text not null,
  invoice_no text,
  invoice_date date,
  invoice_total numeric(12,2),
  posted_amount numeric(12,2) not null default 0,
  file_path text,
  file_name text,
  created_by text,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  void_id uuid references public.voids(id)
);
create index if not exists idx_supplier_invoices_created on public.supplier_invoices(created_at desc);
-- the same supplier invoice number can be entered only once (unless voided)
create unique index if not exists supplier_invoices_no_unique on public.supplier_invoices (lower(supplier), lower(invoice_no))
  where invoice_no is not null and voided_at is null;
alter table public.supplier_invoices enable row level security;
drop policy if exists "Admins read supplier invoices" on public.supplier_invoices;
create policy "Admins read supplier invoices" on public.supplier_invoices for select to authenticated using (public.is_admin());

alter table public.purchases add column if not exists invoice_id uuid references public.supplier_invoices(id);
alter table public.accounting_entries add column if not exists invoice_id uuid references public.supplier_invoices(id);
create index if not exists idx_purchases_invoice on public.purchases(invoice_id) where invoice_id is not null;
create index if not exists idx_accounting_invoice on public.accounting_entries(invoice_id) where invoice_id is not null;

-- "CLR FLT 6mm 2440x1830" -> "clr flt 6mm 2440x1830". scan-invoice uses the same rule.
create or replace function public.alias_key(p text)
returns text
language sql
immutable
as $$
  select trim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'));
$$;

create table if not exists public.supplier_item_aliases (
  supplier_key text not null,
  item_key text not null,
  target text not null check (target in ('stock', 'expense', 'skip')),
  product_id uuid references public.inventory(id) on delete cascade,
  uses integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (supplier_key, item_key),
  check ((target = 'stock') = (product_id is not null))
);
alter table public.supplier_item_aliases enable row level security;
drop policy if exists "Admins read supplier aliases" on public.supplier_item_aliases;
create policy "Admins read supplier aliases" on public.supplier_item_aliases for select to authenticated using (public.is_admin());

-- p_lines: [{ "description": text, "target": "stock" | "expense" | "skip",
--             "product_id": uuid (stock), "qty": stock units (stock), "amount": line cost in $ }]
create or replace function public.post_supplier_invoice(
  p_supplier text,
  p_invoice_no text,
  p_invoice_date date,
  p_invoice_total numeric,
  p_file_path text,
  p_file_name text,
  p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_supplier text := left(trim(coalesce(p_supplier, '')), 120);
  v_no text := left(nullif(trim(p_invoice_no), ''), 60);
  v_id uuid;
  v_line jsonb;
  v_target text;
  v_desc text;
  v_qty numeric;
  v_amt numeric;
  v_product uuid;
  v_purchase public.purchases%rowtype;
  v_entry public.accounting_entries%rowtype;
  v_posted numeric := 0;
  v_count integer := 0;
  v_label text;
  -- stock and charges are dated on the invoice date when it is a sensible date
  v_dated date := case when p_invoice_date between (now() at time zone 'Africa/Harare')::date - 366
                                               and (now() at time zone 'Africa/Harare')::date
                       then p_invoice_date end;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_supplier = '' then raise exception 'Supplier is required'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'The invoice has no lines';
  end if;
  if p_file_path is not null and p_file_path !~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$' then
    raise exception 'Invalid invoice file';
  end if;
  if v_no is not null and exists (
    select 1 from public.supplier_invoices
     where lower(supplier) = lower(v_supplier) and lower(invoice_no) = lower(v_no) and voided_at is null) then
    raise exception 'Invoice % from % has already been entered', v_no, v_supplier;
  end if;

  insert into public.supplier_invoices (supplier, invoice_no, invoice_date, invoice_total, file_path, file_name, created_by)
  values (v_supplier, v_no, p_invoice_date, round(p_invoice_total, 2), p_file_path, left(p_file_name, 200),
          coalesce(auth.jwt() ->> 'email', 'unknown'))
  returning id into v_id;

  v_label := v_supplier || coalesce(' invoice ' || v_no, ' invoice');

  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_target := v_line ->> 'target';
    v_desc := left(trim(coalesce(v_line ->> 'description', '')), 200);
    v_amt := round((v_line ->> 'amount')::numeric, 2);

    if v_target = 'stock' then
      v_product := (v_line ->> 'product_id')::uuid;
      v_qty := round((v_line ->> 'qty')::numeric, 2);
      if v_product is null then raise exception 'Choose a product for "%"', v_desc; end if;
      if v_qty is null or v_qty <= 0 then raise exception 'Quantity for "%" must be greater than zero', v_desc; end if;
      if v_amt is null or v_amt < 0 then raise exception 'Amount for "%" cannot be negative', v_desc; end if;
      -- unit cost is left unrounded so the purchase total matches the invoice line exactly
      v_purchase := public.record_purchase(v_product, v_qty, v_amt / v_qty, v_supplier, v_dated);
      update public.purchases set invoice_id = v_id where id = v_purchase.id;
    elsif v_target = 'expense' then
      v_product := null;
      if v_amt is null or v_amt <= 0 then raise exception 'Amount for "%" must be greater than zero', v_desc; end if;
      v_entry := public.record_expense('expense', v_amt, left(coalesce(nullif(v_desc, ''), 'Invoice charge') || ' (' || v_label || ')', 300),
                                       coalesce(nullif(v_line ->> 'category', ''), 'other'), v_dated);
      update public.accounting_entries set invoice_id = v_id where id = v_entry.id;
    elsif v_target = 'skip' then
      v_product := null;
      v_amt := 0;
    else
      raise exception 'Invalid line type for "%"', v_desc;
    end if;

    if v_target <> 'skip' then
      v_posted := v_posted + v_amt;
      v_count := v_count + 1;
    end if;

    -- remember this supplier's wording for next time
    if public.alias_key(v_desc) <> '' then
      insert into public.supplier_item_aliases (supplier_key, item_key, target, product_id)
      values (public.alias_key(v_supplier), public.alias_key(v_desc), v_target, v_product)
      on conflict (supplier_key, item_key) do update
        set target = excluded.target, product_id = excluded.product_id,
            uses = public.supplier_item_aliases.uses + 1, updated_at = now();
    end if;
  end loop;

  if v_count = 0 then raise exception 'Nothing to record: every line is set to Leave out'; end if;

  update public.supplier_invoices set posted_amount = v_posted where id = v_id;
  return v_id;
end;
$$;

-- Voids every purchase and expense the invoice created (the invoice can then be scanned again).
create or replace function public.void_supplier_invoice(p_invoice_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv public.supplier_invoices%rowtype;
  v_reason text := trim(p_reason);
  v_void public.voids%rowtype;
  v_purchase_id uuid;
  v_entry public.accounting_entries%rowtype;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_inv from public.supplier_invoices where id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if v_inv.voided_at is not null then raise exception 'This invoice is already voided'; end if;

  for v_purchase_id in select id from public.purchases where invoice_id = v_inv.id and voided_at is null loop
    perform public.void_purchase(v_purchase_id, v_reason);
  end loop;

  -- original expense lines are negative; their reversals (positive) are linked to the invoice too
  for v_entry in select * from public.accounting_entries
                  where invoice_id = v_inv.id and entry_type = 'expense' and amount < 0 and reversal_of is null and voided_at is null loop
    insert into public.accounting_entries (entry_type, amount, description, invoice_id, category, reversal_of)
    values ('expense', -v_entry.amount, left('VOID ' || v_entry.description || '. Reason: ' || v_reason, 500), v_inv.id,
            v_entry.category, v_entry.id);
  end loop;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('supplier_invoice', v_inv.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'), to_jsonb(v_inv))
  returning * into v_void;

  update public.accounting_entries set voided_at = v_void.voided_at, void_id = v_void.id
   where invoice_id = v_inv.id and amount < 0 and reversal_of is null and voided_at is null;
  update public.supplier_invoices set voided_at = v_void.voided_at, void_id = v_void.id where id = v_inv.id;
  return v_void.id;
end;
$$;

revoke all on function public.post_supplier_invoice(text, text, date, numeric, text, text, jsonb) from public, anon;
revoke all on function public.void_supplier_invoice(uuid, text) from public, anon;
grant execute on function public.post_supplier_invoice(text, text, date, numeric, text, text, jsonb) to authenticated;
grant execute on function public.void_supplier_invoice(uuid, text) to authenticated;

-- Private bucket for invoice photos and PDFs (10 MB each). Admins upload and
-- read them (signed links); the scan-invoice function reads them as service role.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices', 'invoices', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Admins upload invoice files" on storage.objects;
drop policy if exists "Admins read invoice files" on storage.objects;
drop policy if exists "Admins delete invoice files" on storage.objects;
create policy "Admins upload invoice files" on storage.objects for insert to authenticated
  with check (bucket_id = 'invoices' and public.is_admin());
create policy "Admins read invoice files" on storage.objects for select to authenticated
  using (bucket_id = 'invoices' and public.is_admin());
-- only uploads that were never posted (a cancelled scan); posted originals are kept for audit
create policy "Admins delete invoice files" on storage.objects for delete to authenticated
  using (bucket_id = 'invoices' and public.is_admin()
         and not exists (select 1 from public.supplier_invoices si where si.file_path = storage.objects.name)
         and not exists (select 1 from public.accounting_entries ae where ae.receipt_path = storage.objects.name));

-- ---------------------------------------------------------------------------
-- Staff and wages (Staff tab). employees is the staff list with their usual
-- pay; pay_wages records one or more wage payments, each as a "wages"
-- expense in the ledger plus a wage_payments row for the person's history.
-- A wrong payment is voided with void_expense on its ledger entry.
-- ---------------------------------------------------------------------------
create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (char_length(trim(full_name)) between 2 and 120),
  job_title text,
  phone text,
  pay_amount numeric(12,2) not null default 0 check (pay_amount >= 0),
  pay_frequency text not null default 'monthly' check (pay_frequency in ('monthly', 'fortnightly', 'weekly', 'daily')),
  start_date date,
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists employees_touch on public.employees;
create trigger employees_touch before update on public.employees
for each row execute function public.touch_updated_at();

create table if not exists public.wage_payments (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  period text not null,
  amount numeric(12,2) not null check (amount > 0),
  method text,
  note text,
  entry_id uuid not null references public.accounting_entries(id),
  paid_by text,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  void_id uuid references public.voids(id)
);
create index if not exists idx_wage_payments_employee on public.wage_payments(employee_id, created_at desc);
create index if not exists idx_wage_payments_created on public.wage_payments(created_at desc);

alter table public.employees enable row level security;
alter table public.wage_payments enable row level security;
drop policy if exists "Admins read employees" on public.employees;
drop policy if exists "Admins insert employees" on public.employees;
drop policy if exists "Admins update employees" on public.employees;
create policy "Admins read employees" on public.employees for select to authenticated using (public.is_admin());
create policy "Admins insert employees" on public.employees for insert to authenticated with check (public.is_admin());
create policy "Admins update employees" on public.employees for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "Admins read wage payments" on public.wage_payments;
create policy "Admins read wage payments" on public.wage_payments for select to authenticated using (public.is_admin());

-- p_items: [{ "employee_id": uuid, "amount": number, "note": text }]. Returns how many were paid.
create or replace function public.pay_wages(p_period text, p_method text, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period text := left(trim(coalesce(p_period, '')), 60);
  v_method text := left(nullif(trim(p_method), ''), 40);
  v_item jsonb;
  v_emp public.employees%rowtype;
  v_amt numeric;
  v_note text;
  v_entry public.accounting_entries%rowtype;
  v_count integer := 0;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_period = '' then raise exception 'Enter the pay period (e.g. December 2026)'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Choose who is being paid';
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    select * into v_emp from public.employees where id = (v_item ->> 'employee_id')::uuid;
    if not found then raise exception 'Employee not found'; end if;
    v_amt := round((v_item ->> 'amount')::numeric, 2);
    if v_amt is null or v_amt <= 0 then raise exception 'Enter the amount for %', v_emp.full_name; end if;
    v_note := left(nullif(trim(v_item ->> 'note'), ''), 200);

    v_entry := public.record_expense('expense', v_amt,
      left('Wages: ' || v_emp.full_name || ', ' || v_period || coalesce(' (' || v_note || ')', '') || coalesce(' by ' || v_method, ''), 300),
      'wages');
    insert into public.wage_payments (employee_id, period, amount, method, note, entry_id, paid_by)
    values (v_emp.id, v_period, v_amt, v_method, v_note, v_entry.id, coalesce(auth.jwt() ->> 'email', 'unknown'));
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- Voids an expense or other-income entry (including a wage payment) with an opposite entry.
create or replace function public.void_expense(p_entry_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e public.accounting_entries%rowtype;
  v_void public.voids%rowtype;
  v_reason text := trim(p_reason);
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;

  select * into v_e from public.accounting_entries where id = p_entry_id for update;
  if not found then raise exception 'Entry not found'; end if;
  if v_e.entry_type not in ('expense', 'income') then
    raise exception 'Only expenses and other income can be voided here. Void sales, purchases and payments from their own tab.';
  end if;
  if v_e.reversal_of is not null then raise exception 'This is a correction entry and cannot be voided'; end if;
  if v_e.voided_at is not null then raise exception 'This entry is already voided'; end if;
  if v_e.invoice_id is not null then
    raise exception 'This expense came from a supplier invoice. Void the whole invoice under Purchases > Supplier invoices.';
  end if;

  insert into public.voids (entity_type, entity_id, reason, voided_by, snapshot)
  values ('expense', v_e.id, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'), to_jsonb(v_e))
  returning * into v_void;

  insert into public.accounting_entries (entry_type, amount, description, category, reversal_of)
  values (v_e.entry_type, -v_e.amount, left('VOID ' || v_e.description || '. Reason: ' || v_reason, 500), v_e.category, v_e.id);

  update public.accounting_entries set voided_at = v_void.voided_at, void_id = v_void.id where id = v_e.id;
  update public.wage_payments set voided_at = v_void.voided_at, void_id = v_void.id where entry_id = v_e.id;
  return v_void.id;
end;
$$;

-- Expenses per category for the Accounting tab (voids net out in the period they are voided).
create or replace function public.expense_breakdown(p_from timestamptz default null, p_to timestamptz default null)
returns table (category text, amount numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(e.category, 'uncategorised'), sum(-e.amount)
    from public.accounting_entries e
   where e.entry_type = 'expense'
     and (p_from is null or e.created_at >= p_from) and (p_to is null or e.created_at < p_to)
   group by 1
  having sum(-e.amount) <> 0
   order by 2 desc;
$$;

revoke all on function public.pay_wages(text, text, jsonb) from public, anon;
revoke all on function public.void_expense(uuid, text) from public, anon;
revoke all on function public.expense_breakdown(timestamptz, timestamptz) from public, anon;
grant execute on function public.pay_wages(text, text, jsonb) to authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;
grant execute on function public.expense_breakdown(timestamptz, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- Date corrections. A purchase entered on the wrong day (or entered late) can
-- be moved to the day the stock was received. Stock, cost and amounts do not
-- change; the purchase and its ledger entry move together and the change is
-- logged in date_changes (who, when, from, to, why).
-- ---------------------------------------------------------------------------
create table if not exists public.date_changes (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null check (entity_type in ('purchase', 'purchase_void')),
  entity_id uuid not null,
  old_at timestamptz not null,
  new_at timestamptz not null,
  reason text not null check (char_length(trim(reason)) between 5 and 500),
  changed_by text not null,
  changed_at timestamptz not null default now()
);
create index if not exists idx_date_changes_changed on public.date_changes(changed_at desc);
alter table public.date_changes drop constraint if exists date_changes_entity_type_check;
alter table public.date_changes add constraint date_changes_entity_type_check check (entity_type in ('purchase', 'purchase_void'));
alter table public.date_changes enable row level security;
drop policy if exists "Admins read date changes" on public.date_changes;
create policy "Admins read date changes" on public.date_changes for select to authenticated using (public.is_admin());

create or replace function public.set_purchase_date(p_purchase_id uuid, p_received_on date, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p public.purchases%rowtype;
  v_reason text := trim(p_reason);
  v_today date := (now() at time zone 'Africa/Harare')::date;
  v_entry uuid;
  v_at timestamptz;
begin
  if not public.is_admin() then raise exception 'Not authorised'; end if;
  if v_reason is null or char_length(v_reason) < 5 then raise exception 'Please give a reason (at least 5 characters)'; end if;
  if p_received_on is null or p_received_on > v_today then raise exception 'Choose a date that is not in the future'; end if;
  if p_received_on < v_today - 366 then raise exception 'The date received can be at most a year ago'; end if;

  select * into v_p from public.purchases where id = p_purchase_id for update;
  if not found then raise exception 'Purchase not found'; end if;
  if v_p.voided_at is not null then raise exception 'A voided purchase cannot be re-dated'; end if;
  v_at := (p_received_on + time '12:00') at time zone 'Africa/Harare';
  if v_at = v_p.created_at then return; end if;

  -- Older purchases have no entry_id: their ledger entry was written in the same
  -- transaction, so it has the same timestamp, amount and quantity.
  v_entry := v_p.entry_id;
  if v_entry is null then
    select e.id into v_entry
      from public.accounting_entries e
     where e.entry_type = 'purchase' and e.created_at = v_p.created_at and e.amount = -v_p.total_cost
       and e.description like 'Purchase: ' || v_p.qty_bought || ' x %'
       and not exists (select 1 from public.purchases o where o.entry_id = e.id)
     limit 1;
  end if;

  update public.purchases set created_at = v_at, entry_id = coalesce(entry_id, v_entry) where id = v_p.id;
  if v_entry is not null then
    update public.accounting_entries set created_at = v_at where id = v_entry;
  end if;

  insert into public.date_changes (entity_type, entity_id, old_at, new_at, reason, changed_by)
  values ('purchase', v_p.id, v_p.created_at, v_at, v_reason, coalesce(auth.jwt() ->> 'email', 'unknown'));
end;
$$;

revoke all on function public.set_purchase_date(uuid, date, text) from public, anon;
grant execute on function public.set_purchase_date(uuid, date, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Public price list for the website (products.html shows "from" prices).
-- The only inventory data visitors can read: name, type, sheet/length size and
-- selling prices of active products that have a price. Never stock or cost.
-- ---------------------------------------------------------------------------
drop function if exists public.public_prices();
create or replace function public.public_prices()
returns table (id uuid, product_name text, kind text, selling_price numeric, cut_price numeric,
               sheet_width_mm integer, sheet_height_mm integer, length_mm integer, whole_price numeric)
language sql
stable
security definer
set search_path = public
as $$
  select i.id, i.product_name, i.kind, i.selling_price, i.cut_price, i.sheet_width_mm, i.sheet_height_mm, i.length_mm, i.whole_price
    from public.inventory i
   where i.archived_at is null and i.selling_price > 0
   order by i.product_name;
$$;
revoke all on function public.public_prices() from public;
grant execute on function public.public_prices() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Emails sent to applicants from the Careers tab (e.g. rejection letters) via
-- the reply-application edge function (service role). Admins can read; nobody
-- can edit or delete. Removed with the application.
-- ---------------------------------------------------------------------------
create table if not exists public.application_messages (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.job_applications(id) on delete cascade,
  kind text not null default 'message' check (kind in ('message', 'rejection')),
  sent_by text not null,
  to_email text not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_application_messages_app on public.application_messages(application_id, created_at);
alter table public.application_messages enable row level security;
drop policy if exists "Admins read application messages" on public.application_messages;
create policy "Admins read application messages" on public.application_messages for select to authenticated using (public.is_admin());