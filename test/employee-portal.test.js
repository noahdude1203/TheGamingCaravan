process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://test:test@127.0.0.1:3306/test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-at-least-32-bytes-long';
process.env.ACCOUNT_ENCRYPTION_KEY = process.env.ACCOUNT_ENCRYPTION_KEY || 'ab'.repeat(32);
process.env.SMTP_HOST = process.env.SMTP_HOST || 'smtp.test.invalid';
process.env.SMTP_FROM = process.env.SMTP_FROM || 'events@thegamingcaravan.com';
process.env.SMTP_PORT = '587';
process.env.ACCOUNT_EMAIL_FROM = '';

const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const nodemailer = require('nodemailer');
const originalCreateTransport = nodemailer.createTransport;
const database = require('../db');
const { initializeDatabase } = database;
const gameImageDirectory = path.join(os.tmpdir(), `tgc-employee-upload-test-${crypto.randomUUID()}`);
const legacyImageFile = path.join(
    __dirname,
    '..',
    'public',
    'uploads',
    'games',
    `legacy-${crypto.randomUUID()}.png`
);
process.env.GAME_IMAGE_DIRECTORY = gameImageDirectory;
const { app, migrateLegacyGameImages } = require('../server');
const verificationEmails = [];
const mailTransportConfigurations = [];
nodemailer.createTransport = (configuration) => {
    mailTransportConfigurations.push(configuration);
    return {
        async sendMail(message) {
            verificationEmails.push(message);
            return { messageId: 'test-message' };
        }
    };
};

