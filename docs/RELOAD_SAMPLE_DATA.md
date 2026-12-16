# Reload sample data (keeps every user, sends no email)

`node scripts/reload-sample-data.js` clears all working data and loads a fresh sample set that covers every area. It never changes a user.

Run it from the backend folder with `DATABASE_URL` pointing at the database (for Neon, the connection string from the Neon dashboard).
It needs `JWT_SECRET` too (already in your `.env`). It asks you to type the database name; `--force` skips the question.

- Kept: all users and profiles, set-up tables (courses, campuses, settings, templates, document types, induction modules, holidays, forms).
- Deleted: agents and everything about them, agreements, tasks, applications, letters, commission, communications, marketing, inductions, invitations, notifications, audit log.
- Loaded: agents at every stage, checks, agreements, tasks, inductions, materials, communications, leads, monitoring, broadcasts, student applications in every state, dated commission rates, invoices (new, approved, paid, rejected), a clawback, portfolio students and notifications.
- Email: the script sets `EMAIL_MODE=off`, so nothing is sent or printed. (`EMAIL_MODE=off` also works for any other run.)
- Do NOT run `DROP SCHEMA public CASCADE`: it deletes the users and the tables.
