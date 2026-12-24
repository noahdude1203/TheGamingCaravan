# TheGamingCaravan
Public-facing website and private employee portal for The Gaming Caravan LLC.

## Local setup

1. Install the supported Node.js runtime and dependencies with `npm install`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` to a MySQL database URL.
3. Generate a unique session secret (for example, `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`) and set `SESSION_SECRET` in `.env`.
4. Run `npm start`. The application creates its employee, board-game, scheduled-event, and session tables if they do not exist, and adds any missing board-game detail columns to an existing catalogue.
5. In another terminal, create the first employee account with `npm run create-employee -- employee@example.com`. The password is entered twice without being echoed.
6. Sign in at `/employee/login`. There is no public employee registration.

The employee portal requires HTTPS in production so its session cookie can be marked `Secure`. Keep `.env` and database credentials out of source control. Employee accounts can be added with the same command; duplicate email addresses are rejected by the database.

Employees can add and edit game name, player range and recommendation, play-time range, weight/complexity, genres, description, featured status, and image in the portal. Game images must be JPEG, PNG, or WebP files up to 5 MB and are stored in `public/uploads/games/`; this directory is ignored by Git. Ensure the deployment keeps that directory on persistent storage.
