# Deployment guide — I3-GTI Attendance

This project is the online conversion of the supplied standalone attendance page. The roster and timetable are imported from that file. To make it a real shared system, you must connect a Supabase project and deploy the frontend.

## 1. Create the Supabase database

1. Open [Supabase](https://supabase.com/) and create a new project.
2. Choose a strong database password and save it somewhere private.
3. Wait until the project has finished provisioning.
4. Open **SQL Editor → New query**.
5. Open `supabase/schema.sql` from this project, copy all its contents, paste them into the SQL Editor, and click **Run**. This sets up the 800 m location-verified student check-in and location-free monitor check-in.
6. The script creates the database tables, access rules, check-in function, and the weekly timetable. Then run the separate `I3-GTI-Private-Student-Roster.sql` file in the Supabase SQL Editor to import the student list. Keep that private file outside your public GitHub repository.

If you already set up this project using an earlier schema, run the full `supabase/attendance-location-check-in.sql` file in the Supabase SQL Editor. This installs or replaces the check-in RPC and refreshes the API schema cache. In particular, if student check-in reports that `check_in_to_class(...)` could not be found in the schema cache, this database update must be run against the same Supabase project configured in the app; deploying the frontend alone does not install database functions. Existing attendance records will have no location data; new student check-ins require device location permission and are accepted only within 800 m of the [campus location](https://maps.app.goo.gl/8knusuyT44JdixT68). The browser asks for location only when a student taps **Check in**. Students need to use the app over HTTPS (or localhost) for browser location access.

For an existing database, also run `supabase/monitor-attendance.sql` to add personal monitor check-in. Monitor check-ins are stored separately and do not request or save location; the class-time window still applies.

The student names and student IDs are personal class information. Keep the Supabase project private and do not publish a CSV of the roster.

## 2. Configure authentication

1. In Supabase, open **Authentication → Providers → Email** and make sure Email is enabled.
2. For a controlled class rollout, turn off public sign-ups in **Authentication → Settings** (the exact menu label may vary). Staff should create accounts from the Supabase dashboard.
3. Open **Authentication → Users → Add user**. Create a login for each student using an email address they can access and a temporary password. Create separate Monitor and Professor accounts too.
4. Copy each new user's UUID from the Users page.
5. Open **SQL Editor** and run the relevant linking statements, replacing the example UUIDs:

```sql
-- Link a student's Auth account to their roster record:
update public.students
set auth_user_id = 'PASTE-STUDENT-AUTH-UUID-HERE'
where student_id = 'e20240704';

-- Promote a staff account to Monitor:
update public.profiles
set role = 'monitor', full_name = 'Monitor'
where id = 'PASTE-MONITOR-AUTH-UUID-HERE';

-- Promote a staff account to Professor:
update public.profiles
set role = 'professor', full_name = 'Professor Name'
where id = 'PASTE-PROFESSOR-AUTH-UUID-HERE';
```

Repeat the student-link statement for every student and use the correct student ID. The roster import file is private class data: never commit it to the public GitHub repository. Do not share one login among students. Ask users to change temporary passwords after their first login. If a student account is not linked, that student will not be able to check in.

For accounts that already exist but were missed during manual linking, run `supabase/student-account-linking.sql` once in the Supabase SQL Editor. This creates the linking functions and refreshes the API schema cache. If the student page reports that `claim_student_account` is missing from the schema cache, this SQL has not been applied to the connected Supabase project yet. After it runs, have the student retry the link. A Monitor can also open **Attendance dashboard**, enter the student's login email and roster student ID in **Link student account**, and connect the login.

## 3. Copy the Supabase frontend keys

1. In Supabase, open **Project Settings → API** (or **Connect**, depending on the dashboard version).
2. Copy the **Project URL**.
3. Copy the **publishable key** (or the legacy `anon` public key).
4. Do **not** copy the `service_role` key.

Create a file named `.env` in the project root (same folder as `package.json`):

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY
```

## 4. Test locally on your Windows computer

Open PowerShell in the project folder:

```powershell
npm install
npm run dev
```

Open the local URL Vite prints (normally `http://localhost:5173`). Test with one student account and one staff account. Also test that the same student cannot check in twice and that the Monitor/Professor dashboard can see the check-in.

Before deployment, run:

```powershell
npm run build
```

## 5. Deploy to GitHub and Vercel

1. Push this project to your GitHub repository `LeangJingheng/I3-GTI-Attendance`.
2. Open [Vercel](https://vercel.com/) and sign in with GitHub.
3. Click **Add New → Project**, then import `I3-GTI-Attendance`.
4. Vercel should detect Vite. Use build command `npm run build` and output directory `dist`.
5. In **Environment Variables**, add:
   - `VITE_SUPABASE_URL` = your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase publishable/anon key
6. Click Deploy. After deployment, copy the Vercel URL and open it on a phone and a computer.
7. In Supabase **Authentication → URL Configuration**, set the Site URL to your Vercel URL and add the Vercel URL to the allowed redirect URLs if needed.

Whenever you push code changes to the connected GitHub branch, Vercel will build and deploy again.

## 6. Roles and permissions

- **Student:** Can read their own student record and attendance; can check in only through the validated database function.
- **Monitor:** Can view attendance for the class, add/remove extra sessions, and export CSV.
- **Professor:** Can view attendance reports. The Professor role cannot manage extra classes.

The SQL policies protect database records. The public frontend key is expected to be visible in the browser; it is safe only because Row Level Security is enabled. Never expose the database password or `service_role` key.

## Important notes before real class use

- Confirm the timetable, room names, teacher names, and roster with the class before relying on it. They were copied from the provided standalone HTML and may need corrections.
- This first version uses email/password accounts. It does not yet include QR scanning, password reset UI, bulk account creation, or an audit log.
- Check-in is available from 15 minutes before a class starts until 30 minutes after it ends. A check-in more than 30 minutes after the start is marked Late. Times are evaluated in `Asia/Phnom_Penh`.
- Supabase free-tier limits and availability are controlled by Supabase. Back up the database regularly once real attendance is stored.
