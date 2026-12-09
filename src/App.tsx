import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarDays, CheckCircle2, CircleAlert, Download, LogOut, Plus, RefreshCw, ShieldCheck, Users } from 'lucide-react'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import gtiLogo from './assets/gti-logo.png'

type Role = 'student' | 'monitor' | 'professor'
type Profile = { id: string; role: Role; full_name: string | null }
type Student = { id: string; student_id: string; full_name: string; gender: string }
type Session = { id: string; subject: string; start_time: string; end_time: string; room: string | null; teacher: string | null; is_extra?: boolean }
type Attendance = { id: string; session_id: string; student_id: string; full_name: string; status: 'Present' | 'Late'; checked_in_at: string; check_in_latitude: number | null; check_in_longitude: number | null; check_in_distance_m: number | null }
type MonitorAttendance = { session_id: string; status: 'Present' | 'Late'; checked_in_at: string }

const weekdays: Record<number, string> = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday' }
const TZ = 'Asia/Phnom_Penh'
const today = () => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const value = (type: string) => parts.find(p => p.type === type)?.value ?? ''
  return `${value('year')}-${value('month')}-${value('day')}`
}
const nowMinutes = () => { const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()); const h = Number(parts.find(p => p.type === 'hour')?.value) % 24; const m = Number(parts.find(p => p.type === 'minute')?.value); return h * 60 + m }
const toMin = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5))
const fmtMin = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
const time = (value: string) => value.slice(0, 5)
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.'
const getCurrentLocation = () => new Promise<GeolocationPosition>((resolve, reject) => {
  if (!navigator.geolocation) {
    reject(new Error('Location is not supported by this browser.'))
    return
  }
  navigator.geolocation.getCurrentPosition(resolve, error => {
    const message = error.code === error.PERMISSION_DENIED
      ? 'Allow location access in your browser to check in.'
      : error.code === error.POSITION_UNAVAILABLE
        ? 'Your location is unavailable. Check your device location settings and try again.'
        : 'Could not get your location in time. Please try again.'
    reject(new Error(message))
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
})

export default function App() {
  const [sessionUser, setSessionUser] = useState<{ id: string; email?: string } | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [student, setStudent] = useState<Student | null>(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [view, setView] = useState<'student' | 'dashboard'>('student')
  const [classes, setClasses] = useState<Session[]>([])
  const [records, setRecords] = useState<Attendance[]>([])
  const [monitorRecords, setMonitorRecords] = useState<MonitorAttendance[]>([])
  const [roster, setRoster] = useState<Student[]>([])
  const [studentChecked, setStudentChecked] = useState<string[]>([])
  const [dateFilter, setDateFilter] = useState(today())
  const [nowMin, setNowMin] = useState(nowMinutes())
  const [sessionFilter, setSessionFilter] = useState('')
  const [search, setSearch] = useState('')
  const [extraSubject, setExtraSubject] = useState('')
  const [extraDate, setExtraDate] = useState(today())
  const [extraStart, setExtraStart] = useState('17:30')
  const [extraEnd, setExtraEnd] = useState('18:30')
  const [extraRoom, setExtraRoom] = useState('')
  const [linkEmail, setLinkEmail] = useState('')
  const [linkStudentId, setLinkStudentId] = useState('')
  const [claimStudentId, setClaimStudentId] = useState('')

  const activeDate = view === 'dashboard' ? dateFilter : today()

  const loadProfile = useCallback(async (uid: string) => {
    if (!supabase) return
    const { data: p, error } = await supabase.from('profiles').select('id, role, full_name').eq('id', uid).single()
    if (error) { setMessage(`Your account profile is not ready: ${error.message}`); return }
    setProfile(p as Profile)
    setView(p.role === 'student' ? 'student' : 'dashboard')
    if (p.role === 'student') {
      const { data: s, error: studentError } = await supabase.from('students').select('id, student_id, full_name, gender').eq('auth_user_id', uid).single()
      if (studentError) setMessage('Your student account is not linked yet. Please contact the Monitor.')
      else setStudent(s as Student)
    } else setStudent(null)
  }, [])

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      const user = data.session?.user
      if (user) { setSessionUser({ id: user.id, email: user.email }); void loadProfile(user.id) }
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, authSession) => {
      const user = authSession?.user
      setSessionUser(user ? { id: user.id, email: user.email } : null)
      if (user) { void loadProfile(user.id) } else { setProfile(null); setStudent(null); setRecords([]) }
    })
    return () => listener.subscription.unsubscribe()
  }, [loadProfile])

  const loadClasses = useCallback(async () => {
    if (!supabase) return
    const d = new Date(`${activeDate}T12:00:00`)
    const weekday = d.getDay()
    const [regular, extra] = await Promise.all([
      supabase.from('class_sessions').select('id, subject, start_time, end_time, room, teacher, is_extra').eq('day_of_week', weekday === 0 ? 7 : weekday).is('class_date', null).order('start_time'),
      supabase.from('class_sessions').select('id, subject, start_time, end_time, room, teacher, is_extra').eq('class_date', activeDate).eq('is_extra', true).order('start_time'),
    ])
    if (regular.error) setMessage(regular.error.message)
    else setClasses([...(regular.data ?? []), ...(extra.data ?? [])].sort((a, b) => a.start_time.localeCompare(b.start_time)) as Session[])
  }, [activeDate])

  const loadRecords = useCallback(async () => {
    if (!supabase || !profile || !['monitor', 'professor'].includes(profile.role)) return
    let query = supabase.from('attendance').select('id, session_id, student_id, full_name, status, checked_in_at, check_in_latitude, check_in_longitude, check_in_distance_m').eq('class_date', dateFilter).order('checked_in_at', { ascending: true })
    if (sessionFilter) query = query.eq('session_id', sessionFilter)
    const [attendanceResult, rosterResult] = await Promise.all([query, supabase.from('students').select('id, student_id, full_name, gender')])
    if (attendanceResult.error) setMessage(attendanceResult.error.message)
    else setRecords((attendanceResult.data ?? []) as Attendance[])
    if (rosterResult.error) setMessage(rosterResult.error.message)
    else setRoster((rosterResult.data ?? []) as Student[])
  }, [dateFilter, sessionFilter, profile])

  const loadMonitorRecords = useCallback(async () => {
    if (!supabase || profile?.role !== 'monitor') { setMonitorRecords([]); return }
    const { data, error } = await supabase.from('monitor_attendance')
      .select('session_id, status, checked_in_at')
      .eq('monitor_id', profile.id)
      .eq('class_date', dateFilter)
    if (error) setMessage(error.message)
    else setMonitorRecords((data ?? []) as MonitorAttendance[])
  }, [dateFilter, profile])

  useEffect(() => { const t = setInterval(() => setNowMin(nowMinutes()), 30000); return () => clearInterval(t) }, [])
  useEffect(() => { if (sessionUser) void loadClasses() }, [sessionUser, loadClasses])
  useEffect(() => {
    if (!supabase || !student) { setStudentChecked([]); return }
    supabase.from('attendance').select('session_id').eq('class_date', today()).eq('student_id', student.student_id)
      .then(({ data }) => setStudentChecked((data ?? []).map(row => row.session_id)))
  }, [student])
  useEffect(() => { void loadRecords() }, [loadRecords])
  useEffect(() => { void loadMonitorRecords() }, [loadMonitorRecords])
  useEffect(() => {
    if (!supabase || !sessionUser) return
    const channel = supabase.channel('attendance-live').on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' }, () => { void loadRecords() }).subscribe()
    return () => { void supabase?.removeChannel(channel) }
  }, [sessionUser, loadRecords])

  async function signIn(e: React.FormEvent) {
    e.preventDefault(); if (!supabase) return
    setBusy(true); setMessage('')
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    if (error) setMessage(error.message)
    setBusy(false)
  }
  async function signOut() { await supabase?.auth.signOut(); setView('student'); setPassword(''); setMessage('') }
  async function checkIn(item: Session) {
    if (!supabase || !student) return
    setBusy(true); setMessage('')
    try {
      const location = await getCurrentLocation()
      const { error } = await supabase.rpc('check_in_to_class', {
        p_session_id: item.id,
        p_class_date: today(),
        p_latitude: location.coords.latitude,
        p_longitude: location.coords.longitude
      })
      if (error) setMessage(error.message)
      else { setMessage(`Attendance recorded for ${item.subject}.`); setStudentChecked(ids => [...ids, item.id]) }
      await loadRecords()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  async function monitorCheckIn(item: Session) {
    if (!supabase || profile?.role !== 'monitor') return
    setBusy(true); setMessage('')
    try {
      const { error } = await supabase.rpc('monitor_check_in_to_class', {
        p_session_id: item.id,
        p_class_date: today()
      })
      if (error) setMessage(error.message)
      else {
        setMessage(`Monitor check-in recorded for ${item.subject}. No location was collected.`)
        await loadMonitorRecords()
      }
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  async function addExtra(e: React.FormEvent) {
    e.preventDefault(); if (!supabase) return
    if (!extraSubject.trim() || extraEnd <= extraStart) { setMessage('Enter a subject and a valid time range.'); return }
    setBusy(true)
    const { error } = await supabase.from('class_sessions').insert({ subject: extraSubject.trim(), class_date: extraDate, day_of_week: null, start_time: extraStart, end_time: extraEnd, room: extraRoom.trim() || null, created_by: sessionUser?.id, is_extra: true })
    setMessage(error ? error.message : 'Extra class added successfully.')
    if (!error) { setExtraSubject(''); await loadClasses() }
    setBusy(false)
  }
  async function removeExtra(id: string) {
    if (!supabase || !confirm('Remove this extra class?')) return
    const { error } = await supabase.from('class_sessions').delete().eq('id', id).eq('is_extra', true)
    setMessage(error ? error.message : 'Extra class removed.'); await loadClasses()
  }
  async function setAttendance(studentId: string, status: 'Present' | 'Late' | 'Absent') {
    if (!supabase || !selectedClass) { setMessage('Select a class session before changing attendance.'); return }
    setBusy(true)
    const { error } = await supabase.rpc('set_attendance_status', {
      p_session_id: selectedClass.id,
      p_class_date: dateFilter,
      p_student_id: studentId,
      p_status: status
    })
    setMessage(error ? error.message : `Attendance updated to ${status}.`)
    await loadRecords()
    setBusy(false)
  }
  async function linkStudentAccount(e: React.FormEvent) {
    e.preventDefault()
    if (!supabase) return
    if (!linkEmail.trim() || !linkStudentId.trim()) {
      setMessage('Enter both the student email and student ID.')
      return
    }
    setBusy(true)
    const { error } = await supabase.rpc('link_student_account', {
      p_email: linkEmail.trim().toLowerCase(),
      p_student_id: linkStudentId.trim()
    })
    setMessage(error ? error.message : 'Student account linked successfully.')
    if (!error) {
      setLinkEmail('')
      setLinkStudentId('')
      await loadRecords()
    }
    setBusy(false)
  }
  async function claimStudentAccount(e: React.FormEvent) {
    e.preventDefault()
    if (!supabase) return
    if (!claimStudentId.trim()) {
      setMessage('Enter your student ID.')
      return
    }
    setBusy(true)
    setMessage('')
    const { data, error } = await supabase.rpc('claim_student_account', {
      p_student_id: claimStudentId.trim()
    })
    if (error) {
      setMessage(error.message.includes('claim_student_account') && error.message.toLowerCase().includes('schema cache')
        ? 'Student linking is not enabled in the database yet. Ask the administrator to run supabase/student-account-linking.sql in Supabase SQL Editor, then try again.'
        : error.message)
    } else {
      setStudent(data as Student)
      setClaimStudentId('')
      setMessage('Student account linked successfully.')
      await loadClasses()
    }
    setBusy(false)
  }
  function exportCsv() {
    const rows = [['Student ID', 'Name', 'Subject', 'Status', 'Check-in time', 'Check-in distance (m)'], ...filteredRecords.map(r => [
      r.student_id,
      r.full_name,
      classes.find(item => item.id === r.session_id)?.subject ?? 'Unknown subject',
      r.status,
      new Date(r.checked_in_at).toLocaleTimeString(),
      r.check_in_distance_m ?? ''
    ])]
    const csv = rows.map(row => row.map(v => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = `I3-GTI-attendance-${dateFilter}.csv`; a.click(); URL.revokeObjectURL(url)
  }

  const selectedClass = classes.find(c => c.id === sessionFilter)
  const classRecords = useMemo(() => sessionFilter ? records.filter(r => r.session_id === sessionFilter) : records, [records, sessionFilter])
  const filteredRecords = useMemo(() => classRecords.filter(r => !search || `${r.student_id} ${r.full_name}`.toLowerCase().includes(search.toLowerCase())), [classRecords, search])
  const filteredRoster = useMemo(() => roster.filter(r => !search || `${r.student_id} ${r.full_name}`.toLowerCase().includes(search.toLowerCase())), [roster, search])
  const counts = { present: filteredRecords.filter(r => r.status === 'Present').length, late: filteredRecords.filter(r => r.status === 'Late').length, absent: filteredRoster.filter(st => !filteredRecords.some(r => r.student_id === st.student_id)).length }

  if (!isSupabaseConfigured) return <main className="setup"><div className="setup-card"><div className="brand-icon"><img src={gtiLogo} alt="GTI logo" /></div><h1>I3-GTI Attendance</h1><p className="muted">Your online attendance application is ready for Supabase connection.</p><div className="alert"><CircleAlert size={18} /> Add your Supabase project URL and publishable/anon key in the <code>.env</code> file, then restart the app.</div><p className="small">Follow <b>SETUP.md</b> to create the database, import the student roster, configure accounts, and deploy to Vercel.</p></div></main>

  if (!sessionUser) return <main className="login-page"><div className="login-card"><div className="brand-icon"><img src={gtiLogo} alt="GTI logo" /></div><p className="eyebrow">SEMESTER I · 2026–2027</p><h1>I3-GTI Attendance</h1><p className="muted">Sign in with your school account to continue.</p><form onSubmit={signIn} className="form-stack"><label>Email address<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" /></label><label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="Your password" /></label><button className="btn primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></form>{message && <p className="feedback error">{message}</p>}<p className="small center">Need an account? Contact your Monitor.</p></div></main>

  if (!profile) return <main className="setup"><div className="setup-card"><RefreshCw className="spin" /><h2>Loading your account…</h2><p className="muted">{message || 'Checking your access permissions.'}</p><button className="btn" onClick={() => sessionUser && loadProfile(sessionUser.id)}>Try again</button></div></main>

  return <main className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-icon small-icon"><img src={gtiLogo} alt="GTI logo" /></div><div><h1>I3-GTI Attendance</h1><p>Semester I · 2026–2027 · Group I3-GTI</p></div></div><div className="top-actions"><span className="role-pill">{profile.role}</span><span className="user-name">{profile.full_name || sessionUser.email}</span><button className="icon-btn" title="Sign out" onClick={signOut}><LogOut size={17} /></button></div></header>
    {message && <div className="toast" role="status">{message}<button onClick={() => setMessage('')}>×</button></div>}
    <nav className="tabs">{profile.role === 'student' ? <button className={view === 'student' ? 'active' : ''} onClick={() => setView('student')}><CalendarDays size={16} /> My classes</button> : <button className={view === 'dashboard' ? 'active' : ''} onClick={() => setView('dashboard')}><Users size={16} /> Attendance dashboard</button>}</nav>
    {view === 'student' ? <section className="content-grid"><div className="panel main-panel"><div className="panel-heading"><div><p className="eyebrow">STUDENT PORTAL</p><h2>{student ? `Hello, ${student.full_name}` : 'Today’s classes'}</h2><p className="muted">{student ? `Student ID: ${student.student_id}` : 'View the class schedule and attendance.'}</p></div><span className="date-chip">{new Date().toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' })}</span></div>
      {!student ? <div className="link-student-card"><div className="alert"><ShieldCheck size={18} /> Link this login to your student record before checking attendance.</div><form className="link-student-form" onSubmit={claimStudentAccount}><label>Student ID<input required value={claimStudentId} onChange={e => setClaimStudentId(e.target.value)} placeholder="Enter your student ID" /></label><button className="btn primary" disabled={busy}>{busy ? 'Linking…' : 'Link student account'}</button></form></div> : classes.length === 0 ? <div className="empty"><CalendarDays size={28} /><b>No classes scheduled</b><span>There are no classes today. Classes run Monday to Friday; check back on a class day.</span></div> : <div className="session-list">{classes.map(item => <article className="class-row" key={item.id}><div className="time-block"><b>{time(item.start_time)}</b><span>{time(item.end_time)}</span></div><div className="class-info"><div className="class-title">{item.subject} {item.is_extra && <span className="tag">Extra</span>}</div><p>{item.room || 'Room TBA'}{item.teacher ? ` · ${item.teacher}` : ''}</p></div>{(() => { const done = studentChecked.includes(item.id); const opens = toMin(item.start_time) - 15; const closes = toMin(item.end_time) + 30; const isToday = true; const tooEarly = isToday && nowMin < opens; const tooLate = isToday && nowMin > closes; return <button className={`btn ${done || tooEarly || tooLate ? '' : 'primary'} check-btn`} disabled={busy || done || tooEarly || tooLate} onClick={() => checkIn(item)}><CheckCircle2 size={16} /> {done ? 'Checked in' : tooEarly ? `Opens ${fmtMin(opens)}` : tooLate ? 'Closed' : 'Check in'}</button> })()}</article>)}</div>}
    </div><aside className="side-column"><div className="panel"><h3>How to check in</h3><ol className="steps"><li>Sign in with your school account.</li><li>Check the subject and class time.</li><li>Allow location access when prompted.</li><li>Tap <b>Check in</b> within 800 m of campus.</li><li>Wait for the confirmation message.</li></ol></div><div className="panel info-panel"><ShieldCheck size={20} /><b>Secure attendance</b><p>Each student can check in once per class. Your check-in location and distance are saved and shared with authorized staff.</p></div></aside></section> : <section className="dashboard-content">    <div className="panel filters"><label>Attendance date<input type="date" value={dateFilter} onChange={e => { setDateFilter(e.target.value); setSessionFilter('') }} /></label><label>Class session<select value={sessionFilter} onChange={e => setSessionFilter(e.target.value)}><option value="">All class sessions</option>{classes.map(c => <option key={c.id} value={c.id}>{time(c.start_time)} · {c.subject}</option>)}</select></label><label>Search student<input value={search} onChange={e => setSearch(e.target.value)} placeholder="ID or student name" /></label><button className="btn" onClick={() => { void loadClasses(); void loadRecords() }}><RefreshCw size={16} /> Refresh</button><button className="btn" onClick={exportCsv}><Download size={16} /> Export CSV</button></div>
      {profile.role === 'monitor' && <div className="panel"><div className="panel-heading"><div><h2>My monitor check-in</h2><p className="muted">Check in for a class from anywhere. Your location is not requested or stored.</p></div></div>{classes.length === 0 ? <p className="muted">No classes scheduled for this date.</p> : <div className="session-list">{classes.map(item => { const checkedIn = monitorRecords.find(r => r.session_id === item.id); const canCheckInToday = dateFilter === today(); return <article className="class-row" key={item.id}><div className="time-block"><b>{time(item.start_time)}</b><span>{time(item.end_time)}</span></div><div className="class-info"><div className="class-title">{item.subject} {item.is_extra && <span className="tag">Extra</span>}</div><p>{checkedIn ? `${checkedIn.status} · ${new Date(checkedIn.checked_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : item.room || 'Room TBA'}</p></div><button className={`btn ${checkedIn || !canCheckInToday ? '' : 'primary'} check-btn`} disabled={busy || Boolean(checkedIn) || !canCheckInToday} onClick={() => void monitorCheckIn(item)}><CheckCircle2 size={16} /> {checkedIn ? 'Checked in' : canCheckInToday ? 'Check in' : 'Today only'}</button></article> })}</div>}</div>}
      <div className="stats-grid"><div className="stat-card"><span>Present</span><b>{counts.present}</b></div><div className="stat-card"><span>Late</span><b>{counts.late}</b></div><div className="stat-card"><span>Absent</span><b>{counts.absent}</b></div></div>
      <div className="panel"><div className="panel-heading"><div><h2>Attendance records</h2><p className="muted">{profile.role === 'monitor' ? 'Select a class to mark attendance manually; location is not required.' : `${dateFilter} · ${selectedClass?.subject || 'All class sessions'}`}</p></div><span className="role-pill">{profile.role} view</span></div><div className="table-wrap"><table><thead><tr><th>Student ID</th><th>Student name</th><th>Class</th><th>Status</th><th>Check-in time</th><th>Location</th></tr></thead><tbody>{filteredRoster.length === 0 ? <tr><td colSpan={6} className="empty-cell">No students found.</td></tr> : filteredRoster.map(st => { const r = filteredRecords.find(x => x.student_id === st.student_id); return <tr key={st.student_id}><td className="mono">{st.student_id}</td><td>{st.full_name}</td><td>{selectedClass?.subject || '—'}</td><td>{profile.role === 'monitor' && selectedClass ? <select className="status-select" value={r?.status || 'Absent'} disabled={busy} onChange={e => void setAttendance(st.student_id, e.target.value as 'Present' | 'Late' | 'Absent')}><option value="Present">Present</option><option value="Late">Late</option><option value="Absent">Absent</option></select> : <span className={`status ${r ? r.status.toLowerCase() : 'absent'}`}>{r?.status || 'Absent'}</span>}</td><td>{r ? new Date(r.checked_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</td><td>{r?.check_in_distance_m != null && r.check_in_latitude != null && r.check_in_longitude != null ? <a href={`https://www.google.com/maps?q=${r.check_in_latitude},${r.check_in_longitude}`} target="_blank" rel="noreferrer">{r.check_in_distance_m} m · Map</a> : r ? 'Manual' : '—'}</td></tr> })}</tbody></table></div></div>
      {profile.role === 'monitor' && <div className="panel"><div className="panel-heading"><div><h2>Link student account</h2><p className="muted">Connect an existing login to a roster record.</p></div><Users size={20} /></div><form className="extra-form" onSubmit={linkStudentAccount}><label>Student login email<input required type="email" value={linkEmail} onChange={e => setLinkEmail(e.target.value)} placeholder="student@example.com" /></label><label>Student ID<input required value={linkStudentId} onChange={e => setLinkStudentId(e.target.value)} placeholder="e20240704" /></label><button className="btn primary" disabled={busy}>Link account</button></form></div>}
      {profile.role === 'monitor' && <div className="panel"><div className="panel-heading"><div><h2>Manage extra class</h2><p className="muted">Add a one-time class to the shared schedule.</p></div><Plus size={20} /></div><form className="extra-form" onSubmit={addExtra}><label>Subject<input required value={extraSubject} onChange={e => setExtraSubject(e.target.value)} placeholder="Subject name" /></label><label>Date<input required type="date" value={extraDate} onChange={e => setExtraDate(e.target.value)} /></label><label>Start<input required type="time" value={extraStart} onChange={e => setExtraStart(e.target.value)} /></label><label>End<input required type="time" value={extraEnd} onChange={e => setExtraEnd(e.target.value)} /></label><label>Room<input value={extraRoom} onChange={e => setExtraRoom(e.target.value)} placeholder="Room" /></label><button className="btn primary" disabled={busy}>Add class</button></form><div className="extra-list">{classes.filter(c => c.is_extra).map(c => <div className="extra-item" key={c.id}><span><b>{c.subject}</b><small>{c.start_time.slice(0, 5)}–{c.end_time.slice(0, 5)} · {c.room || 'Room TBA'}</small></span><button className="text-danger" onClick={() => removeExtra(c.id)}>Remove</button></div>)}</div></div>}
    </section>}
    <footer className="footer">I3-GTI Attendance · Online shared system</footer>
  </main>
}