test('employee sign-in protects private pages and allows catalogue updates', async (t) => {
    const sessions = new Map();
    const email = 'employee@example.com';
    const password = 'test-password-long-enough';
    const passwordHash = await bcrypt.hash(password, 4);
    let insertedGames = 0;
    let insertedGameValues;
    let insertedImagePath;
    let uploadedImageFile;
    let existingImagePath = '/uploads/games/test.jpg';
    let updatedImagePath;
    let gameIsActive = true;
    let eventAllowsThreads = true;
    let nextDiscussionPostId = 40;
    const discussionPosts = [];
    const communityAccounts = new Map();
    let nextCommunityAccountId = 1;
    const schemaStatements = [];

    database.pool.query = async (sql) => {
        schemaStatements.push(sql);
        if (sql.includes('SHOW COLUMNS FROM board_games')) {
            return [[
                { Field: 'id' },
                { Field: 'title' },
                { Field: 'description' },
                { Field: 'is_featured' },
                { Field: 'created_at' },
                { Field: 'updated_at' }
            ], []];
        }
        return [[], []];
    };
    database.pool.execute = async () => [{ affectedRows: 0 }, []];
    await initializeDatabase();
    assert.equal(schemaStatements.filter((sql) => sql.startsWith('ALTER TABLE board_games ADD COLUMN')).length, 9);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS board_games')), /recommended_players/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS board_games')), /is_active BOOLEAN NOT NULL DEFAULT TRUE/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_events')), /price_per_person/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_events')), /allow_threads BOOLEAN NOT NULL DEFAULT FALSE/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_event_signups')), /age_ranges_json/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_event_signups')), /attendees_json/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_event_discussion_posts')), /ON DELETE CASCADE/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_accounts')), /encrypted_email TEXT NOT NULL/);
    assert.match(schemaStatements.find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS community_accounts')), /email_lookup_hash CHAR\(64\) NOT NULL UNIQUE/);
    assert.ok(schemaStatements.includes('ALTER TABLE community_event_signups ADD COLUMN attendees_json TEXT NULL'));
    assert.ok(schemaStatements.includes('ALTER TABLE community_event_signups ADD COLUMN contact_phone VARCHAR(32) NULL'));

    database.pool.execute = async (sql, values) => {
        if (sql.includes('SELECT session_data')) {
            const row = sessions.get(values[0]);
            return [row && row.expiresAt > Date.now() ? [{ session_data: row.data }] : [], []];
        }
        if (sql.includes('INSERT INTO employee_sessions')) {
            sessions.set(values[0], { expiresAt: Number(values[1]), data: values[2] });
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('UPDATE employee_sessions')) {
            const row = sessions.get(values[1]);
            if (row) row.expiresAt = Number(values[0]);
            return [{ affectedRows: row ? 1 : 0 }, []];
        }
        if (sql.includes('DELETE FROM employee_sessions')) {
            sessions.delete(values[0]);
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('INSERT INTO community_accounts')) {
            if ([...communityAccounts.values()].some((account) => account.email_lookup_hash === values[1])) {
                const duplicate = new Error('Duplicate account email.');
                duplicate.code = 'ER_DUP_ENTRY';
                throw duplicate;
            }
            const account = {
                id: nextCommunityAccountId++,
                encrypted_email: values[0],
                email_lookup_hash: values[1],
                password_hash: values[2],
                display_name: values[3],
                age_verified_at: '2027-01-01 00:00:00',
                email_verified_at: null,
                email_verification_token_hash: values[4],
                email_verification_expires_at: '2999-01-01 00:00:00',
                is_active: true
            };
            communityAccounts.set(account.id, account);
            return [{ affectedRows: 1, insertId: account.id }, []];
        }
        if (sql.includes('UPDATE community_accounts') && sql.includes('SET email_verified_at')) {
            const account = [...communityAccounts.values()].find((entry) =>
                entry.email_verification_token_hash === values[0] && !entry.email_verified_at
            );
            if (account) {
                account.email_verified_at = '2027-01-01 00:00:00';
                account.email_verification_token_hash = null;
                account.email_verification_expires_at = null;
            }
            return [{ affectedRows: account ? 1 : 0 }, []];
        }
        if (sql.includes('SELECT id, display_name FROM community_accounts') &&
            sql.includes('email_lookup_hash = ?')) {
            const account = [...communityAccounts.values()].find((entry) =>
                entry.email_lookup_hash === values[0] && !entry.email_verified_at && entry.is_active
            );
            return [account ? [{ id: account.id, display_name: account.display_name }] : [], []];
        }
        if (sql.includes('UPDATE community_accounts') && sql.includes('SET email_verification_token_hash')) {
            const account = communityAccounts.get(Number(values[1]));
            if (account && !account.email_verified_at) {
                account.email_verification_token_hash = values[0];
                account.email_verification_expires_at = '2999-01-01 00:00:00';
            }
            return [{ affectedRows: account && !account.email_verified_at ? 1 : 0 }, []];
        }
        if (sql.includes('SELECT id, password_hash, display_name, age_verified_at, email_verified_at')) {
            const account = [...communityAccounts.values()].find((entry) =>
                entry.email_lookup_hash === values[0] && entry.is_active
            );
            return [account ? [{ ...account }] : [], []];
        }
        if (sql.includes('SELECT encrypted_email, display_name, email_verified_at, age_verified_at')) {
            const account = communityAccounts.get(Number(values[0]));
            return [account && account.is_active ? [{
                encrypted_email: account.encrypted_email,
                display_name: account.display_name,
                email_verified_at: account.email_verified_at,
                age_verified_at: account.age_verified_at
            }] : [], []];
        }
        if (sql.includes('SELECT id FROM community_accounts')) {
            const account = communityAccounts.get(Number(values[0]));
            return [account && account.is_active && account.email_verified_at && account.age_verified_at
                ? [{ id: account.id }]
                : [], []];
        }
        if (sql.includes('UPDATE community_accounts SET display_name')) {
            const account = communityAccounts.get(Number(values[1]));
            if (account) account.display_name = values[0];
            return [{ affectedRows: account ? 1 : 0 }, []];
        }
        if (sql.includes('SELECT id, display_name') && sql.includes('FROM community_accounts')) {
            const account = communityAccounts.get(Number(values[0]));
            return [account && account.is_active && account.email_verified_at && account.age_verified_at
                ? [{ id: account.id, display_name: account.display_name }]
                : [], []];
        }
        if (sql.includes('FROM booking_blackouts') ||
            sql.includes('FROM booking_requests') ||
            sql.includes('FROM scheduled_events')) {
            return [[], []];
        }
        if (sql.includes('SELECT id, email, password_hash, role FROM employees')) {
            return [values[0] === email
                ? [{ id: 1, email, password_hash: passwordHash, role: 'admin' }]
                : [], []];
        }
        if (sql.includes('SELECT id, image_path FROM board_games')) {
            return [gameIsActive ? [{ id: 1, image_path: existingImagePath }] : [], []];
        }
        if (sql.includes('UPDATE board_games')) {
            if (sql.includes('SET is_active = FALSE')) {
                const wasActive = gameIsActive;
                gameIsActive = false;
                existingImagePath = null;
                return [{ affectedRows: wasActive ? 1 : 0 }, []];
            }
            updatedImagePath = values[9];
            existingImagePath = updatedImagePath;
            return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('INSERT INTO board_games')) {
            insertedGames += 1;
            insertedGameValues = values;
            insertedImagePath = values[9];
            existingImagePath = insertedImagePath;
            uploadedImageFile = path.join(gameImageDirectory, path.basename(insertedImagePath));
            return [{ affectedRows: 1, insertId: 2 }, []];
        }
        return [{ affectedRows: 1 }, []];
    };

    database.pool.query = async (sql) => {
        if (sql.includes('COUNT(*)')) return [[{ count: 1 }], []];
        if (sql.includes('FROM community_event_signups')) {
            return [[{
                id: 15,
                community_event_id: 3,
                contact_name: 'Community Player',
                contact_email: 'player@example.com',
                contact_phone: '+1 (206) 555-0100',
                attendee_count: 1,
                age_ranges_json: '{"under_13":0,"13_to_17":0,"18_plus":1}',
                attendees_json: '[{"name":"Community Player","ageRange":"18_plus"}]',
                status: 'confirmed',
                signed_up_display: 'Feb 1, 2027 at 3:00 PM'
            }], []];
        }
        if (sql.includes('FROM community_events')) {
            return [[{
                id: 3,
                title: 'Open game night',
                description: 'A public event description.',
                location: 'Community hall',
                capacity: 1,
                price_per_person: '15.50',
                allow_threads: eventAllowsThreads ? 1 : 0,
                schedule_status: 'confirmed',
                starts_at_input: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
                ends_at_input: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000 + 2 * 60 * 60 * 1000).toISOString().slice(0, 16),
                starts_at: '2027-02-15 18:00',
                ends_at: '2027-02-15 20:00',
                date_display: 'Mon, Feb 15, 2027',
                start_time_display: '6:00 PM',
                end_time_display: '8:00 PM',
                starts_at_display: 'Mon, Feb 15, 2027 at 6:00 PM',
                ends_at_display: 'Mon, Feb 15, 2027 at 8:00 PM',
                confirmed_count: 1,
                waitlist_count: 1
            }], []];
        }
        if (sql.includes('FROM community_event_discussion_posts')) {
            return [[...discussionPosts].sort((first, second) => Number(second.id) - Number(first.id)), []];
        }
        if (sql.includes('FROM board_games')) {
            return [gameIsActive ? [{
                id: 1,
                title: 'Test Game',
                description: 'A public game description',
                min_players: 2,
                max_players: 6,
                recommended_players: 4,
                min_play_minutes: 30,
                max_play_minutes: 45,
                complexity_weight: 3.5,
                genres_json: JSON.stringify(['Strategy', 'Family']),
                image_path: '/uploads/games/test.jpg',
                is_featured: 1
            }] : [], []];
        }
        return [[], []];
    };
    database.pool.getConnection = async () => ({
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, values) {
            if (sql.includes('FROM community_events')) {
                return [[{ id: 3, allow_threads: eventAllowsThreads ? 1 : 0 }], []];
            }
            if (sql.includes('FROM community_event_discussion_posts')) {
                const post = discussionPosts.find((entry) =>
                    Number(entry.id) === Number(values[0]) &&
                    Number(entry.community_event_id) === Number(values[1])
                );
                return [post ? [{ id: post.id, post_type: post.post_type }] : [], []];
            }
            if (sql.includes('FROM board_games')) return [[{ id: values[0] }], []];
            if (sql.includes('INSERT INTO community_event_discussion_posts')) {
                const post = {
                    id: ++nextDiscussionPostId,
                    community_event_id: values[0],
                    parent_post_id: values[1],
                    post_type: values[2],
                    display_name: values[3],
                    body: values[4],
                    game_id: values[5],
                    genre: values[6],
                    game_title: values[5] ? 'Test Game' : null,
                    created_at_display: 'Jan 1, 2027 at 6:00 PM'
                };
                discussionPosts.push(post);
                return [{ insertId: post.id }, []];
            }
            throw new Error(`Unexpected discussion query: ${sql}`);
        }
    });

    const server = app.listen(0, '127.0.0.1');
    t.after(async () => {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        if (uploadedImageFile) {
            try {
                await fs.unlink(uploadedImageFile);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
        }
        try {
            await fs.unlink(legacyImageFile);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        await fs.rm(gameImageDirectory, { recursive: true, force: true });
        await database.pool.end();
        nodemailer.createTransport = originalCreateTransport;
    });
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const privatePage = await fetch(`${origin}/employee/events`, { redirect: 'manual' });
    assert.equal(privatePage.status, 302);
    assert.equal(privatePage.headers.get('location'), '/employee/login');
    const privateBookings = await fetch(`${origin}/employee/bookings`, { redirect: 'manual' });
    assert.equal(privateBookings.status, 302);
    assert.equal(privateBookings.headers.get('location'), '/employee/login');
    const privateBlackouts = await fetch(`${origin}/employee/blackouts`, { redirect: 'manual' });
    assert.equal(privateBlackouts.status, 302);
    assert.equal(privateBlackouts.headers.get('location'), '/employee/login');

    const publicBookingPage = await fetch(`${origin}/book`);
    assert.equal(publicBookingPage.status, 200);
    const publicBookingHtml = await publicBookingPage.text();
    assert.match(publicBookingHtml, /data-booking-form/);
    assert.match(publicBookingHtml, /Events booked within 14 days are priced at 1\.5× the total estimate, including food/);
    assert.match(publicBookingHtml, /Orange available dates indicate the short-notice rate/);
    assert.match(publicBookingHtml, /Test Game/);
    assert.match(publicBookingHtml, /Genres <span>optional<\/span>/);
    const communityEventsPage = await fetch(`${origin}/community-events`);
    assert.equal(communityEventsPage.status, 200);
    const communityEventsHtml = await communityEventsPage.text();
    assert.match(communityEventsHtml, /Community<br><span>events\./);
    assert.match(communityEventsHtml, /Open game night/);
    assert.match(communityEventsHtml, /Waitlist open/);
    assert.match(communityEventsHtml, /\$15\.50 per person/);
    assert.match(communityEventsHtml, /href="\/community-events\/3"/);
    assert.doesNotMatch(communityEventsHtml, /name="contact_email"/);
    const communityCookie = communityEventsPage.headers.get('set-cookie').split(';')[0];
    const eventDetailPage = await fetch(`${origin}/community-events/3`, {
        headers: { cookie: communityCookie }
    });
    assert.equal(eventDetailPage.status, 200);
    const eventDetailHtml = await eventDetailPage.text();
    assert.match(eventDetailHtml, /EVENT DETAILS/);
    assert.match(eventDetailHtml, /name="contact_email"/);
    assert.match(eventDetailHtml, /Phone number <span>\(optional\)<\/span>/);
    assert.match(eventDetailHtml, /name="attendee_name"/);
    assert.match(eventDetailHtml, /name="attendee_age_range"/);
    assert.match(eventDetailHtml, /Add person/);
    assert.match(eventDetailHtml, /Remove person/);
    assert.match(eventDetailHtml, /Event chat/);
    assert.match(eventDetailHtml, /class="community-chat-box"/);
    assert.match(eventDetailHtml, /role="tablist" aria-orientation="vertical" aria-label="Event conversations"/);
    assert.match(eventDetailHtml, /id="community-chat-tab-main" type="button" role="tab"\s+aria-selected="true"/);
    assert.match(eventDetailHtml, /Start a player-finder thread/);
    assert.match(eventDetailHtml, /Sign in with a verified 18\+ account/);
    const communityEventsScript = await fetch(`${origin}/community-events.js`);
    assert.equal(communityEventsScript.status, 200);
    assert.match(await communityEventsScript.text(), /ArrowRight/);
    const communityCsrfToken = eventDetailHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const rejectedPublicPost = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: communityCookie
        },
        body: new URLSearchParams({
            _csrf: 'invalid',
            post_type: 'message',
            display_name: 'Casey',
            message: 'This should be rejected.'
        })
    });
    assert.equal(rejectedPublicPost.status, 403);
    const incompleteCommunitySignup = await fetch(`${origin}/community-events/3/signup`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: communityCookie
        },
        body: new URLSearchParams([
            ['_csrf', communityCsrfToken],
            ['contact_email', 'player@example.com'],
            ['attendee_name', 'First Player'],
            ['attendee_name', 'Second Player'],
            ['attendee_age_range', '18_plus']
        ])
    });
    assert.equal(incompleteCommunitySignup.status, 400);
    assert.match(await incompleteCommunitySignup.text(), /provide a name and age range for each person/);

    const anonymousMessage = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: communityCookie
        },
        body: new URLSearchParams({
            _csrf: communityCsrfToken,
            post_type: 'message',
            display_name: 'Unverified visitor',
            message: 'This must not be published.'
        })
    });
    assert.equal(anonymousMessage.status, 303);
    assert.equal(anonymousMessage.headers.get('location'), '/account/login');
    assert.equal(discussionPosts.length, 0);

    const registrationPage = await fetch(`${origin}/account/register`);
    const registrationCookie = registrationPage.headers.get('set-cookie').split(';')[0];
    const registrationHtml = await registrationPage.text();
    assert.match(registrationHtml, /name="date_of_birth"/);
    assert.match(registrationHtml, /exact date is not stored/);
    const registrationCsrf = registrationHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const accountEmail = 'community@example.com';
    const accountPassword = 'a private long passphrase';
    const rejectedUnderageRegistration = await fetch(`${origin}/account/register`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({
            _csrf: registrationCsrf,
            display_name: 'Young Player',
            email: 'underage@example.com',
            date_of_birth: '2012-06-01',
            age_attestation: 'yes',
            password: accountPassword
        })
    });
    assert.equal(rejectedUnderageRegistration.status, 400);
    assert.match(await rejectedUnderageRegistration.text(), /at least 18 years old/);
    assert.equal(communityAccounts.size, 0);

    const registration = await fetch(`${origin}/account/register`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({
            _csrf: registrationCsrf,
            display_name: 'Casey Public',
            email: accountEmail,
            date_of_birth: '2000-01-01',
            age_attestation: 'yes',
            password: accountPassword
        })
    });
    assert.equal(registration.status, 200);
    assert.match(await registration.text(), /confirmation email will be sent/);
    assert.equal(verificationEmails.length, 1);
    assert.equal(verificationEmails[0].to, accountEmail);
    assert.equal(verificationEmails[0].from, process.env.SMTP_FROM);
    assert.ok(mailTransportConfigurations.some((configuration) =>
        configuration.port === 587 && configuration.secure === false && configuration.requireTLS === true
    ));
    assert.doesNotMatch(verificationEmails[0].text, new RegExp(accountPassword));
    const accountRecord = [...communityAccounts.values()][0];
    assert.doesNotMatch(accountRecord.encrypted_email, new RegExp(accountEmail));
    assert.notEqual(accountRecord.password_hash, accountPassword);
    assert.equal(accountRecord.date_of_birth, undefined);
    assert.equal(accountRecord.email_verified_at, null);

    const duplicateRegistration = await fetch(`${origin}/account/register`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({
            _csrf: registrationCsrf,
            display_name: 'Casey Public',
            email: accountEmail,
            date_of_birth: '2000-01-01',
            age_attestation: 'yes',
            password: accountPassword
        })
    });
    assert.equal(duplicateRegistration.status, 200);
    assert.match(await duplicateRegistration.text(), /confirmation email will be sent/);
    assert.equal(verificationEmails.length, 1);

    const oldVerificationToken = verificationEmails[0].text.match(
        /\/account\/verify\?token=([a-f0-9]{64})/
    )[1];
    const resendPage = await fetch(`${origin}/account/verification/resend`, {
        headers: { cookie: registrationCookie }
    });
    const resendHtml = await resendPage.text();
    const resendCsrf = resendHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const resentConfirmation = await fetch(`${origin}/account/verification/resend`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({ _csrf: resendCsrf, email: accountEmail })
    });
    assert.equal(resentConfirmation.status, 200);
    assert.equal(verificationEmails.length, 2);

    const preVerificationLoginPage = await fetch(`${origin}/account/login`, {
        headers: { cookie: registrationCookie }
    });
    const preVerificationHtml = await preVerificationLoginPage.text();
    const preVerificationCsrf = preVerificationHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const rejectedUnverifiedLogin = await fetch(`${origin}/account/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({
            _csrf: preVerificationCsrf,
            email: accountEmail,
            password: accountPassword
        })
    });
    assert.equal(rejectedUnverifiedLogin.status, 401);

    const verificationToken = verificationEmails[1].text.match(
        /\/account\/verify\?token=([a-f0-9]{64})/
    )[1];
    assert.notEqual(accountRecord.email_verification_token_hash, verificationToken);
    const verificationPage = await fetch(
        `${origin}/account/verify?token=${verificationToken}`,
        { headers: { cookie: registrationCookie } }
    );
    const verificationHtml = await verificationPage.text();
    assert.match(verificationHtml, /Confirm email/);
    const verificationCsrf = verificationHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const rejectedOldVerificationLink = await fetch(`${origin}/account/verify`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({ _csrf: verificationCsrf, token: oldVerificationToken })
    });
    assert.equal(rejectedOldVerificationLink.status, 400);
    const confirmedEmail = await fetch(`${origin}/account/verify`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({ _csrf: verificationCsrf, token: verificationToken })
    });
    assert.equal(confirmedEmail.status, 200);
    assert.match(await confirmedEmail.text(), /Your email is confirmed/);
    assert.ok(accountRecord.email_verified_at);

    const accountLoginPage = await fetch(`${origin}/account/login`, {
        headers: { cookie: registrationCookie }
    });
    const accountLoginHtml = await accountLoginPage.text();
    const accountLoginCsrf = accountLoginHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const accountSignIn = await fetch(`${origin}/account/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: registrationCookie
        },
        body: new URLSearchParams({
            _csrf: accountLoginCsrf,
            email: accountEmail,
            password: accountPassword
        })
    });
    assert.equal(accountSignIn.status, 302);
    const accountCookie = accountSignIn.headers.get('set-cookie').split(';')[0];
    const privateAccount = await fetch(`${origin}/account`, {
        headers: { cookie: accountCookie }
    });
    const privateAccountHtml = await privateAccount.text();
    assert.equal(privateAccount.status, 200);
    assert.match(privateAccountHtml, new RegExp(accountEmail));
    assert.match(privateAccountHtml, /Casey Public/);
    assert.match(privateAccountHtml, /18\+ verified/);
    const accountCannotAccessEmployees = await fetch(`${origin}/employee/events`, {
        redirect: 'manual',
        headers: { cookie: accountCookie }
    });
    assert.equal(accountCannotAccessEmployees.status, 302);
    assert.equal(accountCannotAccessEmployees.headers.get('location'), '/employee/login');

    const signedInEventPage = await fetch(`${origin}/community-events/3`, {
        headers: { cookie: accountCookie }
    });
    const signedInEventHtml = await signedInEventPage.text();
    assert.match(signedInEventHtml, /Posting as <strong>Casey Public<\/strong>/);
    assert.match(signedInEventHtml, /Any Strategy game/);
    assert.doesNotMatch(signedInEventHtml, new RegExp(accountEmail));
    const signedInCsrf = signedInEventHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const publicMessage = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: accountCookie
        },
        body: new URLSearchParams({
            _csrf: signedInCsrf,
            post_type: 'message',
            display_name: 'Forged Public Name',
            message: 'Hello <script>not markup</script>'
        })
    });
    assert.equal(publicMessage.status, 303);
    assert.equal(publicMessage.headers.get('location'), '/community-events/3#community-discussion');
    assert.equal(discussionPosts[0].display_name, 'Casey Public');
    const playerThread = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: accountCookie
        },
        body: new URLSearchParams({
            _csrf: signedInCsrf,
            post_type: 'thread',
            display_name: 'Morgan',
            looking_for: 'game:1',
            message: 'Looking for two more players.'
        })
    });
    assert.equal(playerThread.status, 303);
    const playerThreadId = nextDiscussionPostId;
    assert.equal(playerThread.headers.get('location'), `/community-events/3#thread-${playerThreadId}`);
    const threadReply = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: accountCookie
        },
        body: new URLSearchParams({
            _csrf: signedInCsrf,
            post_type: 'reply',
            parent_post_id: String(playerThreadId),
            display_name: 'Jordan',
            message: 'I can join!'
        })
    });
    assert.equal(threadReply.status, 303);
    assert.equal(threadReply.headers.get('location'), `/community-events/3#thread-${playerThreadId}`);
    const updatedEventPage = await fetch(`${origin}/community-events/3`, {
        headers: { cookie: accountCookie }
    });
    const updatedEventHtml = await updatedEventPage.text();
    assert.match(updatedEventHtml, new RegExp(`id="thread-${playerThreadId}" type="button" role="tab"`));
    assert.match(updatedEventHtml, /Hello &lt;script&gt;not markup&lt;\/script&gt;/);
    assert.match(updatedEventHtml, /Looking for players for Test Game/);
    assert.match(updatedEventHtml, /I can join!/);

    eventAllowsThreads = false;
    const rejectedPlayerThread = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: accountCookie
        },
        body: new URLSearchParams({
            _csrf: signedInCsrf,
            post_type: 'thread',
            display_name: 'Morgan',
            looking_for: 'genre:Strategy',
            message: 'Should not be posted.'
        })
    });
    assert.equal(rejectedPlayerThread.status, 409);
    assert.match(await rejectedPlayerThread.text(), /threads are disabled for this event/);
    eventAllowsThreads = true;

    const bookingCsrfToken = publicBookingHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const availability = await fetch(`${origin}/booking/availability?month=2027-01&duration=3`);
    assert.equal(availability.status, 200);
    assert.equal(typeof (await availability.json()).slotsByDate, 'object');

    const invalidBooking = await fetch(`${origin}/booking`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: publicBookingPage.headers.get('set-cookie').split(';')[0]
        },
        body: new URLSearchParams({ _csrf: bookingCsrfToken })
    });
    assert.equal(invalidBooking.status, 400);

    const loginPage = await fetch(`${origin}/employee/login`);
    const loginCookie = loginPage.headers.get('set-cookie').split(';')[0];
    const loginHtml = await loginPage.text();
    const csrfToken = loginHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];

    const invalidCsrf = await fetch(`${origin}/employee/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: loginCookie
        },
        body: new URLSearchParams({ _csrf: 'invalid', email, password })
    });
    assert.equal(invalidCsrf.status, 403);

    const invalidPassword = await fetch(`${origin}/employee/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: loginCookie
        },
        body: new URLSearchParams({ _csrf: csrfToken, email, password: 'incorrect-password' })
    });
    assert.equal(invalidPassword.status, 401);

    const signIn = await fetch(`${origin}/employee/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: loginCookie
        },
        body: new URLSearchParams({ _csrf: csrfToken, email, password })
    });
    assert.equal(signIn.status, 302);
    const employeeCookie = signIn.headers.get('set-cookie').split(';')[0];

    const employeeEventPage = await fetch(`${origin}/community-events/3`, {
        headers: { cookie: employeeCookie }
    });
    const employeeEventHtml = await employeeEventPage.text();
    assert.match(employeeEventHtml, /Posting as <strong>The Gaming Caravan team<\/strong>/);
    const employeeChatCsrf = employeeEventHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const employeeChatPost = await fetch(`${origin}/community-events/3/discussion`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: new URLSearchParams({
            _csrf: employeeChatCsrf,
            post_type: 'message',
            display_name: 'Employee email must not appear',
            message: 'Staff can join the community conversation.'
        })
    });
    assert.equal(employeeChatPost.status, 303);
    assert.equal(discussionPosts[discussionPosts.length - 1].display_name, 'The Gaming Caravan team');

    const employeeBookings = await fetch(`${origin}/employee/bookings`, {
        headers: { cookie: employeeCookie }
    });
    assert.equal(employeeBookings.status, 200);
    assert.match(await employeeBookings.text(), /No booking requests yet/);

    const employeeBlackouts = await fetch(`${origin}/employee/blackouts`, {
        headers: { cookie: employeeCookie }
    });
    assert.equal(employeeBlackouts.status, 200);
    assert.match(await employeeBlackouts.text(), /No blocked dates/);

    const eventsPage = await fetch(`${origin}/employee/events`, {
        headers: { cookie: employeeCookie }
    });
    const eventsHtml = await eventsPage.text();
    assert.equal(eventsPage.status, 200);
    assert.match(eventsHtml, /Upcoming events/);
    assert.match(eventsHtml, /Create a community event/);
    assert.match(eventsHtml, /Community event sign-ups/);
    assert.match(eventsHtml, /Open game night/);
    assert.match(eventsHtml, /Community Player/);
    assert.match(eventsHtml, /href="tel:\+1 \(206\) 555-0100"/);
    assert.match(eventsHtml, /action="\/employee\/community-events\/3\/signups\/15\/remove" method="post">\s*<input type="hidden" name="_csrf" value="[a-f0-9]{64}"/);
    assert.match(eventsHtml, /Admission per person/);
    assert.match(eventsHtml, /action="\/employee\/community-events\/3\/update" method="post"/);
    assert.match(eventsHtml, /name="price_per_person" type="number"/);
    assert.match(eventsHtml, /name="allow_threads" type="checkbox" value="1" checked/);
    assert.match(eventsHtml, /id="community-event-allow-threads" name="allow_threads" type="checkbox" value="1"/);
    assert.match(eventsHtml, /action="\/employee\/community-events\/3\/delete" method="post"/);
    const eventCsrfToken = eventsHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    const invalidEventUpdate = await fetch(`${origin}/employee/community-events/3/update`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: new URLSearchParams({ _csrf: eventCsrfToken })
    });
    assert.equal(invalidEventUpdate.status, 400);
    const rejectedEventDelete = await fetch(`${origin}/employee/community-events/3/delete`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: new URLSearchParams({ _csrf: 'invalid' })
    });
    assert.equal(rejectedEventDelete.status, 403);
    const invalidCommunityEvent = await fetch(`${origin}/employee/community-events`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: new URLSearchParams({ _csrf: eventCsrfToken })
    });
    assert.equal(invalidCommunityEvent.status, 400);

    const gamesPage = await fetch(`${origin}/employee/games`, {
        headers: { cookie: employeeCookie }
    });
    const gamesHtml = await gamesPage.text();
    const gameCsrfToken = gamesHtml.match(/name="_csrf" value="([a-f0-9]+)"/)[1];
    assert.match(gamesHtml, /class="collection-grid"/);
    assert.match(gamesHtml, /data-edit-game aria-expanded="false"/);
    assert.match(gamesHtml, /Save Changes/);
    assert.match(gamesHtml, /data-cancel-game-edit>Cancel/);
    assert.match(gamesHtml, /Remove Game/);
    const employeeGamesScript = await fetch(`${origin}/employee-games.js`);
    assert.equal(employeeGamesScript.status, 200);
    assert.match(await employeeGamesScript.text(), /form\.reset\(\)/);
    assert.match(gamesHtml, /Social Deduction/);
    assert.match(gamesHtml, /id="new-game-genre-3" name="genres" type="checkbox" value="Social Deduction"/);
    assert.match(gamesHtml, /value="Strategy" checked/);
    assert.match(gamesHtml, /value="Family" checked/);

    const invalidRange = new URLSearchParams({
        _csrf: gameCsrfToken,
        title: 'Invalid Range Game',
        min_players: '5',
        max_players: '2',
        recommended_players: '3',
        min_play_minutes: '30',
        max_play_minutes: '45',
        complexity_weight: '3',
        genres: 'Strategy',
        description: 'This range should be rejected.'
    });
    const rejectedRange = await fetch(`${origin}/employee/games`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: invalidRange
    });
    assert.equal(rejectedRange.status, 400);
    assert.equal(insertedGames, 0);

    const malformedUpload = new FormData();
    malformedUpload.set('_csrf', gameCsrfToken);
    malformedUpload.set('title', 'Broken Image Test');
    malformedUpload.set('min_players', '2');
    malformedUpload.set('max_players', '6');
    malformedUpload.set('recommended_players', '4');
    malformedUpload.set('min_play_minutes', '30');
    malformedUpload.set('max_play_minutes', '45');
    malformedUpload.set('complexity_weight', '3.5');
    malformedUpload.set('genres', 'Strategy');
    malformedUpload.set('description', 'Should not be saved');
    malformedUpload.set('image', new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
    const rejectedUpload = await fetch(`${origin}/employee/games`, {
        method: 'POST',
        headers: { cookie: employeeCookie },
        body: malformedUpload
    });
    assert.equal(rejectedUpload.status, 400);
    assert.equal(insertedGames, 0);

    const validUpload = new FormData();
    validUpload.set('_csrf', gameCsrfToken);
    validUpload.set('title', 'New Test Game');
    validUpload.set('min_players', '2');
    validUpload.set('max_players', '6');
    validUpload.set('recommended_players', '4');
    validUpload.set('min_play_minutes', '30');
    validUpload.set('max_play_minutes', '45');
    validUpload.set('complexity_weight', '3.5');
    validUpload.append('genres', 'Strategy');
    validUpload.append('genres', 'Family');
    validUpload.set('description', 'A game with a valid image.');
    validUpload.set(
        'image',
        new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8ioAAAAASUVORK5CYII=', 'base64')], {
            type: 'image/png'
        }),
        'game.png'
    );
    const createdGame = await fetch(`${origin}/employee/games`, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: employeeCookie },
        body: validUpload
    });
    assert.equal(createdGame.status, 302);
    assert.equal(insertedGames, 1);
    assert.deepEqual(JSON.parse(insertedGameValues[8]), ['Strategy', 'Family']);
    assert.equal((await fs.readFile(uploadedImageFile)).length > 0, true);
    const createdImageResponse = await fetch(`${origin}${insertedImagePath}`);
    assert.equal(createdImageResponse.status, 200);
    assert.equal(createdImageResponse.headers.get('content-type'), 'image/png');
    assert.equal((await createdImageResponse.arrayBuffer()).byteLength, (await fs.stat(uploadedImageFile)).size);

    await fs.writeFile(legacyImageFile, Buffer.from('legacy image'));
    await migrateLegacyGameImages();
    assert.deepEqual(
        await fs.readFile(path.join(gameImageDirectory, path.basename(legacyImageFile))),
        Buffer.from('legacy image')
    );
    const legacyImageResponse = await fetch(`${origin}/uploads/games/${path.basename(legacyImageFile)}`);
    assert.equal(legacyImageResponse.status, 200);
    assert.equal(await legacyImageResponse.text(), 'legacy image');

    const gameUpdateForm = new URLSearchParams({
        _csrf: gameCsrfToken,
        title: 'Test Game',
        description: 'A public game description',
        min_players: '2',
        max_players: '6',
        recommended_players: '4',
        min_play_minutes: '30',
        max_play_minutes: '45',
        complexity_weight: '3.5'
    });
    gameUpdateForm.append('genres', 'Strategy');
    gameUpdateForm.append('genres', 'Family');
    const unchangedGame = await fetch(`${origin}/employee/games/1`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: gameUpdateForm
    });
    assert.equal(unchangedGame.status, 302);
    assert.equal(unchangedGame.headers.get('location'), '/employee/games?saved=1');

    const oldImagePath = insertedImagePath;
    const oldImageFile = uploadedImageFile;
    const replacementUpload = new FormData();
    for (const [key, value] of gameUpdateForm) {
        replacementUpload.append(key, value);
    }
    replacementUpload.set(
        'image',
        new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8ioAAAAASUVORK5CYII=', 'base64')], {
            type: 'image/png'
        }),
        'replacement.png'
    );
    const replacedGame = await fetch(`${origin}/employee/games/1`, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: employeeCookie },
        body: replacementUpload
    });
    assert.equal(replacedGame.status, 302);
    assert.notEqual(updatedImagePath, oldImagePath);
    await assert.rejects(fs.access(oldImageFile), { code: 'ENOENT' });
    uploadedImageFile = path.join(gameImageDirectory, path.basename(updatedImagePath));
    assert.equal((await fs.readFile(uploadedImageFile)).length > 0, true);
    const replacedImageResponse = await fetch(`${origin}${updatedImagePath}`);
    assert.equal(replacedImageResponse.status, 200);
    assert.equal(replacedImageResponse.headers.get('content-type'), 'image/png');
    assert.equal((await replacedImageResponse.arrayBuffer()).byteLength, (await fs.stat(uploadedImageFile)).size);

    const galleryPage = await fetch(`${origin}/gallery`);
    const galleryHtml = await galleryPage.text();
    assert.match(galleryHtml, /Test Game/);
    assert.match(galleryHtml, /2-6 players - Recommended: 4/);
    assert.match(galleryHtml, /Strategy/);

    const rejectedGameRemoval = await fetch(`${origin}/employee/games/1/delete`, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: new URLSearchParams({ _csrf: 'invalid' })
    });
    assert.equal(rejectedGameRemoval.status, 403);
    assert.equal(gameIsActive, true);

    const removedGame = await fetch(`${origin}/employee/games/1/delete`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
            cookie: employeeCookie
        },
        body: new URLSearchParams({ _csrf: gameCsrfToken })
    });
    assert.equal(removedGame.status, 302);
    assert.equal(removedGame.headers.get('location'), '/employee/games?deleted=1');
    assert.equal(gameIsActive, false);
    await assert.rejects(fs.access(uploadedImageFile), { code: 'ENOENT' });
    const updatedGallery = await fetch(`${origin}/gallery`);
    assert.match(await updatedGallery.text(), /Our game collection will be featured here soon/);
});
