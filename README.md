# TheGamingCaravan
Public-facing website and private employee portal for The Gaming Caravan LLC.

## Local setup

1. Install the supported Node.js runtime and dependencies with `npm install`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` to a MySQL database URL.
3. Generate a unique session secret (for example, `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`) and set `SESSION_SECRET` in `.env`.
4. Run `npm start`. The HTTP listener starts immediately for hosting-platform health checks; application routes return `503` until the employee, board-game, scheduled-event, booking, availability, and session tables are initialized. Check the server logs if initialization does not complete. Missing board-game detail columns are added to an existing catalogue.
5. In another terminal, create the first employee account with `npm run create-employee -- employee@example.com`. The password is entered twice without being echoed.
6. Sign in at `/employee/login`. There is no public employee registration.

The employee portal requires HTTPS in production so its session cookie can be marked `Secure`. Keep `.env` and database credentials out of source control. Employee accounts can be added with the same command; duplicate email addresses are rejected by the database.

Employees can add and edit game name, player range and recommendation, play-time range, weight/complexity, genres, description, featured status, and image in the portal. Game images must be JPEG, PNG, or WebP files up to 5 MB and are stored in `public/uploads/games/`; this directory is ignored by Git. Ensure the deployment keeps that directory on persistent storage.

Anyone can submit a booking request at `/book`. Requests are not confirmed until an employee follows up. The calendar uses Pacific Time, accepts bookings starting the next calendar day, and offers Monday-Saturday start times from 10 AM through midnight (events must end by midnight). Events booked within 14 days have a 1.5x surcharge on the total estimate, including food; those available dates are highlighted orange. Pending and approved requests reserve their requested time; employees can review requests and manage blackout dates from the employee portal. The form displays a rough estimate using a $500 three-hour package for up to 20 guests, the confirmed per-guest pricing for larger groups and extra hours, and an optional $15-$30 per-guest food estimate. Estimates are not final quotes.

Employees can publish capacity-limited public events from **Employee portal → Scheduled events → Community events**. Public event times are reserved on the same booking calendar. Visitors can sign up at `/community-events`; once capacity is reached, new sign-ups are placed on the waitlist. Each email address can sign up once per event.

Community event confirmation and waitlist emails use SMTP. Configure `SMTP_HOST`, `SMTP_FROM`, and optionally `SMTP_PORT` (defaults to `587`), `SMTP_USER`, and `SMTP_PASSWORD` in the deployment environment. Use port `465` for implicit TLS. If email delivery is unavailable, the sign-up remains recorded and the page clearly asks the visitor to contact the business.
