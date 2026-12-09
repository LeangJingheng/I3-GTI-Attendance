-- I3-GTI Attendance: run this entire file in Supabase SQL Editor.
-- The public browser app uses only the Supabase anon/publishable key.
-- Never put a service_role key in Vercel or frontend code.

create extension if not exists pgcrypto;

do $$ begin
  create type public.app_role as enum ('student', 'monitor', 'professor');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.attendance_status as enum ('Present', 'Late');
exception when duplicate_object then null; end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role public.app_role not null default 'student',
  full_name text,
  created_at timestamptz not null default now()
);

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  student_id text not null unique,
  full_name text not null,
  gender text not null check (gender in ('M','F')),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.class_sessions (
  id uuid primary key default gen_random_uuid(),
  subject text not null,
  day_of_week smallint check (day_of_week between 1 and 5), -- ISO: Monday=1
  class_date date,
  start_time time not null,
  end_time time not null,
  room text,
  teacher text,
  is_extra boolean not null default false,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (end_time > start_time),
  check ((is_extra and class_date is not null and day_of_week is null) or (not is_extra and class_date is null and day_of_week is not null))
);

create table if not exists public.attendance (
  id uuid primary key default gen_random_uuid(),
  class_date date not null,
  session_id uuid not null references public.class_sessions(id) on delete cascade,
  student_id text not null references public.students(student_id),
  full_name text not null,
  status public.attendance_status not null,
  checked_in_at timestamptz not null default now(),
  check_in_latitude double precision,
  check_in_longitude double precision,
  check_in_distance_m integer,
  unique (class_date, session_id, student_id)
);

alter table public.attendance
  add column if not exists check_in_latitude double precision,
  add column if not exists check_in_longitude double precision,
  add column if not exists check_in_distance_m integer;

create index if not exists attendance_date_session_idx on public.attendance(class_date, session_id);
create index if not exists students_auth_user_idx on public.students(auth_user_id);

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.profiles where id = auth.uid() and role in ('monitor','professor')); $$;

