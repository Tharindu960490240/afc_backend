# Phase 6: reports, security and migration

## Deploy
1. Copy the files over, then `npm run migrate` (adds migration 032). No new packages; do not change package.json.
2. Add the new variables from `.env.example` (all optional).
3. If you keep your own `vercel.json`, add the cron `{"path":"/api/jobs/weekly","schedule":"0 20 * * 0"}` (Sunday 20:00 UTC = Monday morning in Melbourne). `CRON_SECRET` must be set. Vercel Hobby limits how many crons run per day.

## Reports (admin only)
Admin > Reports: Compliance (14 checks), Agent pipeline, Renewals (each with CSV) and the Weekly email (preview, on/off, send now). The email goes to all active administrators every Monday 07:00 Melbourne.

## Upload scanning
Every upload passes `fileStorage.save`. Built-in checks always run (executables, Office macros, risky PDF scripts, embedded files, zip bombs, EICAR). For a real antivirus run ClamAV and set CLAMAV_HOST:
`docker run -d --name clamav -p 3310:3310 clamav/clamav:stable`
If ClamAV is configured but down, uploads are refused (503) unless VIRUS_SCAN_FAIL_OPEN=true. ClamAV needs a host that can run a container; it will not run on Vercel itself.

## Two-step sign-in (TOTP)
Anyone can turn it on in My profile (authenticator app, setup key, 8 one-time recovery codes). Admin > Security can require it for all staff (the admin must have it on first). Admin > Users > "Reset two-step" clears it for someone who lost their phone. No QR code is shown: staff type the key or open the link on their phone.

## Sign in with Microsoft (off until AFC consents)
The Security page lists the steps for AFC's Microsoft 365 administrator. Then set MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET on the server and switch it on in Security. Only existing active staff can use it; it never creates accounts.

## Migration
No import tool: agents and students sign up themselves from invitations.
