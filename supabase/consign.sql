-- =========================================================
-- 로컬푸드 위탁재고 (매장별 · 기준상품 · 소비기한, 단위 = 포)
-- schema.sql 실행 후 SQL Editor 에 붙여넣고 Run (여러 번 실행해도 안전)
--
--   창고 lots(박스)  ──이관──▶  c_lots(포, 매장별)  ──정산서 판매──▶ 차감(FEFO)
--   이관 시 박스입수(products.box_qty)만큼 포로 환산, 소비기한은 그대로 따라감
--   소비기한을 모르는 재고는 9999-12-31(= 소비기한 미확인) 로트에 둠
-- =========================================================

alter table products  add column if not exists base_code  text;
alter table movements add column if not exists c_batch_id bigint;

-- 기준상품 (포 단위로 합산되는 단위 상품)
create table if not exists bases (
  base_code  text primary key,
  name       text not null,
  unit_price int,                       -- 기준 판매가(원/포), 정산서 환산 검증용
  sort       int not null default 0
);

-- 위탁 매장
create table if not exists stores (
  store_code text primary key,
  name       text not null,
  sort       int not null default 0,
  active     boolean not null default true
);

-- 정산서 품목명 + 단위 → 기준상품 · 포수
create table if not exists sales_map (
  id        bigserial primary key,
  item_name text not null,
  unit      text not null,
  base_code text not null references bases(base_code),
  per_ea    int  not null check (per_ea > 0),
  note      text,
  unique (item_name, unit)
);

-- 매장 위탁 로트 (매장 · 기준상품 · 소비기한)
create table if not exists c_lots (
  id          bigserial primary key,
  store_code  text not null references stores(store_code),
  base_code   text not null references bases(base_code),
  expiry_date date not null,
  qty         int  not null default 0,  -- 포
  unique (store_code, base_code, expiry_date)
);