create or replace function public.is_monitor()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'monitor'); $$;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles(id, role, full_name)
  values (new.id, 'student', coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.students enable row level security;
alter table public.class_sessions enable row level security;
alter table public.attendance enable row level security;

drop policy if exists "profiles read self or staff" on public.profiles;
create policy "profiles read self or staff" on public.profiles for select to authenticated using (id = auth.uid() or public.is_staff());
drop policy if exists "students read self or staff" on public.students;
create policy "students read self or staff" on public.students for select to authenticated using (auth_user_id = auth.uid() or public.is_staff());
drop policy if exists "class sessions read authenticated" on public.class_sessions;
create policy "class sessions read authenticated" on public.class_sessions for select to authenticated using (true);
drop policy if exists "monitor manages extra sessions" on public.class_sessions;
create policy "monitor manages extra sessions" on public.class_sessions for all to authenticated
using (public.is_monitor() and is_extra) with check (public.is_monitor() and is_extra);
drop policy if exists "attendance read self or staff" on public.attendance;
create policy "attendance read self or staff" on public.attendance for select to authenticated using (
  public.is_staff() or exists (select 1 from public.students s where s.student_id = attendance.student_id and s.auth_user_id = auth.uid())
);

-- Students cannot insert arbitrary attendance rows. They must call this validated RPC.
drop function if exists public.check_in_to_class(uuid, date);
drop function if exists public.check_in_to_class(uuid, date, double precision, double precision);
drop function if exists public.check_in_to_class(date, double precision, double precision, uuid);
create or replace function public.check_in_to_class(
  p_session_id uuid,
  p_class_date date,
  p_latitude double precision,
  p_longitude double precision
)
returns public.attendance
language plpgsql security definer set search_path = public
as $$
declare
  v_student public.students%rowtype;
  v_class public.class_sessions%rowtype;
  v_local_now timestamp;
  v_status public.attendance_status;
  v_result public.attendance%rowtype;
  v_distance_m double precision;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  if p_latitude is null or p_latitude not between -90 and 90
    or p_longitude is null or p_longitude not between -180 and 180 then
    raise exception 'A valid device location is required to check in.';
  end if;
  v_distance_m := 2 * 6371000 * asin(sqrt(least(1.0,
    power(sin((radians(p_latitude) - radians(11.5703975)) / 2), 2)
    + cos(radians(11.5703975)) * cos(radians(p_latitude))
    * power(sin((radians(p_longitude) - radians(104.8980857)) / 2), 2)
  )));
  if v_distance_m > 800 then
    raise exception 'You must be within 800 metres of the campus to check in. Your location is about % metres away.', round(v_distance_m)::integer;
  end if;
  if (now() at time zone 'Asia/Phnom_Penh')::date <> p_class_date then raise exception 'Check-in is only available for today’s classes.'; end if;
  select * into v_student from public.students where auth_user_id = auth.uid();
  if not found then raise exception 'Your account is not linked to a student record. Contact the Monitor.'; end if;
  select * into v_class from public.class_sessions where id = p_session_id;
  if not found then raise exception 'Class session not found.'; end if;
  if v_class.is_extra then
    if v_class.class_date <> p_class_date then raise exception 'This class is not scheduled for today.'; end if;
  else
    if v_class.day_of_week <> extract(isodow from p_class_date)::smallint then raise exception 'This class is not scheduled for today.'; end if;
  end if;
  v_local_now := now() at time zone 'Asia/Phnom_Penh';
  if v_local_now::time < v_class.start_time - interval '15 minutes' then raise exception 'Check-in is not open yet.'; end if;
  if v_local_now::time > v_class.end_time + interval '30 minutes' then raise exception 'The check-in window for this class has closed.'; end if;
  v_status := case when v_local_now::time > v_class.start_time + interval '30 minutes' then 'Late'::public.attendance_status else 'Present'::public.attendance_status end;
  insert into public.attendance(
    class_date, session_id, student_id, full_name, status,
    check_in_latitude, check_in_longitude, check_in_distance_m
  )
  values (
    p_class_date, p_session_id, v_student.student_id, v_student.full_name, v_status,
    p_latitude, p_longitude, round(v_distance_m)::integer
  )
  on conflict (class_date, session_id, student_id) do nothing
  returning * into v_result;
  if not found then raise exception 'You have already checked in for this class.'; end if;
  return v_result;
end;
$$;

create or replace function public.set_attendance_status(
  p_session_id uuid,
  p_class_date date,
  p_student_id text,
  p_status text
)
returns public.attendance
language plpgsql security definer set search_path = public
as $$
declare
  v_student public.students%rowtype;
  v_class public.class_sessions%rowtype;
  v_result public.attendance%rowtype;
begin
  if not public.is_monitor() then raise exception 'Only monitors can record attendance manually.'; end if;

  select * into v_student from public.students where student_id = p_student_id;
  if not found then raise exception 'Student not found.'; end if;

  select * into v_class from public.class_sessions where id = p_session_id;
  if not found then raise exception 'Class session not found.'; end if;

  if v_class.is_extra then
    if v_class.class_date <> p_class_date then raise exception 'This class is not scheduled for that date.'; end if;
  else
    if v_class.day_of_week <> extract(isodow from p_class_date)::smallint then raise exception 'This class is not scheduled for that date.'; end if;
  end if;

  if p_status = 'Absent' then
    delete from public.attendance
    where class_date = p_class_date and session_id = p_session_id and student_id = p_student_id
    returning * into v_result;
    return v_result;
  end if;

  if p_status not in ('Present','Late') then raise exception 'Invalid attendance status.'; end if;

  insert into public.attendance(class_date, session_id, student_id, full_name, status)
  values (p_class_date, p_session_id, v_student.student_id, v_student.full_name, p_status::public.attendance_status)
  on conflict (class_date, session_id, student_id)
  do update set status = excluded.status, full_name = excluded.full_name
  returning * into v_result;

  return v_result;
end;
$$;

create or replace function public.link_student_account(
  p_email text,
  p_student_id text
)
returns public.students
language plpgsql security definer set search_path = public, auth
as $$
declare
  v_user uuid;
  v_student public.students%rowtype;
begin
  if not public.is_monitor() then raise exception 'Only monitors can link student accounts.'; end if;

  select u.id into v_user
  from auth.users u
  where lower(u.email) = lower(p_email)
  limit 1;

  if v_user is null then raise exception 'No login account exists for this email.'; end if;

  select * into v_student
  from public.students
  where student_id = p_student_id;

  if not found then raise exception 'Student ID not found in the roster.'; end if;

  if exists (select 1 from public.students s where s.auth_user_id = v_user and s.student_id <> p_student_id) then
    raise exception 'This login is already linked to a different student.';
  end if;

  if exists (select 1 from public.students s where s.student_id = p_student_id and s.auth_user_id is not null and s.auth_user_id <> v_user) then
    raise exception 'This student ID is already linked to another login.';
  end if;

  update public.students
  set auth_user_id = v_user
  where student_id = p_student_id
  returning * into v_student;

  return v_student;
end;
$$;

revoke all on function public.check_in_to_class(uuid,date,double precision,double precision) from public;
grant execute on function public.check_in_to_class(uuid,date,double precision,double precision) to authenticated;
revoke all on function public.set_attendance_status(uuid,date,text,text) from public;
grant execute on function public.set_attendance_status(uuid,date,text,text) to authenticated;
revoke all on function public.link_student_account(text,text) from public;
grant execute on function public.link_student_account(text,text) to authenticated;

create or replace function public.claim_student_account(p_student_id text)
returns public.students
language plpgsql security definer set search_path = public
as $$
declare
  v_student public.students%rowtype;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  select * into v_student from public.students where student_id = p_student_id;
  if not found then raise exception 'Student ID not found in the roster.'; end if;
  if v_student.auth_user_id is not null and v_student.auth_user_id <> auth.uid() then
    raise exception 'This student ID is already linked to another login.';
  end if;
  if exists (select 1 from public.students where auth_user_id = auth.uid() and student_id <> p_student_id) then
    raise exception 'This login is already linked to a different student.';
  end if;
  update public.students set auth_user_id = auth.uid() where id = v_student.id returning * into v_student;
  return v_student;
end;
$$;

revoke all on function public.claim_student_account(text) from public;
grant execute on function public.claim_student_account(text) to authenticated;
notify pgrst, 'reload schema';
grant usage on schema public to authenticated;
grant select on public.profiles, public.students, public.class_sessions, public.attendance to authenticated;
grant insert, delete on public.class_sessions to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Timetable imported from the supplied standalone app. Day numbers use ISO weekday numbering.
with timetable(subject,day_of_week,start_time,end_time,room,teacher,is_extra) as (
  values
('RDM1 (Cours)',1,'08:00'::time,'08:55'::time,'I205','DOUNG Piseth',false),
('RDM1 (TD)',1,'09:10','11:05','I205','DOUNG Piseth',false),
('Français',1,'13:00','17:05',null,null,false),
('Anglais',2,'07:00','08:55','by group (I505–I609)',null,false),
('Analyse de cycle de vie (Cours)',2,'09:10','11:05','I303','EA Monika',false),
('Français',2,'13:00','17:05',null,null,false),
('Topographie (Cours)',3,'07:00','08:55','I205','OENG Thaileng',false),
('Topographie (TP)',3,'09:10','11:05','I205','OUCH Vanthet',false),
('Choice of Transp Infra & Sust (Course)',4,'07:00','08:55','I303','PRAK Visetharath',false),
('Statistics (TD)',4,'09:10','11:05','I303','DORN Dawin',false),
('Français',4,'13:00','17:05',null,null,false),
('AutoCAD (Course)',5,'08:00','08:55','K305','PLACK Sokhit',false),
('AutoCAD (TP)',5,'09:10','11:05','K305','PLACK Sokhit',false),
('Statistics (Course)',5,'13:00','14:55','I','PHOK Ponna',false),
('Transport Economics (Course)',5,'15:10','17:05','I304','VENG Leanghorng',false)
)
insert into public.class_sessions(subject,day_of_week,start_time,end_time,room,teacher,is_extra)
select t.*
from timetable t
where not exists (
  select 1
  from public.class_sessions s
  where s.is_extra = false
    and s.subject = t.subject
    and s.day_of_week = t.day_of_week
    and s.start_time = t.start_time
    and s.end_time = t.end_time
    and s.room is not distinct from t.room
);

-- Import the private class roster using the separate I3-GTI-Private-Student-Roster.sql file.

-- Monitor check-ins are location-free and stored separately from student attendance.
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

-- After creating each user in Supabase Authentication, link it to a roster row:
-- update public.students set auth_user_id = 'AUTH-USER-UUID' where student_id = 'e20240704';
-- Promote staff accounts (replace UUIDs with the Auth user IDs):
-- update public.profiles set role='monitor', full_name='Monitor' where id='AUTH-USER-UUID';
-- update public.profiles set role='professor', full_name='Professor Name' where id='AUTH-USER-UUID';
