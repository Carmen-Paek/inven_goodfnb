-- =========================================================
-- 발주 · 생산요청 이력 (order.js)  — SQL Editor 에 붙여넣고 Run (여러 번 실행해도 안전)
--   실행 전에는 생산요청 이력이 각자 브라우저에만 저장되고, 실행 후에는 팀이 함께 봅니다.
-- =========================================================
create table if not exists prod_orders (
  id          text primary key,                 -- 화면에서 만든 고유값
  po_no       text not null,                    -- 발주번호 예: PO-20261123-01
  status      text not null default 'open' check (status in ('open','done','cancel')),
  data        jsonb not null,                   -- 발주일 · 입고요청일 · 품목 · 단가 등 생산요청서 전체
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists prod_orders_no on prod_orders(po_no);

alter table prod_orders enable row level security;
drop policy if exists "auth_all" on prod_orders;
create policy "auth_all" on prod_orders for all to authenticated using (true) with check (true);
revoke all on prod_orders from anon;
