# I3-GTI Attendance (Online)

A React + TypeScript + Vite attendance app for the I3-GTI class. Supabase provides authentication, PostgreSQL storage, row-level security and live attendance updates. Vercel can host the frontend.

## Included

- Student sign-in and linked student account
- Today's weekly timetable and one-time extra classes
- Secure check-in RPC with duplicate prevention and Present/Late status
- Location-verified check-in within 800 m of campus, with saved coordinates and distance
- Monitor and Professor roles with attendance dashboard
- Live refresh when attendance is recorded
- CSV export
- Supabase Row Level Security policies

## Stack

- React 18, TypeScript, Vite
- Supabase Auth + PostgreSQL + Realtime
- Vercel deployment

See [SETUP.md](./SETUP.md) for the complete beginner-friendly deployment instructions. The student roster import is supplied separately as a private file and must not be committed to a public repository.

## Local development

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and add the Supabase project URL and publishable/anon key.
3. Run `npm install`.
4. Run `npm run dev`.
5. Run `npm run build` before deployment.

Never add a Supabase `service_role` key to `.env` or frontend code. The frontend uses only the publishable/anon key; database access is protected by RLS.
