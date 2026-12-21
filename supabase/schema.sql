-- Task planner: run this once in Supabase → SQL Editor → New query.
-- One table holds tasks, people, catch-up draws, house jobs, the Bible reading plan and spending money for every user.
-- Safe to run again: it only adds what is missing.
-- Row-level security means each signed-in person can only see and change their own rows.

create table if not exists public.items (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null,
  id         text        not null,
  data       jsonb       not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, id)
);

-- Only the kinds of data the app uses.
alter table public.items drop constraint if exists items_kind_check;
alter table public.items add constraint items_kind_check
  check (kind in ('task', 'person', 'draw', 'job', 'bible', 'spend', 'budget'));

alter table public.items enable row level security;

-- Table access: signed-in people only (row-level security below still limits each to their own rows).
-- Strangers who aren't signed in get nothing at all.
revoke all on public.items from anon;
grant select, insert, update, delete on public.items to authenticated;

drop policy if exists "Own items: read"   on public.items;
drop policy if exists "Own items: add"    on public.items;
drop policy if exists "Own items: change" on public.items;
drop policy if exists "Own items: remove" on public.items;
create policy "Own items: read"   on public.items for select using (auth.uid() = user_id);
create policy "Own items: add"    on public.items for insert with check (auth.uid() = user_id);
create policy "Own items: change" on public.items for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Own items: remove" on public.items for delete using (auth.uid() = user_id);

-- Live updates: tells the other device straight away when something changes.
do $$ begin
  alter publication supabase_realtime add table public.items;
exception when duplicate_object then null;
end $$;
