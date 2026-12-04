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
    where class_date = p_class_date
      and session_id = p_session_id
      and student_id = p_student_id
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

  if exists (
    select 1 from public.students s
    where s.auth_user_id = v_user and s.student_id <> p_student_id
  ) then
    raise exception 'This login is already linked to a different student.';
  end if;

  if exists (
    select 1 from public.students s
    where s.student_id = p_student_id
      and s.auth_user_id is not null
      and s.auth_user_id <> v_user
  ) then
    raise exception 'This student ID is already linked to another login.';
  end if;

  update public.students
  set auth_user_id = v_user
  where student_id = p_student_id
  returning * into v_student;

  return v_student;
end;
$$;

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

  select * into v_student
  from public.students
  where student_id = p_student_id;

  if not found then raise exception 'Student ID not found in the roster.'; end if;

  if v_student.auth_user_id is not null and v_student.auth_user_id <> auth.uid() then
    raise exception 'This student ID is already linked to another login.';
  end if;

  if exists (
    select 1 from public.students
    where auth_user_id = auth.uid() and student_id <> p_student_id
  ) then
    raise exception 'This login is already linked to a different student.';
  end if;

  update public.students
  set auth_user_id = auth.uid()
  where id = v_student.id
  returning * into v_student;

  return v_student;
end;
$$;

revoke all on function public.claim_student_account(text) from public;
grant execute on function public.claim_student_account(text) to authenticated;

notify pgrst, 'reload schema';
