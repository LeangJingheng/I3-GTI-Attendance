-- Add location-free personal check-in records for monitor accounts.
create table if not exists public.monitor_attendance (
  id uuid primary key default gen_random_uuid(),
  monitor_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null references public.class_sessions(id) on delete cascade,
  class_date date not null,
  status public.attendance_status not null,
  checked_in_at timestamptz not null default now(),
  unique (monitor_id, session_id, class_date)
);

alter table public.monitor_attendance enable row level security;

drop policy if exists "monitor attendance read own or staff" on public.monitor_attendance;
create policy "monitor attendance read own or staff" on public.monitor_attendance
  for select to authenticated
  using (monitor_id = auth.uid() or public.is_staff());

create or replace function public.monitor_check_in_to_class(
  p_session_id uuid,
  p_class_date date
)
returns public.monitor_attendance
language plpgsql
security definer
set search_path = public
as $$
declare
  v_class public.class_sessions%rowtype;
  v_local_now timestamp;
  v_status public.attendance_status;
  v_result public.monitor_attendance%rowtype;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if not public.is_monitor() then raise exception 'Only monitors can use monitor check-in.'; end if;
  if p_session_id is null or p_class_date is null then
    raise exception 'Choose a class session to check in.';
  end if;
  if (now() at time zone 'Asia/Phnom_Penh')::date <> p_class_date then
    raise exception 'Monitor check-in is only available for today’s classes.';
  end if;

  select * into v_class from public.class_sessions where id = p_session_id;
  if not found then raise exception 'Class session not found.'; end if;

  if v_class.is_extra then
    if v_class.class_date <> p_class_date then raise exception 'This class is not scheduled for today.'; end if;
  elsif v_class.day_of_week <> extract(isodow from p_class_date)::smallint then
    raise exception 'This class is not scheduled for today.';
  end if;

  v_local_now := now() at time zone 'Asia/Phnom_Penh';
  if v_local_now::time < v_class.start_time - interval '15 minutes' then
    raise exception 'Check-in is not open yet.';
  end if;
  if v_local_now::time > v_class.end_time + interval '30 minutes' then
    raise exception 'The check-in window for this class has closed.';
  end if;

  v_status := case
    when v_local_now::time > v_class.start_time + interval '30 minutes'
      then 'Late'::public.attendance_status
    else 'Present'::public.attendance_status
  end;

  insert into public.monitor_attendance(monitor_id, session_id, class_date, status)
  values (auth.uid(), p_session_id, p_class_date, v_status)
  on conflict (monitor_id, session_id, class_date) do nothing
  returning * into v_result;
  if not found then raise exception 'You have already checked in for this class.'; end if;

  return v_result;
end;
$$;

revoke all on function public.monitor_check_in_to_class(uuid,date) from public;
grant execute on function public.monitor_check_in_to_class(uuid,date) to authenticated;
grant select on public.monitor_attendance to authenticated;

notify pgrst, 'reload schema';