-- 처리 묶음 (이관 1건 / 정산서 1개 / 실사 1회)
create table if not exists c_batches (
  id         bigserial primary key,
  store_code text not null references stores(store_code),
  kind       text not null check (kind in ('transfer','sales','count')),
  title      text,
  biz_date   date,
  month      text,                      -- 정산월 YYYY-MM
  file_name  text,
  file_hash  text,
  total_ea   int     not null default 0,
  deduct     boolean not null default true,   -- 정산서: 재고 차감 여부 (과거 실적만 기록하면 false)
  amount     numeric not null default 0,
  fee        numeric not null default 0,
  pay        numeric not null default 0,
  status     text not null default 'applied' check (status in ('applied','reverted')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index if not exists c_batches_sales_once
  on c_batches(store_code, month) where kind = 'sales' and status = 'applied';

create table if not exists c_movements (
  id         bigserial primary key,
  batch_id   bigint not null references c_batches(id),
  c_lot_id   bigint not null references c_lots(id),
  qty        int  not null,
  is_revert  boolean not null default false,
  memo       text,
  created_at timestamptz not null default now()
);
create index if not exists c_movements_batch on c_movements(batch_id);

create table if not exists c_sales_lines (
  id        bigserial primary key,
  batch_id  bigint not null references c_batches(id) on delete cascade,
  item_name text, unit text,
  price numeric, qty numeric, rate numeric, amount numeric, fee numeric, pay numeric,
  base_code text, per_ea int, ea int
);
create index if not exists c_sales_lines_batch on c_sales_lines(batch_id);

-- ---------------------------------------------------------
-- 내부 함수
-- ---------------------------------------------------------
create or replace function _c_lot(p_store text, p_base text, p_exp date)
returns bigint language plpgsql as $$
declare v bigint;
begin
  insert into c_lots(store_code, base_code, expiry_date) values (p_store, p_base, p_exp)
    on conflict (store_code, base_code, expiry_date) do nothing;
  select id into v from c_lots
    where store_code = p_store and base_code = p_base and expiry_date = p_exp for update;
  return v;
end $$;

create or replace function _c_add(p_batch bigint, p_lot bigint, p_qty int, p_memo text)
returns void language plpgsql as $$
begin
  if p_qty = 0 then return; end if;
  update c_lots set qty = qty + p_qty where id = p_lot;
  insert into c_movements(batch_id, c_lot_id, qty, memo) values (p_batch, p_lot, p_qty, p_memo);
end $$;

-- ---------------------------------------------------------
-- 창고 → 매장 이관
--   p_rows: [{"row":1,"product_code":"AG00356","expiry_date":"2028-02-20","boxes":3,"deduct":true}]
--   deduct=true  : 창고 로트에서 박스 차감 (소비기한 비우면 FEFO, 경과 로트 제외)
--   deduct=false : 창고 차감 없이 매장 재고만 추가 (소비기한 비우면 '미확인')
-- ---------------------------------------------------------
create or replace function consign_transfer(p_store text, p_date date, p_memo text, p_rows jsonb)
returns jsonb language plpgsql as $$
declare
  r jsonb; v_b bigint; v_p products%rowtype; v_exp date; v_box int; v_ded boolean;
  v_lot lots%rowtype; v_remain int; v_take int; v_total int := 0; n int := 0; v_row text; v_store text;
begin
  select name into v_store from stores where store_code = p_store;
  if v_store is null then raise exception '없는 매장입니다: %', p_store; end if;

  insert into c_batches(store_code, kind, title, biz_date)
    values (p_store, 'transfer', coalesce(nullif(p_memo, ''), '창고 → ' || v_store || ' 이관'), coalesce(p_date, current_date))
    returning id into v_b;

  for r in select * from jsonb_array_elements(p_rows) loop
    n := n + 1; v_row := coalesce(r->>'row', n::text);
    select * into v_p from products where product_code = r->>'product_code';
    if not found then raise exception '%행: 등록되지 않은 상품코드 %', v_row, r->>'product_code'; end if;
    if v_p.base_code is null or v_p.box_qty is null then
      raise exception '%행: % 의 기준상품 또는 박스입수가 비어 있습니다 (로컬푸드 위탁 → 환산 기준)', v_row, v_p.product_code;
    end if;
    v_box := (r->>'boxes')::int;
    if v_box is null or v_box <= 0 then raise exception '%행: 박스 수 오류 (%)', v_row, r->>'boxes'; end if;
    v_exp := nullif(r->>'expiry_date', '')::date;
    v_ded := coalesce((r->>'deduct')::boolean, true);

    if not v_ded then
      perform _c_add(v_b, _c_lot(p_store, v_p.base_code, coalesce(v_exp, date '9999-12-31')),
                     v_box * v_p.box_qty, v_p.product_code || ' ' || v_box || '박스 (창고 차감 없음)');
    elsif v_exp is not null then
      select * into v_lot from lots where product_code = v_p.product_code and expiry_date = v_exp for update;
      if not found then raise exception '%행: 창고에 없는 자식코드 %-%', v_row, v_p.product_code, to_char(v_exp, 'YYYYMMDD'); end if;
      if v_lot.qty < v_box then
        raise exception '%행: 창고 재고 부족 % (현재 %, 요청 %)', v_row, v_lot.lot_code, v_lot.qty, v_box;
      end if;
      update lots set qty = qty - v_box where id = v_lot.id;
      insert into movements(lot_id, kind, qty, ref, memo, c_batch_id)
        values (v_lot.id, 'out', -v_box, v_store, '위탁 이관 #' || v_b, v_b);
      perform _c_add(v_b, _c_lot(p_store, v_p.base_code, v_exp), v_box * v_p.box_qty, v_p.product_code || ' ' || v_box || '박스');
    else
      v_remain := v_box;
      for v_lot in select * from lots
                   where product_code = v_p.product_code and qty > 0 and expiry_date >= current_date
                   order by expiry_date for update loop
        v_take := least(v_lot.qty, v_remain);
        update lots set qty = qty - v_take where id = v_lot.id;
        insert into movements(lot_id, kind, qty, ref, memo, c_batch_id)
          values (v_lot.id, 'out', -v_take, v_store, '위탁 이관 #' || v_b || ' (FEFO)', v_b);
        perform _c_add(v_b, _c_lot(p_store, v_p.base_code, v_lot.expiry_date), v_take * v_p.box_qty,
                       v_p.product_code || ' ' || v_take || '박스 (FEFO)');
        v_remain := v_remain - v_take;
        exit when v_remain = 0;
      end loop;
      if v_remain > 0 then raise exception '%행: % 창고 재고 부족 (부족 %박스)', v_row, v_p.product_code, v_remain; end if;
    end if;
    v_total := v_total + v_box * v_p.box_qty;
  end loop;

  update c_batches set total_ea = v_total where id = v_b;
  return jsonb_build_object('batch_id', v_b, 'total_ea', v_total);
end $$;

-- ---------------------------------------------------------
-- 정산서(공급자별 영업집계) 반영
--   p_lines: [{"item_name":"헬로아이 배도라지","unit":"1박스","price":8000,"qty":44,"rate":11,"amount":352000,"fee":38720,"pay":313280}]
--   기준상품별 판매 포수를 소비기한 빠른 로트부터 차감, 부족분은 '미확인' 로트를 마이너스로
-- ---------------------------------------------------------
create or replace function consign_sales(p_store text, p_month text, p_period text, p_file_name text,
                                         p_file_hash text, p_deduct boolean, p_lines jsonb)
returns jsonb language plpgsql as $$
declare
  r jsonb; v_b bigint; m sales_map%rowtype; v_ea int; b record; l record;
  v_remain int; v_take int; v_store text;
begin
  select name into v_store from stores where store_code = p_store;
  if v_store is null then raise exception '없는 매장입니다: %', p_store; end if;
  if p_month !~ '^\d{4}-\d{2}$' then raise exception '정산월 형식 오류: %', p_month; end if;
  if exists (select 1 from c_batches where store_code = p_store and kind = 'sales' and month = p_month and status = 'applied') then
    raise exception '% %월 정산서가 이미 반영되어 있습니다. 이력에서 되돌린 뒤 다시 올리세요', v_store, p_month;
  end if;

  insert into c_batches(store_code, kind, title, month, file_name, file_hash, deduct, biz_date)
    values (p_store, 'sales', '정산서 ' || p_month || coalesce(' (' || nullif(p_period, '') || ')', ''),
            p_month, p_file_name, p_file_hash, coalesce(p_deduct, true),
            (to_date(p_month || '-01', 'YYYY-MM-DD') + interval '1 month - 1 day')::date)
    returning id into v_b;

  for r in select * from jsonb_array_elements(p_lines) loop
    select * into m from sales_map where item_name = r->>'item_name' and unit = r->>'unit';
    if not found then raise exception '포 환산 규칙이 없습니다: % / %', r->>'item_name', r->>'unit'; end if;
    v_ea := round(coalesce((r->>'qty')::numeric, 0) * m.per_ea)::int;
    insert into c_sales_lines(batch_id, item_name, unit, price, qty, rate, amount, fee, pay, base_code, per_ea, ea)
      values (v_b, r->>'item_name', r->>'unit', (r->>'price')::numeric, (r->>'qty')::numeric, (r->>'rate')::numeric,
              coalesce((r->>'amount')::numeric, 0), coalesce((r->>'fee')::numeric, 0), coalesce((r->>'pay')::numeric, 0),
              m.base_code, m.per_ea, v_ea);
  end loop;

  update c_batches c set total_ea = s.ea, amount = s.amount, fee = s.fee, pay = s.pay
    from (select coalesce(sum(ea),0) ea, coalesce(sum(amount),0) amount, coalesce(sum(fee),0) fee, coalesce(sum(pay),0) pay
          from c_sales_lines where batch_id = v_b) s
    where c.id = v_b;

  if coalesce(p_deduct, true) then
    for b in select base_code, sum(ea)::int ea from c_sales_lines where batch_id = v_b group by base_code loop
      if b.ea < 0 then   -- 반품이 판매보다 많은 경우: 미확인 로트로 되돌림
        perform _c_add(v_b, _c_lot(p_store, b.base_code, date '9999-12-31'), -b.ea, '정산 ' || p_month || ' 반품');
        continue;
      end if;
      v_remain := b.ea;
      for l in select id, qty from c_lots
               where store_code = p_store and base_code = b.base_code and qty > 0
               order by expiry_date for update loop
        exit when v_remain = 0;
        v_take := least(l.qty, v_remain);
        perform _c_add(v_b, l.id, -v_take, '판매 ' || p_month);
        v_remain := v_remain - v_take;
      end loop;
      if v_remain > 0 then
        perform _c_add(v_b, _c_lot(p_store, b.base_code, date '9999-12-31'), -v_remain, '판매 ' || p_month || ' — 장부 재고 부족분');
      end if;
    end loop;
  end if;

  return jsonb_build_object('batch_id', v_b, 'total_ea', (select total_ea from c_batches where id = v_b));
end $$;

-- ---------------------------------------------------------
-- 매장 실사
--   p_rows: [{"base_code":"BAEDORAJI","expiry_date":"2028-02-20","qty":120}]  → 해당 로트를 120포로
--           [{"base_code":"BAEDORAJI","expiry_date":null,"qty":300}]         → 상품 총량을 300포로 (차이는 '미확인' 로트)
-- ---------------------------------------------------------
create or replace function consign_count(p_store text, p_date date, p_memo text, p_rows jsonb)
returns jsonb language plpgsql as $$
declare r jsonb; v_b bigint; v_lot bigint; v_cur int; v_qty int; v_exp date; v_delta int; v_sum int := 0;
begin
  if not exists (select 1 from stores where store_code = p_store) then raise exception '없는 매장입니다: %', p_store; end if;
  insert into c_batches(store_code, kind, title, biz_date)
    values (p_store, 'count', coalesce(nullif(p_memo, ''), '매장 실사'), coalesce(p_date, current_date))
    returning id into v_b;
  for r in select * from jsonb_array_elements(p_rows) loop
    if not exists (select 1 from bases where base_code = r->>'base_code') then
      raise exception '없는 기준상품: %', r->>'base_code';
    end if;
    v_qty := (r->>'qty')::int;
    if v_qty is null or v_qty < 0 then raise exception '% 실사 수량 오류 (%)', r->>'base_code', r->>'qty'; end if;
    v_exp := nullif(r->>'expiry_date', '')::date;
    if v_exp is null then
      select coalesce(sum(qty), 0) into v_cur from c_lots where store_code = p_store and base_code = r->>'base_code';
      v_delta := v_qty - v_cur;
      v_lot := _c_lot(p_store, r->>'base_code', date '9999-12-31');
      perform _c_add(v_b, v_lot, v_delta, '실사 총량 ' || v_qty || '포');
    else
      v_lot := _c_lot(p_store, r->>'base_code', v_exp);
      select qty into v_cur from c_lots where id = v_lot;
      v_delta := v_qty - v_cur;
      perform _c_add(v_b, v_lot, v_delta, '실사 ' || v_qty || '포');
    end if;
    v_sum := v_sum + v_delta;
  end loop;
  update c_batches set total_ea = v_sum where id = v_b;
  return jsonb_build_object('batch_id', v_b, 'total_ea', v_sum);
end $$;

-- ---------------------------------------------------------
-- 되돌리기 (이관이면 창고 박스도 원복)
-- ---------------------------------------------------------
create or replace function consign_revert(p_batch bigint)
returns jsonb language plpgsql as $$
declare m record; v_cnt int := 0;
begin
  if not exists (select 1 from c_batches where id = p_batch and status = 'applied') then
    raise exception '되돌릴 수 없는 처리입니다 (#%)', p_batch;
  end if;
  for m in select * from c_movements where batch_id = p_batch and not is_revert loop
    update c_lots set qty = qty - m.qty where id = m.c_lot_id;
    if m.qty > 0 and (select qty from c_lots where id = m.c_lot_id) < 0 then
      raise exception '되돌리면 매장 재고가 마이너스가 됩니다 (이미 판매된 물량). 실사로 조정하세요';
    end if;
    insert into c_movements(batch_id, c_lot_id, qty, is_revert, memo) values (p_batch, m.c_lot_id, -m.qty, true, '#' || p_batch || ' 되돌리기');
    v_cnt := v_cnt + 1;
  end loop;
  for m in select * from movements where c_batch_id = p_batch and kind <> 'revert' loop
    update lots set qty = qty - m.qty where id = m.lot_id;
    insert into movements(lot_id, kind, qty, memo, c_batch_id) values (m.lot_id, 'revert', -m.qty, '위탁 이관 #' || p_batch || ' 취소', p_batch);
  end loop;
  update c_batches set status = 'reverted' where id = p_batch;
  return jsonb_build_object('reverted', v_cnt);
end $$;

-- ---------------------------------------------------------
-- 보안: 로그인한 사용자만
-- ---------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['bases','stores','sales_map','c_lots','c_batches','c_movements','c_sales_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "auth_all" on %I', t);
    execute format('create policy "auth_all" on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

revoke execute on function _c_lot(text,text,date), _c_add(bigint,bigint,int,text),
  consign_transfer(text,date,text,jsonb), consign_sales(text,text,text,text,text,boolean,jsonb),
  consign_count(text,date,text,jsonb), consign_revert(bigint) from anon, public;
grant execute on function _c_lot(text,text,date), _c_add(bigint,bigint,int,text),
  consign_transfer(text,date,text,jsonb), consign_sales(text,text,text,text,text,boolean,jsonb),
  consign_count(text,date,text,jsonb), consign_revert(bigint) to authenticated;

-- =========================================================
-- 기준정보
-- =========================================================
insert into bases (base_code, name, unit_price, sort) values
  ('BAEDORAJI', '배도라지 80ML',        800, 1),
  ('APPLE',     '달콤사과 100ML',       800, 2),
  ('BORI',      '유기농 보리보리 100ML', 700, 3),
  ('STICK',     '배도라지진액스틱 10g',  442, 4)
on conflict (base_code) do nothing;

insert into stores (store_code, name, sort) values
  ('BITGARAM',  '빛가람점', 1),
  ('NAMPYEONG', '남평농협', 2),
  ('SANPO',     '산포농협', 3)
on conflict (store_code) do nothing;

-- 매장 판매단위(낱개·10팩·스틱 박스) 코드 — 창고 재고가 없어도 이관 환산용으로 등록
insert into products (product_code, name, full_name, box_qty) values
  ('AG00265', '배도라지 1',  '헬로아이 배도라지_80ML*1EA(제품)_좋은영농(1EA)', 1),
  ('AG00214', '배도라지 10', '헬로아이 배도라지_80ML*10EA*1(IB)(제품)_좋은영농(10EA)', 10),
  ('AG00266', '달콤사과 1',  '헬로아이 달콤사과_100ML*1EA(제품)_좋은영농(1EA)', 1),
  ('AG00269', '달콤사과 10', '헬로아이 달콤사과_100ML*10EA*1(IB)(제품)_좋은영농(10EA)', 10),
  ('AG00351', '보리보리 1',  '헬로아이 유기농 보리보리_100ML*1EA(제품)_좋은영농(1EA)', 1),
  ('AG00346', '보리보리 10', '헬로아이 유기농 보리보리_100ML*10EA*1(IB)(제품)_좋은영농(10EA)', 10),
  ('AG00280', '진액스틱 15', '나주이가 배도라지진액스틱_10g*15EA*1(IB)(제품)_좋은영농(15EA)', 15),
  ('AG00278', '진액스틱 45', '나주이가 배도라지진액스틱_10g*15EA*3(IB)*1CB_좋은영농(45EA)', 45)
on conflict (product_code) do nothing;

update products set base_code = 'BAEDORAJI' where base_code is null and product_code in ('AG00265','AG00214','AG00207','AG00208','AG00356');
update products set base_code = 'APPLE'     where base_code is null and product_code in ('AG00266','AG00269','AG00229','AG00230','AG00358');
update products set base_code = 'BORI'      where base_code is null and product_code in ('AG00351','AG00346','AG00336','AG00337','AG00359');
update products set base_code = 'STICK'     where base_code is null and product_code in ('AG00280','AG00278');

insert into sales_map (item_name, unit, base_code, per_ea, note) values
  ('헬로아이 배도라지',         '1박스', 'BAEDORAJI', 10, '로컬푸드 1박스 = 10포 팩 (8,000원)'),
  ('헬로아이 배도라지',         '1팩',   'BAEDORAJI', 1,  null),
  ('헬로아이 달콤사과',         '1박스', 'APPLE',     10, '로컬푸드 1박스 = 10포 팩'),
  ('헬로아이 달콤사과',         '1pack', 'APPLE',     1,  null),
  ('헬로아이 유기농 보리보리',  '1박스', 'BORI',      10, '로컬푸드 1박스 = 10포 팩'),
  ('헬로아이 유기농 보리보리',  '1팩',   'BORI',      1,  null),
  ('배도라지 진액스틱',         '45포',  'STICK',     45, null),
  ('[진도판매]헬로아이배도라지', '1속',   'BAEDORAJI', 10, '확인 필요: 1속=10포 가정, 포당 712원·수수료 0%')
on conflict (item_name, unit) do nothing;

-- =========================================================
-- 빛가람점 기존 기록 (처음 한 번만)
--   10월 정산서: 판매 실적만 기록 (재고 차감 안 함 — 시스템 시작 전 판매)
--   11/6 입고: 배도라지 80포 박스 3개 = 240포, 소비기한 미확인, 창고 차감 없음
--   → 11월 기초재고는 '실사'로 입력하세요
-- =========================================================
do $$
begin
  if not exists (select 1 from c_batches where store_code = 'BITGARAM') then
    perform consign_sales('BITGARAM', '2026-10', '20261001~20261031', '공급자별 영업집계_빛가람점_10월.xlsx', null, false,
      '[{"item_name":"헬로아이 배도라지","unit":"1박스","price":8000,"qty":44,"rate":11,"amount":352000,"fee":38720,"pay":313280},
        {"item_name":"헬로아이 배도라지","unit":"1팩","price":800,"qty":222,"rate":11,"amount":177600,"fee":19536,"pay":158064},
        {"item_name":"헬로아이 달콤사과","unit":"1pack","price":800,"qty":268,"rate":11,"amount":214400,"fee":23584,"pay":190816},
        {"item_name":"헬로아이 달콤사과","unit":"1박스","price":8000,"qty":24,"rate":11,"amount":192000,"fee":21120,"pay":170880},
        {"item_name":"배도라지 진액스틱","unit":"45포","price":19900,"qty":165,"rate":11,"amount":3283500,"fee":361185,"pay":2922315},
        {"item_name":"헬로아이 유기농 보리보리","unit":"1박스","price":7000,"qty":13,"rate":11,"amount":91000,"fee":10010,"pay":80990},
        {"item_name":"헬로아이 유기농 보리보리","unit":"1팩","price":700,"qty":71,"rate":11,"amount":49700,"fee":5467,"pay":44233},
        {"item_name":"[진도판매]헬로아이배도라지","unit":"1속","price":7120,"qty":3,"rate":0,"amount":21360,"fee":0,"pay":21360}]'::jsonb);
    perform consign_transfer('BITGARAM', date '2026-11-06', '11/6 빛가람점 입고 (기존 기록)',
      '[{"product_code":"AG00356","boxes":3,"deduct":false}]'::jsonb);
  end if;
end $$;
