require('dotenv').config();

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const express = require('express');
const expresshbs = require('express-handlebars');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const fsConstants = require('fs').constants;
const fs = require('fs').promises;
const multer = require('multer');
const nodemailer = require('nodemailer');
const path = require('path');
const EmployeeSessionStore = require('./employee-session-store');
const accountService = require('./account-service');
const { pool, initializeDatabase } = require('./db');
const bookingService = require('./booking-service');
const communityEventService = require('./community-event-service');

const app = express();
const port = process.env.PORT || 4005;
let databaseStartupStarted = false;
let databaseReady = false;
const sessionCookieName = 'tgc.employee.sid';
const sessionSecret = process.env.SESSION_SECRET;
const accountDataEncryptionKey = accountService.getAccountEncryptionKey(process.env.ACCOUNT_ENCRYPTION_KEY);
const legacyGameImageDirectory = path.resolve(__dirname, 'public', 'uploads', 'games');
if (process.env.GAME_IMAGE_DIRECTORY && !path.isAbsolute(process.env.GAME_IMAGE_DIRECTORY)) {
    throw new Error('GAME_IMAGE_DIRECTORY must be an absolute path.');
}
if (process.env.NODE_ENV === 'production' && !process.env.GAME_IMAGE_DIRECTORY && !process.env.HOME) {
    throw new Error('Set GAME_IMAGE_DIRECTORY or provide HOME for persistent image storage in production.');
}
const gameImageDirectory = path.resolve(
    process.env.GAME_IMAGE_DIRECTORY ||
    (process.env.NODE_ENV === 'production'
        ? path.join(process.env.HOME, '.thegamingcaravan', 'uploads', 'games')
        : legacyGameImageDirectory)
);
const gameImageDirectories = [...new Set([gameImageDirectory, legacyGameImageDirectory])];
const gameImageUrlPrefix = '/uploads/games/';
const publicSiteOrigin = 'https://thegamingcaravan.com';
const mcpResources = [
    {
        uri: `${publicSiteOrigin}/llms.txt`,
        name: 'Site overview',
        description: 'Concise guide to The Gaming Caravan and its public pages.',
        mimeType: 'text/plain',
        filePath: path.join(__dirname, 'public', 'llms.txt')
    },
    {
        uri: `${publicSiteOrigin}/index.md`,
        name: 'Homepage in Markdown',
        description: 'Markdown representation of The Gaming Caravan homepage.',
        mimeType: 'text/markdown',
        filePath: path.join(__dirname, 'public', 'index.md')
    }
];
const GAME_GENRES = [
    'Cooperative',
    'Strategy',
    'Team-Based',
    'Social Deduction',
    'Party',
    'Family',
    'Abstract',
    'Deck-Building',
    'Worker Placement',
    'Area Control',
    'Trivia',
    'Role-Playing',
    'Wargame',
    'Word Game',
    'Puzzle',
    'Economic',
    'Card Game',
    'Bluffing',
    'Narrative',
    'Dexterity',
    'Campaign / Legacy',
    'Engine-Building',
    'Negotiation',
    'Tile Placement',
    'Racing',
    'Real-Time',
    'Hidden Movement',
    'Set Collection',
    'Take-That',
    'Deduction'
];
const gameImageUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 50,
        fieldSize: 10 * 1024
    },
    fileFilter(req, file, callback) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
            const error = new Error('Upload a JPEG, PNG, or WebP image.');
            error.code = 'INVALID_IMAGE_TYPE';
            callback(error);
            return;
        }
        callback(null, true);
    }
});

if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32) {
    throw new Error('SESSION_SECRET must be set to a random value of at least 32 bytes.');
}
if (!accountDataEncryptionKey) {
    console.error(
        'Public account routes are disabled until ACCOUNT_ENCRYPTION_KEY is set to 64 hexadecimal characters.'
    );
}

if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
}

app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");
    if (process.env.NODE_ENV === 'production' && req.secure) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});

app.use((req, res, next) => {
    const canonicalPath = req.path === '/booking' ? '/book' : req.path;
    res.locals.canonicalUrl = `${publicSiteOrigin}${canonicalPath}`;
    next();
});

app.engine('handlebars', expresshbs.engine({
    defaultLayout: 'main',
    layoutsDir: path.join(__dirname, 'views', 'layouts'),
    helpers: {
        includes(values, value) {
            return Array.isArray(values) && values.includes(value);
        },
        eq(first, second) {
            return first === second;
        }
    }
}));

app.set('view engine', 'handlebars');
app.set('views', path.join(__dirname, 'views'));

const urlencodedParser = express.urlencoded({ extended: false, limit: '10kb' });
const communitySignupBodyParser = express.urlencoded({
    extended: false,
    limit: '1mb',
    parameterLimit: 2100
});
app.use((req, res, next) => {
    if (req.method === 'POST' && /^\/community-events\/[^/]+\/signup$/.test(req.path)) {
        return next();
    }
    return urlencodedParser(req, res, next);
});

app.get('/.well-known/mcp/server-card.json', function (req, res) {
    res.type('application/json').sendFile(
        path.join(__dirname, 'public', '.well-known', 'mcp', 'server-card.json'),
        { dotfiles: 'allow' }
    );
});

app.post('/mcp', express.json({ limit: '32kb', type: 'application/json' }), async function (req, res, next) {
    const request = req.body;
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
        request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
        res.status(400).json({
            jsonrpc: '2.0',
            id: request && request.id !== undefined ? request.id : null,
            error: { code: -32600, message: 'Invalid JSON-RPC request.' }
        });
        return;
    }

    if (request.method.startsWith('notifications/')) {
        res.status(202).end();
        return;
    }

    if (typeof request.id !== 'string' && !Number.isInteger(request.id)) {
        res.status(400).json({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC request ID.' }
        });
        return;
    }

    let result;
    try {
        switch (request.method) {
            case 'initialize':
                result = {
                    protocolVersion: '2025-06-18',
                    capabilities: { resources: {} },
                    serverInfo: {
                        name: 'the-gaming-caravan',
                        title: 'The Gaming Caravan',
                        version: '1.0.0'
                    },
                    instructions: 'Use the read-only resources to learn about The Gaming Caravan and its public website.'
                };
                break;
            case 'ping':
                result = {};
                break;
            case 'resources/list':
                result = {
                    resources: mcpResources.map(({ uri, name, description, mimeType }) => ({
                        uri, name, description, mimeType
                    }))
                };
                break;
            case 'resources/read': {
                const resourceUri = request.params && typeof request.params === 'object'
                    ? request.params.uri
                    : null;
                const resource = mcpResources.find((item) => item.uri === resourceUri);
                if (!resource) {
                    res.json({
                        jsonrpc: '2.0',
                        id: request.id,
                        error: { code: -32602, message: 'Unknown resource URI.' }
                    });
                    return;
                }
                const text = await fs.readFile(resource.filePath, 'utf8');
                result = {
                    contents: [{
                        uri: resource.uri,
                        mimeType: resource.mimeType,
                        text
                    }]
                };
                break;
            }
            default:
                res.json({
                    jsonrpc: '2.0',
                    id: request.id,
                    error: { code: -32601, message: 'Method not found.' }
                });
                return;
        }
    } catch (error) {
        next(error);
        return;
    }

    res.json({ jsonrpc: '2.0', id: request.id, result });
});

if (gameImageDirectory !== legacyGameImageDirectory) {
    app.use(gameImageUrlPrefix, express.static(gameImageDirectory));
}
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res, next) => {
    if (!databaseStartupStarted || databaseReady) {
        next();
        return;
    }

    res.setHeader('Retry-After', '5');
    res.status(503).type('text/plain').send('The application is starting. Please try again shortly.');
});
app.use(session({
    name: sessionCookieName,
    secret: sessionSecret,
    store: new EmployeeSessionStore(),
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'strict',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 8 * 60 * 60 * 1000
    }
}));
app.use('/account', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!accountDataEncryptionKey) {
        res.status(503).type('text/plain').send(
            'Public account access is not configured. Set ACCOUNT_ENCRYPTION_KEY and restart the application.'
        );
        return;
    }
    next();
});
app.use((req, res, next) => {
    if (req.session.account || req.session.employee) {
        res.setHeader('Cache-Control', 'private, no-store');
    }
    res.locals.account = req.session.account
        ? { displayName: req.session.account.displayName }
        : null;
    next();
});

const dummyPasswordHash = bcrypt.hashSync('not-a-real-employee-password', 12);
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
const accountRegistrationLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
const accountLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
const accountVerificationLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
const bookingSubmitLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
const communitySignupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});
const communityDiscussionLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});

function escapeHtml(value) {
    return value.replace(/[&<>"']/g, (character) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

async function sendCommunitySignupEmail(event, signup, notification = signup.status) {
    const host = process.env.SMTP_HOST;
    const from = process.env.SMTP_FROM;
    if (!host || !from) {
        throw new Error('SMTP_HOST and SMTP_FROM must be configured to send confirmation email.');
    }
    const port = Number(process.env.SMTP_PORT || 587);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('SMTP_PORT must be a valid port number.');
    }
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASSWORD;
    if (Boolean(user) !== Boolean(pass)) {
        throw new Error('SMTP_USER and SMTP_PASSWORD must both be configured, or both omitted.');
    }
    const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        requireTLS: port !== 465,
        ...(user ? { auth: { user, pass } } : {})
    });
    const messages = {
        confirmed: {
            subject: 'Your Community Event spot is confirmed',
            text: 'Your sign-up is confirmed.'
        },
        waitlist: {
            subject: 'You are on the Community Event waitlist',
            text: 'Your sign-up is on the waitlist. We will email you if a spot opens up.'
        },
        promoted: {
            subject: 'A spot opened up for your Community Event',
            text: 'Good news! A spot opened up, and your sign-up is now confirmed.'
        },
        updated: {
            subject: 'Your Community Event details have changed',
            text: 'An employee updated the event details. Please review the information below.'
        },
        cancelled: {
            subject: 'Your Community Event was cancelled',
            text: 'An employee cancelled this event. We are sorry for the change.'
        },
        removed: {
            subject: 'Your Community Event sign-up was removed',
            text: 'An employee removed your sign-up from this event.'
        }
    };
    const emailMessage = messages[notification];
    if (!emailMessage) {
        throw new Error(`Unsupported community event email notification: ${notification}`);
    }
    const startsAt = communityEventService.formatEmailDateTime(event.starts_at);
    const endsAt = communityEventService.formatEmailDateTime(event.ends_at);
    const description = event.description
        ? `<p>${escapeHtml(event.description).replace(/\r?\n/g, '<br>')}</p>`
        : '';
    const location = event.location ? `<p><strong>Location:</strong> ${escapeHtml(event.location)}</p>` : '';
    const perPersonPrice = communityEventService.formatMoney(event.price_per_person);
    const totalPrice = signup.totalPriceDisplay || communityEventService.formatMoney(
        Number(event.price_per_person) * Number(signup.attendeeCount)
    );
    const attendeeDetails = (signup.attendeeDisplay || []).map((attendee, index) =>
        `Attendee ${index + 1}: ${attendee.name} (${attendee.ageRangeDisplay})`
    );
    const attendanceDetails = [
        `Party size: ${signup.attendeeCount}`,
        ...(attendeeDetails.length ? attendeeDetails : [
            signup.ageRangeDisplay ? `Age ranges: ${signup.ageRangeDisplay}` : ''
        ]),
        `Admission: ${perPersonPrice} per person`,
        `Group total: ${totalPrice}`
    ].filter(Boolean);
    const attendanceHtml = attendanceDetails
        .map((line) => `<p>${escapeHtml(line)}</p>`)
        .join('');

    await transporter.sendMail({
        from,
        to: signup.email,
        subject: emailMessage.subject,
        text: [
            `Hi ${signup.name},`,
            `This message is about your sign-up for ${event.title}.`,
            emailMessage.text,
            `When: ${startsAt} to ${endsAt}`,
            event.location ? `Location: ${event.location}` : '',
            ...attendanceDetails,
            event.description || ''
        ].filter(Boolean).join('\n\n'),
        html: `<p>Hi ${escapeHtml(signup.name)},</p>
            <p>This message is about your sign-up for <strong>${escapeHtml(event.title)}</strong>.</p>
            <p>${emailMessage.text}</p>
            <p><strong>When:</strong> ${startsAt} to ${endsAt}</p>
            ${attendanceHtml}
            ${location}${description}
            <p>Payment is not collected through the website.</p>`
    });
}

async function sendAccountVerificationEmail(email, displayName, token) {
    const host = process.env.SMTP_HOST;
    const from = process.env.ACCOUNT_EMAIL_FROM || process.env.SMTP_FROM;
    if (!host || !from) {
        throw new Error('SMTP_HOST and ACCOUNT_EMAIL_FROM or SMTP_FROM must be configured to send account verification email.');
    }
    const port = Number(process.env.SMTP_PORT || 587);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('SMTP_PORT must be a valid port number.');
    }
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASSWORD;
    if (Boolean(user) !== Boolean(pass)) {
        throw new Error('SMTP_USER and SMTP_PASSWORD must both be configured, or both omitted.');
    }
    const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        requireTLS: port !== 465,
        ...(user ? { auth: { user, pass } } : {})
    });
    const verificationUrl = `${publicSiteOrigin}/account/verify?token=${encodeURIComponent(token)}`;
    await transporter.sendMail({
        from,
        to: email,
        subject: 'Confirm your email for The Gaming Caravan',
        text: [
            `Hello ${displayName},`,
            'Confirm your email address to activate your account and join community event chats:',
            verificationUrl,
            'This link expires in 24 hours. If you did not request this account, you can ignore this email.'
        ].join('\n\n'),
        html: `<p>Hello ${escapeHtml(displayName)},</p>
            <p>Confirm your email address to activate your account and join community event chats.</p>
            <p><a href="${escapeHtml(verificationUrl)}">Confirm email address</a></p>
            <p>This link expires in 24 hours. If you did not request this account, you can ignore this email.</p>`
    });
}

async function renderCommunityEvents(req, res, status = 200) {
    const events = await communityEventService.getCommunityEvents(pool);
    res.status(status).render('community-events', {
        pageTitle: 'Community Events | The Gaming Caravan',
        pageDescription: 'Browse upcoming and in-progress public game days hosted by The Gaming Caravan.',
        csrfToken: createCsrfToken(req),
        events
    });
}

async function renderCommunityEventPage(req, res, status = 200, extra = {}) {
    const eventId = Number(req.params.id);
    const events = await communityEventService.getCommunityEvents(pool);
    const event = events.find((candidate) => Number(candidate.id) === eventId);
    if (!event) {
        res.status(404).render('404', {
            pageTitle: 'Community event not found | The Gaming Caravan',
            pageDescription: 'This community event is no longer available.'
        });
        return;
    }

    const [gameResult, discussion] = await Promise.all([
        pool.query('SELECT id, title FROM board_games WHERE is_active = TRUE ORDER BY title'),
        communityEventService.getCommunityEventDiscussion(pool, eventId)
    ]);
    res.status(status).render('community-event', {
        pageTitle: `${event.title} | Community Events | The Gaming Caravan`,
        pageDescription: `${event.title} on ${event.date_display}. View event details, sign up, chat, and find players.`,
        csrfToken: createCsrfToken(req),
        event,
        games: gameResult[0],
        genreOptions: GAME_GENRES,
        messages: discussion.messages,
        threads: discussion.threads,
        hasOlderDiscussionPosts: discussion.hasOlderPosts,
        communityChat: req.session.employee
            ? { displayName: 'The Gaming Caravan team' }
            : req.session.account
                ? { displayName: req.session.account.displayName }
                : null,
        ...extra
    });
}

function createCsrfToken(req) {
    if (!req.session.csrfToken) {
        req.session.csrfToken = crypto.randomBytes(32).toString('hex');
    }
    return req.session.csrfToken;
}

function verifyCsrfToken(req, res, next) {
    const expectedToken = req.session.csrfToken;
    const submittedToken = req.body && req.body._csrf;

    if (typeof expectedToken !== 'string' ||
        typeof submittedToken !== 'string' ||
        !/^[a-f0-9]{64}$/.test(expectedToken) ||
        !/^[a-f0-9]{64}$/.test(submittedToken) ||
        !crypto.timingSafeEqual(Buffer.from(expectedToken), Buffer.from(submittedToken))) {
        res.status(403).type('text/plain').send(
            'This form expired or could not be verified. Reload the page and try again.'
        );
        return;
    }

    next();
}

function requireEmployee(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.session.employee) {
        res.redirect('/employee/login');
        return;
    }
    next();
}

async function requireCommunityChatIdentity(req, res, next) {
    if (req.session.employee) {
        req.communityChatIdentity = { displayName: 'The Gaming Caravan team' };
        next();
        return;
    }
    const accountId = req.session.account && Number(req.session.account.id);
    if (!Number.isSafeInteger(accountId) || accountId < 1) {
        res.redirect(303, '/account/login');
        return;
    }
    try {
        const [accounts] = await pool.execute(
            `SELECT id, display_name
             FROM community_accounts
             WHERE id = ? AND is_active = TRUE
               AND age_verified_at IS NOT NULL AND email_verified_at IS NOT NULL
             LIMIT 1`,
            [accountId]
        );
        const account = accounts[0];
        if (!account) {
            delete req.session.account;
            res.redirect(303, '/account/login');
            return;
        }
        req.communityChatIdentity = { displayName: account.display_name };
        next();
    } catch (error) {
        next(error);
    }
}

function renderLogin(req, res, status, error) {
    res.status(status).render('employee/login', {
        pageTitle: 'Employee Login | The Gaming Caravan',
        csrfToken: createCsrfToken(req),
        error
    });
}

function renderAccountAccess(res, mode, status = 200, options = {}) {
    const titles = {
        login: 'Sign in | The Gaming Caravan',
        register: 'Create an account | The Gaming Caravan',
        verify: 'Confirm your email | The Gaming Caravan',
        verified: 'Email confirmed | The Gaming Caravan',
        resend: 'Resend confirmation | The Gaming Caravan'
    };
    res.status(status).render('account-access', {
        pageTitle: titles[mode] || 'Account | The Gaming Caravan',
        mode,
        csrfToken: options.csrfToken,
        error: options.error,
        notice: options.notice,
        token: options.token
    });
}

function normalizeGenres(value) {
    const genres = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
    return [...new Set(genres)];
}

function validateGameInput(body) {
    body = body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const minPlayers = Number(body.min_players);
    const maxPlayers = Number(body.max_players);
    const recommendedPlayers = Number(body.recommended_players);
    const minPlayMinutes = Number(body.min_play_minutes);
    const maxPlayMinutes = Number(body.max_play_minutes);
    const complexityWeight = Number(body.complexity_weight);
    const genres = normalizeGenres(body.genres);

    if (!title || title.length > 160 ||
        !description || description.length > 5000 ||
        !Number.isInteger(minPlayers) || minPlayers < 1 ||
        !Number.isInteger(maxPlayers) || maxPlayers < minPlayers || maxPlayers > 100 ||
        !Number.isInteger(recommendedPlayers) ||
        recommendedPlayers < minPlayers || recommendedPlayers > maxPlayers ||
        !Number.isInteger(minPlayMinutes) || minPlayMinutes < 1 ||
        !Number.isInteger(maxPlayMinutes) || maxPlayMinutes < minPlayMinutes || maxPlayMinutes > 1440 ||
        !Number.isFinite(complexityWeight) || complexityWeight < 1 || complexityWeight > 5 ||
        !Number.isInteger(complexityWeight * 2) ||
        !genres.length || genres.some((genre) => !GAME_GENRES.includes(genre))) {
        return {
            error: 'Complete all game details with valid player and time ranges, choose at least one genre, and set weight from 1 to 5.'
        };
    }

    return {
        game: {
            title,
            description,
            minPlayers,
            maxPlayers,
            recommendedPlayers,
            minPlayMinutes,
            maxPlayMinutes,
            complexityWeight,
            genres,
            isFeatured: body.is_featured === 'on'
        }
    };
}

function parseStoredGenres(value) {
    if (!value) {
        return [];
    }

    const genres = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(genres) || genres.some((genre) => !GAME_GENRES.includes(genre))) {
        throw new Error('A board game contains invalid saved genre data.');
    }
    return genres;
}

function formatRange(minimum, maximum, unit) {
    if (minimum == null || maximum == null) {
        return '';
    }
    return minimum === maximum ? `${minimum} ${unit}` : `${minimum}-${maximum} ${unit}`;
}

async function loadBoardGames() {
    const [games] = await pool.query(`
        SELECT id, title, description, min_players, max_players, recommended_players,
               min_play_minutes, max_play_minutes, complexity_weight, genres_json,
               image_path, is_featured
        FROM board_games
        WHERE is_active = TRUE
        ORDER BY is_featured DESC, title
    `);
    return games.map((game) => {
        const players = formatRange(game.min_players, game.max_players, 'players');
        const recommendedPlayers = game.recommended_players
            ? ` - Recommended: ${game.recommended_players}`
            : '';
        return {
            ...game,
            genres: parseStoredGenres(game.genres_json),
            descriptionShort: typeof game.description === 'string' && game.description.length > 110
                ? `${game.description.slice(0, 107).trimEnd()}...`
                : (game.description || ''),
            playersDisplay: players ? `${players}${recommendedPlayers}` : '',
            playTimeDisplay: formatRange(game.min_play_minutes, game.max_play_minutes, 'min'),
            weightDisplay: game.complexity_weight == null
                ? ''
                : `${Number(game.complexity_weight).toFixed(1)} / 5`
        };
    });
}

async function storeGameImage(file) {
    const { fileTypeFromBuffer } = await import('file-type');
    const detectedType = await fileTypeFromBuffer(file.buffer);
    const extensions = {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp'
    };
    const extension = detectedType && extensions[detectedType.mime];

    if (!extension) {
        const error = new Error('The uploaded file is not a supported JPEG, PNG, or WebP image.');
        error.code = 'INVALID_IMAGE_CONTENT';
        throw error;
    }

    await fs.mkdir(gameImageDirectory, { recursive: true });
    const filename = `${crypto.randomUUID()}.${extension}`;
    await fs.writeFile(path.join(gameImageDirectory, filename), file.buffer, { flag: 'wx' });
    return `${gameImageUrlPrefix}${filename}`;
}

async function migrateLegacyGameImages() {
    if (gameImageDirectory === legacyGameImageDirectory) {
        return;
    }

    let entries;
    try {
        entries = await fs.readdir(legacyGameImageDirectory, { withFileTypes: true });
    } catch (error) {
        if (error.code === 'ENOENT') {
            return;
        }
        throw error;
    }

    const imageEntries = entries.filter((entry) =>
        entry.isFile() && /\.(?:jpe?g|png|webp)$/i.test(entry.name)
    );
    if (!imageEntries.length) {
        return;
    }

    await fs.mkdir(gameImageDirectory, { recursive: true });
    for (const entry of imageEntries) {
        try {
            await fs.copyFile(
                path.join(legacyGameImageDirectory, entry.name),
                path.join(gameImageDirectory, entry.name),
                fsConstants.COPYFILE_EXCL
            );
        } catch (error) {
            if (error.code !== 'EEXIST') {
                throw error;
            }
        }
    }
}

async function removeGameImage(imagePath) {
    if (typeof imagePath !== 'string' || !imagePath.startsWith(gameImageUrlPrefix)) {
        return;
    }

    const filename = path.basename(imagePath);
    for (const directory of gameImageDirectories) {
        try {
            await fs.unlink(path.join(directory, filename));
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
        }
    }
}

function handleGameImageUpload(req, res, next) {
    gameImageUpload.single('image')(req, res, (error) => {
        if (!error) {
            next();
            return;
        }

        if (error.code === 'LIMIT_FILE_SIZE') {
            res.status(400).render('employee/error', {
                pageTitle: 'Image is too large | Employee Portal',
                message: 'Choose an image no larger than 5 MB.'
            });
            return;
        }
        if (error.code === 'INVALID_IMAGE_TYPE') {
            res.status(400).render('employee/error', {
                pageTitle: 'Unsupported image type | Employee Portal',
                message: error.message
            });
            return;
        }
        next(error);
    });
}

app.get('/', function (req, res) {
    res.setHeader(
        'Link',
        `<${publicSiteOrigin}/llms.txt>; rel="describedby"; type="text/plain", ` +
        `<${publicSiteOrigin}/index.md>; rel="alternate"; type="text/markdown"`
    );
    if (req.accepts(['text/html', 'text/markdown']) === 'text/markdown') {
        res.type('text/markdown').sendFile(path.join(__dirname, 'public', 'index.md'));
        return;
    }
    res.status(200).render('home', {
        pageTitle: 'The Gaming Caravan | Mobile Board Game Events',
        pageDescription: 'The Gaming Caravan brings board game experiences to corporate events, weddings, parties, and community gatherings.',
        isHomePage: true
    });
});

app.get('/about', function (req, res) {
    res.status(200).render('about', {
        pageTitle: 'About | The Gaming Caravan',
        pageDescription: 'Learn about The Gaming Caravan and its hosted board gaming experiences for events and gatherings.'
    });
});

app.get('/gallery', async function (req, res, next) {
    try {
        const games = await loadBoardGames();
        res.status(200).render('gallery', {
            pageTitle: 'Gallery | The Gaming Caravan',
            pageDescription: 'Explore games available for events hosted by The Gaming Caravan.',
            games
        });
    } catch (error) {
        next(error);
    }
});

app.get('/contact', function (req, res) {
    res.status(200).render('contact', {
        pageTitle: 'Contact | The Gaming Caravan',
        pageDescription: 'Contact The Gaming Caravan about board game events, bookings, and community game days.'
    });
});

app.get('/privacy', function (req, res) {
    res.status(200).render('privacy', {
        pageTitle: 'Privacy | The Gaming Caravan',
        pageDescription: 'Privacy information for booking requests, community event sign-ups, and use of The Gaming Caravan website.'
    });
});

app.get('/terms', function (req, res) {
    res.status(200).render('terms', {
        pageTitle: 'Terms | The Gaming Caravan',
        pageDescription: 'Website and event booking terms for The Gaming Caravan.'
    });
});

app.get('/community-events', async function (req, res, next) {
    try {
        await renderCommunityEvents(req, res);
    } catch (error) {
        next(error);
    }
});

app.get('/community-events/:id', async function (req, res, next) {
    try {
        await renderCommunityEventPage(req, res);
    } catch (error) {
        next(error);
    }
});

app.post(
    '/community-events/:id/signup',
    communitySignupLimiter,
    communitySignupBodyParser,
    verifyCsrfToken,
    async function (req, res, next) {
        const { signup, error: validationError } = communityEventService.validateSignup(req.body);
        if (validationError) {
            try {
                await renderCommunityEventPage(req, res, 400, { signupError: validationError });
            } catch (error) {
                next(error);
            }
            return;
        }

        try {
            const result = await communityEventService.registerForCommunityEvent(
                pool,
                Number(req.params.id),
                signup
            );
            let emailDeliveryFailed = false;
            try {
                await sendCommunitySignupEmail(result.event, result.signup);
            } catch (emailError) {
                console.error('Community event confirmation email failed:', emailError);
                emailDeliveryFailed = true;
            }
            await renderCommunityEventPage(req, res, emailDeliveryFailed ? 502 : 201, {
                signupStatus: result.signup.status,
                registeredEventTitle: result.event.title,
                registration: {
                    attendeeCount: result.signup.attendeeCount,
                    ageRangeDisplay: result.signup.ageRangeDisplay,
                    attendees: result.signup.attendeeDisplay,
                    entryPriceDisplay: communityEventService.formatMoney(result.event.price_per_person),
                    totalPriceDisplay: result.signup.totalPriceDisplay
                },
                emailDeliveryFailed
            });
        } catch (error) {
            if (error.statusCode) {
                try {
                    await renderCommunityEventPage(req, res, error.statusCode, { signupError: error.message });
                } catch (renderError) {
                    next(renderError);
                }
                return;
            }
            next(error);
        }
    }
);

app.post(
    '/community-events/:id/discussion',
    communityDiscussionLimiter,
    verifyCsrfToken,
    requireCommunityChatIdentity,
    async function (req, res, next) {
        const eventId = Number(req.params.id);
        try {
            let gameIds = [];
            if (req.body && req.body.post_type === 'thread') {
                const [games] = await pool.query('SELECT id FROM board_games WHERE is_active = TRUE');
                gameIds = games.map((game) => game.id);
            }
            const { post, error: validationError } = communityEventService.validateDiscussionPost(
                req.body,
                {
                    gameIds,
                    genres: GAME_GENRES,
                    displayName: req.communityChatIdentity.displayName
                }
            );
            if (validationError) {
                await renderCommunityEventPage(req, res, 400, { discussionError: validationError });
                return;
            }

            const postId = await communityEventService.createCommunityEventDiscussionPost(pool, eventId, post);
            const anchor = post.postType === 'message'
                ? 'community-discussion'
                : `thread-${post.postType === 'reply' ? post.parentPostId : postId}`;
            res.redirect(303, `/community-events/${eventId}#${anchor}`);
        } catch (error) {
            if (error.statusCode) {
                try {
                    await renderCommunityEventPage(req, res, error.statusCode, {
                        discussionError: error.message
                    });
                } catch (renderError) {
                    next(renderError);
                }
                return;
            }
            next(error);
        }
    }
);

app.get(['/book', '/booking'], async function (req, res, next) {
    try {
        const games = await loadBoardGames();
        const earliestDate = bookingService.getEarliestBookableDate();
        const durationOptions = Array.from(
            { length: bookingService.MAXIMUM_DURATION_HOURS - bookingService.MINIMUM_DURATION_HOURS + 1 },
            (_, index) => index + bookingService.MINIMUM_DURATION_HOURS
        );
        res.status(200).render('booking', {
            pageTitle: 'Request a Booking | The Gaming Caravan',
            pageDescription: 'Request a hosted board gaming experience for your corporate event, wedding, party, or gathering.',
            csrfToken: createCsrfToken(req),
            earliestDate,
            initialMonth: earliestDate.slice(0, 7),
            durationOptions,
            games,
            genreOptions: GAME_GENRES
        });
    } catch (error) {
        next(error);
    }
});

app.get('/booking/availability', async function (req, res, next) {
    try {
        const duration = Number(req.query.duration);
        const availability = await bookingService.getMonthAvailability(pool, req.query.month, duration);
        res.setHeader('Cache-Control', 'no-store');
        res.json(availability);
    } catch (error) {
        if (error.statusCode === 400) {
            res.status(400).json({ error: error.message });
            return;
        }
        next(error);
    }
});

app.post('/booking', bookingSubmitLimiter, verifyCsrfToken, async function (req, res, next) {
    if (typeof req.body.website === 'string' && req.body.website.trim()) {
        res.status(400).render('booking-error', {
            pageTitle: 'Booking request could not be sent',
            message: 'The request could not be verified. Please try again.'
        });
        return;
    }

    const { booking, error: validationError } = bookingService.validateBooking(req.body, GAME_GENRES);
    if (validationError) {
        res.status(400).render('booking-error', {
            pageTitle: 'Check your booking details',
            message: validationError
        });
        return;
    }
    if (booking.gameIds.length > 30) {
        res.status(400).render('booking-error', {
            pageTitle: 'Check your game selections',
            message: 'Choose no more than 30 games for a booking request.'
        });
        return;
    }

    try {
        if (booking.gameIds.length) {
            const placeholders = booking.gameIds.map(() => '?').join(', ');
            const [matchingGames] = await pool.execute(
                `SELECT id FROM board_games WHERE id IN (${placeholders})`,
                booking.gameIds
            );
            if (matchingGames.length !== booking.gameIds.length) {
                res.status(400).render('booking-error', {
                    pageTitle: 'Check your game selections',
                    message: 'One or more selected games are no longer available. Please choose from the current catalogue.'
                });
                return;
            }
        }

        const estimate = bookingService.calculateEstimate(booking);
        const requestId = await bookingService.createBookingRequest(pool, booking, estimate);
        const eventDate = new Date(`${booking.eventDate}T00:00:00Z`);
        res.status(201).render('booking-confirmation', {
            pageTitle: 'Booking Request Received | The Gaming Caravan',
            requestId,
            eventDateDisplay: new Intl.DateTimeFormat('en-US', {
                dateStyle: 'full',
                timeZone: 'UTC'
            }).format(eventDate),
            startTimeDisplay: new Intl.DateTimeFormat('en-US', {
                hour: 'numeric',
                minute: '2-digit',
                timeZone: 'UTC'
            }).format(new Date(`2000-01-01T${booking.startTime}:00Z`)),
            durationHours: booking.durationHours,
            guestCount: booking.guestCount,
            venue: booking.venue,
            shortNotice: booking.shortNotice,
            estimateDisplay: bookingService.formatEstimate(estimate.low, estimate.high)
        });
    } catch (error) {
        if (error.statusCode === 409) {
            res.status(409).render('booking-error', {
                pageTitle: 'That time is not available',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.get('/account/register', function (req, res) {
    if (req.session.account) {
        res.redirect('/account');
        return;
    }
    renderAccountAccess(res, 'register', 200, { csrfToken: createCsrfToken(req) });
});

app.post(
    '/account/register',
    accountRegistrationLimiter,
    verifyCsrfToken,
    async function (req, res, next) {
        const { account, error } = accountService.validateRegistration(req.body);
        if (error) {
            renderAccountAccess(res, 'register', 400, {
                csrfToken: createCsrfToken(req),
                error
            });
            return;
        }
        const token = accountService.createVerificationToken();
        const protectedEmail = accountService.protectEmail(account.email, accountDataEncryptionKey);
        try {
            const passwordHash = await bcrypt.hash(account.password, 12);
            const [result] = await pool.execute(
                `INSERT INTO community_accounts
                    (encrypted_email, email_lookup_hash, password_hash, display_name,
                     age_verified_at, email_verification_token_hash, email_verification_expires_at)
                 VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, ?,
                         DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 24 HOUR))`,
                [
                    protectedEmail.encryptedEmail,
                    protectedEmail.emailLookupHash,
                    passwordHash,
                    account.displayName,
                    token.tokenHash
                ]
            );
            if (result.affectedRows) {
                sendAccountVerificationEmail(account.email, account.displayName, token.token).catch((emailError) => {
                    console.error(
                        'Account verification email could not be delivered:',
                        emailError.code || 'SMTP error'
                    );
                });
            }
            renderAccountAccess(res, 'register', 200, {
                csrfToken: createCsrfToken(req),
                notice: 'If an account can be created for that address, a confirmation email will be sent. If it does not arrive, check your inbox or request another link.'
            });
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') {
                renderAccountAccess(res, 'register', 200, {
                    csrfToken: createCsrfToken(req),
                    notice: 'If an account can be created for that address, a confirmation email will be sent. If it does not arrive, check your inbox or request another link.'
                });
                return;
            }
            next(error);
        }
    }
);

app.get('/account/verify', function (req, res) {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!accountService.hashVerificationToken(token)) {
        renderAccountAccess(res, 'verify', 400, {
            csrfToken: createCsrfToken(req),
            error: 'This confirmation link is invalid or expired. Request a new one to continue.'
        });
        return;
    }
    renderAccountAccess(res, 'verify', 200, {
        csrfToken: createCsrfToken(req),
        token
    });
});

app.post('/account/verify', accountVerificationLimiter, verifyCsrfToken, async function (req, res, next) {
    const tokenHash = accountService.hashVerificationToken(req.body.token);
    if (!tokenHash) {
        renderAccountAccess(res, 'verify', 400, {
            csrfToken: createCsrfToken(req),
            error: 'This confirmation link is invalid or expired. Request a new one to continue.'
        });
        return;
    }
    try {
        const [result] = await pool.execute(
            `UPDATE community_accounts
             SET email_verified_at = CURRENT_TIMESTAMP,
                 email_verification_token_hash = NULL,
                 email_verification_expires_at = NULL
             WHERE email_verification_token_hash = ?
               AND email_verification_expires_at > CURRENT_TIMESTAMP
               AND email_verified_at IS NULL AND is_active = TRUE`,
            [tokenHash]
        );
        if (!result.affectedRows) {
            renderAccountAccess(res, 'verify', 400, {
                csrfToken: createCsrfToken(req),
                error: 'This confirmation link is invalid or expired. Request a new one to continue.'
            });
            return;
        }
        renderAccountAccess(res, 'verified', 200, {
            csrfToken: createCsrfToken(req),
            notice: 'Your email is confirmed. Sign in to continue.'
        });
    } catch (error) {
        next(error);
    }
});

app.get('/account/verification/resend', function (req, res) {
    renderAccountAccess(res, 'resend', 200, { csrfToken: createCsrfToken(req) });
});

app.post(
    '/account/verification/resend',
    accountVerificationLimiter,
    verifyCsrfToken,
    async function (req, res, next) {
        const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            renderAccountAccess(res, 'resend', 400, {
                csrfToken: createCsrfToken(req),
                error: 'Enter a valid email address.'
            });
            return;
        }
        const protectedEmail = accountService.protectEmail(email, accountDataEncryptionKey);
        const token = accountService.createVerificationToken();
        try {
            const [accounts] = await pool.execute(
                `SELECT id, display_name FROM community_accounts
                 WHERE email_lookup_hash = ? AND email_verified_at IS NULL AND is_active = TRUE
                 LIMIT 1`,
                [protectedEmail.emailLookupHash]
            );
            const account = accounts[0];
            if (account) {
                await pool.execute(
                    `UPDATE community_accounts
                     SET email_verification_token_hash = ?,
                         email_verification_expires_at = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 24 HOUR)
                     WHERE id = ? AND email_verified_at IS NULL AND is_active = TRUE`,
                    [token.tokenHash, account.id]
                );
                sendAccountVerificationEmail(email, account.display_name, token.token).catch((emailError) => {
                    console.error(
                        'Account verification email could not be delivered:',
                        emailError.code || 'SMTP error'
                    );
                });
            }
            renderAccountAccess(res, 'resend', 200, {
                csrfToken: createCsrfToken(req),
                notice: 'If that address has an unconfirmed account, a new confirmation link will be sent. If it does not arrive, try again later.'
            });
        } catch (error) {
            next(error);
        }
    }
);

app.get('/account/login', function (req, res) {
    if (req.session.account) {
        res.redirect('/account');
        return;
    }
    renderAccountAccess(res, 'login', 200, {
        csrfToken: createCsrfToken(req),
        notice: req.query.verified === '1' ? 'Your email is confirmed. You can sign in now.' : null
    });
});

app.post('/account/login', accountLoginLimiter, verifyCsrfToken, async function (req, res, next) {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const emailLookupHash = accountService.protectEmail(email, accountDataEncryptionKey).emailLookupHash;
    try {
        const [accounts] = await pool.execute(
            `SELECT id, password_hash, display_name, age_verified_at, email_verified_at
             FROM community_accounts
             WHERE email_lookup_hash = ? AND is_active = TRUE LIMIT 1`,
            [emailLookupHash]
        );
        const account = accounts[0];
        const passwordHash = account ? account.password_hash : dummyPasswordHash;
        const passwordMatches = await bcrypt.compare(
            Buffer.byteLength(password, 'utf8') <= 72 ? password : '',
            passwordHash
        );
        if (!account || !passwordMatches || Buffer.byteLength(password, 'utf8') > 72 ||
            !account.age_verified_at || !account.email_verified_at) {
            renderAccountAccess(res, 'login', 401, {
                csrfToken: createCsrfToken(req),
                error: 'Sign-in failed. Check your credentials and confirm your email before signing in.'
            });
            return;
        }
        await new Promise((resolve, reject) => {
            req.session.regenerate((error) => error ? reject(error) : resolve());
        });
        req.session.account = {
            id: account.id,
            displayName: account.display_name
        };
        createCsrfToken(req);
        await new Promise((resolve, reject) => {
            req.session.save((error) => error ? reject(error) : resolve());
        });
        res.redirect('/account');
    } catch (error) {
        next(error);
    }
});

app.get('/account', async function (req, res, next) {
    const accountId = req.session.account && Number(req.session.account.id);
    if (!Number.isSafeInteger(accountId) || accountId < 1) {
        res.redirect('/account/login');
        return;
    }
    try {
        const [accounts] = await pool.execute(
            `SELECT encrypted_email, display_name, email_verified_at, age_verified_at
             FROM community_accounts
             WHERE id = ? AND is_active = TRUE LIMIT 1`,
            [accountId]
        );
        const account = accounts[0];
        if (!account || !account.email_verified_at || !account.age_verified_at) {
            delete req.session.account;
            res.redirect('/account/login');
            return;
        }
        res.render('account-profile', {
            pageTitle: 'Your account | The Gaming Caravan',
            csrfToken: createCsrfToken(req),
            email: accountService.revealEmail(account.encrypted_email, accountDataEncryptionKey),
            displayName: account.display_name,
            ageVerified: Boolean(account.age_verified_at),
            updated: req.query.updated === '1'
        });
    } catch (error) {
        next(error);
    }
});

app.post('/account/profile', verifyCsrfToken, async function (req, res, next) {
    const accountId = req.session.account && Number(req.session.account.id);
    if (!Number.isSafeInteger(accountId) || accountId < 1) {
        res.redirect(303, '/account/login');
        return;
    }
    const { displayName, error } = accountService.validateDisplayName(req.body.display_name);
    if (error) {
        try {
            const [accounts] = await pool.execute(
                `SELECT encrypted_email, display_name, email_verified_at, age_verified_at
                 FROM community_accounts
                 WHERE id = ? AND is_active = TRUE LIMIT 1`,
                [accountId]
            );
            const account = accounts[0];
            if (!account || !account.email_verified_at || !account.age_verified_at) {
                delete req.session.account;
                res.redirect(303, '/account/login');
                return;
            }
            res.status(400).render('account-profile', {
                pageTitle: 'Your account | The Gaming Caravan',
                csrfToken: createCsrfToken(req),
                email: accountService.revealEmail(account.encrypted_email, accountDataEncryptionKey),
                displayName: account.display_name,
                ageVerified: true,
                profileError: error
            });
        } catch (loadError) {
            next(loadError);
        }
        return;
    }
    try {
        const [accounts] = await pool.execute(
            `SELECT id FROM community_accounts
             WHERE id = ? AND is_active = TRUE
               AND age_verified_at IS NOT NULL AND email_verified_at IS NOT NULL
             LIMIT 1`,
            [accountId]
        );
        if (!accounts.length) {
            delete req.session.account;
            res.redirect(303, '/account/login');
            return;
        }
        await pool.execute(
            `UPDATE community_accounts SET display_name = ?
             WHERE id = ?`,
            [displayName, accountId]
        );
        req.session.account.displayName = displayName;
        await new Promise((resolve, reject) => {
            req.session.save((saveError) => saveError ? reject(saveError) : resolve());
        });
        res.redirect(303, '/account?updated=1');
    } catch (error) {
        next(error);
    }
});

app.post('/account/logout', verifyCsrfToken, function (req, res, next) {
    req.session.destroy((error) => {
        if (error) {
            next(error);
            return;
        }
        res.clearCookie(sessionCookieName, {
            httpOnly: true,
            sameSite: 'strict',
            secure: process.env.NODE_ENV === 'production'
        });
        res.redirect('/');
    });
});

app.get('/employee/login', function (req, res) {
    if (req.session.employee) {
        res.redirect('/employee');
        return;
    }

    renderLogin(req, res, 200, req.query.error === '1' ? 'Email or password was incorrect.' : null);
});

app.post('/employee/login', loginLimiter, verifyCsrfToken, async function (req, res) {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    try {
        const [employees] = await pool.execute(
            'SELECT id, email, password_hash, role FROM employees WHERE email = ? AND is_active = TRUE LIMIT 1',
            [email]
        );
        const employee = employees[0];
        const passwordHash = employee ? employee.password_hash : dummyPasswordHash;
        const passwordMatches = await bcrypt.compare(
            Buffer.byteLength(password, 'utf8') <= 72 ? password : '',
            passwordHash
        );

        if (!employee || !passwordMatches || Buffer.byteLength(password, 'utf8') > 72) {
            renderLogin(req, res, 401, 'Email or password was incorrect.');
            return;
        }

        await new Promise((resolve, reject) => {
            req.session.regenerate((error) => error ? reject(error) : resolve());
        });
        req.session.employee = {
            id: employee.id,
            email: employee.email,
            role: employee.role
        };
        await new Promise((resolve, reject) => {
            req.session.save((error) => error ? reject(error) : resolve());
        });
        res.redirect('/employee');
    } catch (error) {
        console.error('Employee sign-in failed:', error);
        renderLogin(req, res, 500, 'Sign-in is temporarily unavailable. Please try again later.');
    }
});

app.post('/employee/logout', requireEmployee, verifyCsrfToken, function (req, res, next) {
    req.session.destroy((error) => {
        if (error) {
            next(error);
            return;
        }
        res.clearCookie(sessionCookieName, {
            httpOnly: true,
            sameSite: 'strict',
            secure: process.env.NODE_ENV === 'production'
        });
        res.redirect('/employee/login');
    });
});

app.get('/employee', requireEmployee, async function (req, res, next) {
    try {
        const [[gameCounts]] = await pool.query('SELECT COUNT(*) AS count FROM board_games');
        const [[eventCounts]] = await pool.query(`
            SELECT COUNT(*) AS count FROM scheduled_events
            WHERE status <> 'cancelled'
              AND (starts_at >= NOW() OR (ends_at IS NOT NULL AND ends_at >= NOW()))
        `);
        const [[bookingCounts]] = await pool.query(`
            SELECT COUNT(*) AS count FROM booking_requests WHERE status = 'pending'
        `);
        res.render('employee/dashboard', {
            pageTitle: 'Employee Portal | The Gaming Caravan',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            gameCount: gameCounts.count,
            eventCount: eventCounts.count,
            pendingBookingCount: bookingCounts.count
        });
    } catch (error) {
        next(error);
    }
});

app.post('/employee/community-events', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    const { event, error: validationError } = communityEventService.validateEvent(req.body);
    if (validationError) {
        res.status(400).render('employee/error', {
            pageTitle: 'Community event could not be created',
            message: validationError
        });
        return;
    }

    try {
        await communityEventService.createCommunityEvent(
            pool,
            event,
            Number(req.session.employee.id)
        );
        res.redirect('/employee/events?communityCreated=1#create-community-event');
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).render('employee/error', {
                pageTitle: 'Community event could not be created',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.get('/employee/games', requireEmployee, async function (req, res, next) {
    try {
        const games = await loadBoardGames();
        res.render('employee/games', {
            pageTitle: 'Manage Board Games | Employee Portal',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            games,
            genreOptions: GAME_GENRES,
            notice: req.query.saved === '1'
                ? 'Game details saved.'
                : req.query.deleted === '1'
                    ? 'Game removed from the catalogue.'
                    : null,
            warning: req.query.imageCleanupFailed === '1'
                ? 'The game was removed, but its image could not be deleted. Please contact support.'
                : null
        });
    } catch (error) {
        next(error);
    }
});

app.post('/employee/games', requireEmployee, handleGameImageUpload, verifyCsrfToken, async function (req, res, next) {
    const { game, error: validationError } = validateGameInput(req.body);
    if (validationError) {
        res.status(400).render('employee/error', {
            pageTitle: 'Invalid game details | Employee Portal',
            message: validationError
        });
        return;
    }
    if (!req.file) {
        res.status(400).render('employee/error', {
            pageTitle: 'Game image required | Employee Portal',
            message: 'Upload a JPEG, PNG, or WebP image for the game.'
        });
        return;
    }

    let imagePath;
    try {
        imagePath = await storeGameImage(req.file);
        await pool.execute(
            `INSERT INTO board_games (
                title, description, min_players, max_players, recommended_players,
                min_play_minutes, max_play_minutes, complexity_weight, genres_json,
                image_path, is_featured
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                game.title,
                game.description,
                game.minPlayers,
                game.maxPlayers,
                game.recommendedPlayers,
                game.minPlayMinutes,
                game.maxPlayMinutes,
                game.complexityWeight,
                JSON.stringify(game.genres),
                imagePath,
                game.isFeatured
            ]
        );
        res.redirect('/employee/games?saved=1');
    } catch (error) {
        if (imagePath) {
            try {
                await removeGameImage(imagePath);
            } catch (cleanupError) {
                console.error('Could not remove an unlinked game image:', cleanupError);
            }
        }
        if (error.code === 'INVALID_IMAGE_CONTENT') {
            res.status(400).render('employee/error', {
                pageTitle: 'Invalid game image | Employee Portal',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.post('/employee/games/:id', requireEmployee, handleGameImageUpload, verifyCsrfToken, async function (req, res, next) {
    const gameId = Number(req.params.id);
    const { game, error: validationError } = validateGameInput(req.body);

    if (!Number.isSafeInteger(gameId) || gameId < 1 || validationError) {
        res.status(400).render('employee/error', {
            pageTitle: 'Invalid game details | Employee Portal',
            message: validationError || 'The game could not be found.'
        });
        return;
    }

    let newImagePath;
    try {
        const [existingGames] = await pool.execute(
            'SELECT id, image_path FROM board_games WHERE id = ? AND is_active = TRUE',
            [gameId]
        );
        if (!existingGames.length) {
            res.status(404).render('employee/error', {
                pageTitle: 'Game not found | Employee Portal',
                message: 'That game could not be found.'
            });
            return;
        }

        const oldImagePath = existingGames[0].image_path;
        if (req.file) {
            newImagePath = await storeGameImage(req.file);
        } else if (!oldImagePath) {
            res.status(400).render('employee/error', {
                pageTitle: 'Game image required | Employee Portal',
                message: 'Upload a JPEG, PNG, or WebP image for this game.'
            });
            return;
        }

        await pool.execute(
            `UPDATE board_games
             SET title = ?, description = ?, min_players = ?, max_players = ?,
                 recommended_players = ?, min_play_minutes = ?, max_play_minutes = ?,
                 complexity_weight = ?, genres_json = ?, image_path = ?, is_featured = ?
             WHERE id = ? AND is_active = TRUE`,
            [
                game.title,
                game.description,
                game.minPlayers,
                game.maxPlayers,
                game.recommendedPlayers,
                game.minPlayMinutes,
                game.maxPlayMinutes,
                game.complexityWeight,
                JSON.stringify(game.genres),
                newImagePath || oldImagePath,
                game.isFeatured,
                gameId
            ]
        );
        if (newImagePath && oldImagePath) {
            try {
                await removeGameImage(oldImagePath);
            } catch (cleanupError) {
                console.error('Could not remove a replaced game image:', cleanupError);
            }
        }
        res.redirect('/employee/games?saved=1');
    } catch (error) {
        if (newImagePath) {
            try {
                await removeGameImage(newImagePath);
            } catch (cleanupError) {
                console.error('Could not remove an unlinked game image:', cleanupError);
            }
        }
        if (error.code === 'INVALID_IMAGE_CONTENT') {
            res.status(400).render('employee/error', {
                pageTitle: 'Invalid game image | Employee Portal',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.get('/employee/bookings', requireEmployee, async function (req, res, next) {
    try {
        const [games] = await pool.query('SELECT id, title FROM board_games');
        const gameTitles = new Map(games.map((game) => [Number(game.id), game.title]));
        const requests = await bookingService.getBookingRequests(pool);
        requests.forEach((request) => {
            request.event_date_display = new Intl.DateTimeFormat('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                timeZone: 'UTC'
            }).format(new Date(`${request.event_date}T00:00:00Z`));
            request.start_time_display = new Intl.DateTimeFormat('en-US', {
                hour: 'numeric',
                minute: '2-digit',
                timeZone: 'UTC'
            }).format(new Date(`2000-01-01T${request.start_time}:00Z`));
            request.requestedGames = request.gameIds
                .map((gameId) => gameTitles.get(Number(gameId)))
                .filter(Boolean)
                .join(', ');
            request.gamePreferenceDisplay = request.game_preference === 'surprise'
                ? 'Surprise me'
                : request.game_preference === 'combined'
                    ? 'Specific games and genres'
                    : request.game_preference === 'genres'
                        ? 'Genres'
                        : 'Specific games';
            request.isPending = request.status === 'pending';
        });
        res.render('employee/bookings', {
            pageTitle: 'Booking Requests | Employee Portal',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            requests,
            notice: req.query.updated === '1' ? 'Booking request updated.' : null
        });
    } catch (error) {
        next(error);
    }
});

app.post('/employee/bookings/:id/status', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    const requestId = Number(req.params.id);
    try {
        await bookingService.setBookingRequestStatus(pool, requestId, req.body.status);
        res.redirect('/employee/bookings?updated=1');
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).render('employee/error', {
                pageTitle: 'Booking request could not be updated',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.get('/employee/blackouts', requireEmployee, async function (req, res, next) {
    try {
        const blackouts = await bookingService.getBlackoutDates(pool);
        res.render('employee/blackouts', {
            pageTitle: 'Blocked Dates | Employee Portal',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            blackouts,
            today: bookingService.currentBusinessDate(),
            notice: req.query.updated === '1' ? 'Availability updated.' : null
        });
    } catch (error) {
        next(error);
    }
});

app.post('/employee/blackouts', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    const eventDate = typeof req.body.event_date === 'string' ? req.body.event_date : '';
    const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
    try {
        await bookingService.addBlackoutDate(
            pool,
            eventDate,
            note,
            Number(req.session.employee.id)
        );
        res.redirect('/employee/blackouts?updated=1');
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).render('employee/error', {
                pageTitle: 'Date could not be blocked',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.post('/employee/blackouts/:eventDate/remove', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    try {
        await bookingService.removeBlackoutDate(pool, req.params.eventDate);
        res.redirect('/employee/blackouts?updated=1');
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).render('employee/error', {
                pageTitle: 'Date could not be unblocked',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.post('/employee/games/:id/delete', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    const gameId = Number(req.params.id);
    if (!Number.isSafeInteger(gameId) || gameId < 1) {
        res.status(400).render('employee/error', {
            pageTitle: 'Invalid game | Employee Portal',
            message: 'The game could not be found.'
        });
        return;
    }

    try {
        const [games] = await pool.execute(
            'SELECT id, image_path FROM board_games WHERE id = ? AND is_active = TRUE',
            [gameId]
        );
        if (!games.length) {
            res.status(404).render('employee/error', {
                pageTitle: 'Game not found | Employee Portal',
                message: 'That game could not be found.'
            });
            return;
        }

        const [result] = await pool.execute(
            'UPDATE board_games SET is_active = FALSE, image_path = NULL WHERE id = ? AND is_active = TRUE',
            [gameId]
        );
        if (!result.affectedRows) {
            res.status(404).render('employee/error', {
                pageTitle: 'Game not found | Employee Portal',
                message: 'That game could not be found.'
            });
            return;
        }

        let imageCleanupFailed = false;
        if (games[0].image_path) {
            try {
                await removeGameImage(games[0].image_path);
            } catch (error) {
                console.error('Could not remove a deleted game image:', error);
                imageCleanupFailed = true;
            }
        }

        res.redirect(`/employee/games?deleted=1${imageCleanupFailed ? '&imageCleanupFailed=1' : ''}`);
    } catch (error) {
        next(error);
    }
});

app.get('/employee/events', requireEmployee, async function (req, res, next) {
    try {
        const [events] = await pool.query(`
            SELECT id, title, event_type, location, notes, status,
                   starts_at, ends_at, initial_deposit, deposit_paid,
                   final_price, payment_notes,
                   DATE_FORMAT(starts_at, '%a, %b %e, %Y at %l:%i %p') AS starts_at_display,
                   DATE_FORMAT(ends_at, '%a, %b %e, %Y at %l:%i %p') AS ends_at_display
            FROM scheduled_events
            WHERE status <> 'cancelled' AND event_type <> 'Community Event'
            ORDER BY starts_at
        `);
        const [communityEvents] = await pool.query(`
            SELECT community_events.id, community_events.capacity, community_events.description,
                   community_events.price_per_person, community_events.allow_threads,
                   scheduled_events.title, scheduled_events.location, scheduled_events.status AS schedule_status,
                   DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%dT%H:%i') AS starts_at_input,
                   DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%dT%H:%i') AS ends_at_input,
                   DATE_FORMAT(scheduled_events.starts_at, '%a, %b %e, %Y at %l:%i %p') AS starts_at_display,
                   DATE_FORMAT(scheduled_events.ends_at, '%a, %b %e, %Y at %l:%i %p') AS ends_at_display,
                   SUM(CASE WHEN community_event_signups.status = 'confirmed'
                            THEN community_event_signups.attendee_count ELSE 0 END) AS confirmed_count,
                   SUM(CASE WHEN community_event_signups.status = 'waitlist'
                            THEN community_event_signups.attendee_count ELSE 0 END) AS waitlist_count
            FROM community_events
            JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
            LEFT JOIN community_event_signups
                ON community_event_signups.community_event_id = community_events.id
            WHERE scheduled_events.status <> 'cancelled'
            GROUP BY community_events.id, community_events.capacity, community_events.description,
                     community_events.price_per_person, community_events.allow_threads, scheduled_events.title,
                     scheduled_events.location, scheduled_events.starts_at,
                     scheduled_events.ends_at
            ORDER BY scheduled_events.starts_at
        `);
        const signups = await communityEventService.getCommunityEventSignups(pool);
        const signupsByEvent = new Map();
        signups.forEach((signup) => {
            const eventSignups = signupsByEvent.get(Number(signup.community_event_id)) || [];
            eventSignups.push(signup);
            signupsByEvent.set(Number(signup.community_event_id), eventSignups);
        });
        communityEvents.forEach((event) => {
            event.confirmed_count = Number(event.confirmed_count || 0);
            event.waitlist_count = Number(event.waitlist_count || 0);
            event.entry_price_display = Number(event.price_per_person) === 0
                ? 'Free'
                : communityEventService.formatMoney(event.price_per_person);
            event.canEdit = event.schedule_status === 'confirmed' &&
                event.starts_at_input.replace('T', ' ') > communityEventService.currentBusinessDateTime();
            event.signups = (signupsByEvent.get(Number(event.id)) || []).map((signup) => ({
                ...signup,
                totalPriceDisplay: communityEventService.formatMoney(
                    communityEventService.calculateTotalPrice(
                        event.price_per_person,
                        signup.attendee_count
                    )
                )
            }));
        });
        const now = Date.now();
        const upcomingEvents = [];
        const completedEvents = [];
        const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

        events.forEach((event) => {
            const endTime = event.ends_at ? new Date(event.ends_at).getTime() : new Date(event.starts_at).getTime();
            event.initial_deposit_display = event.initial_deposit == null ? '' : money.format(Number(event.initial_deposit));
            event.final_price_display = event.final_price == null ? '' : money.format(Number(event.final_price));
            event.depositStatus = event.deposit_paid ? 'Paid' : 'Not yet paid';
            event.statusLabel = event.status === 'confirmed' ? 'Confirmed' : event.status;
            event.statusClass = event.status === 'confirmed' ? 'event-status-confirmed' : '';
            event.isCompleted = event.status === 'completed' || endTime < now;

            if (event.isCompleted) completedEvents.push(event);
            else upcomingEvents.push(event);
        });

        res.render('employee/events', {
            pageTitle: 'Private Scheduled Events | Employee Portal',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            upcomingEvents,
            completedEvents,
            communityEvents,
            notice: req.query.communityCreated === '1'
                ? 'Community event published.'
                : req.query.communityUpdated === '1'
                    ? 'Community event updated.'
                    : req.query.communityDeleted === '1'
                        ? 'Community event and its sign-ups were permanently deleted.'
                        : req.query.attendeesUpdated === '1'
                            ? 'Attendee sign-up removed and available seats reassigned.'
                            : req.query.updated === '1'
                                ? 'Event details updated.'
                                : null,
            communityEmailFailures: Number.isInteger(Number(req.query.emailFailures))
                ? Math.max(0, Number(req.query.emailFailures))
                : 0
        });
    } catch (error) {
        next(error);
    }
});

app.post('/employee/community-events/:id/update', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    const { event, error: validationError } = communityEventService.validateEvent(req.body);
    if (validationError) {
        res.status(400).render('employee/error', {
            pageTitle: 'Community event could not be updated',
            message: validationError
        });
        return;
    }

    try {
        const result = await communityEventService.updateCommunityEvent(
            pool,
            Number(req.params.id),
            event
        );
        const promotedIds = new Set(result.promotedSignups.map((signup) => Number(signup.id)));
        const outcomes = await Promise.allSettled(result.signupsToNotify.map((signup) =>
            sendCommunitySignupEmail(
                result.event,
                signup,
                promotedIds.has(Number(signup.id)) ? 'promoted' : 'updated'
            )));
        const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
        failures.forEach((outcome) => {
            console.error('Community event update notification failed:', outcome.reason);
        });
        res.redirect(`/employee/events?communityUpdated=1&emailFailures=${failures.length}#community-events`);
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).render('employee/error', {
                pageTitle: 'Community event could not be updated',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.post('/employee/community-events/:id/delete', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    try {
        const result = await communityEventService.deleteCommunityEvent(
            pool,
            Number(req.params.id)
        );
        const outcomes = await Promise.allSettled(result.cancellationRecipients.map((signup) =>
            sendCommunitySignupEmail(result.event, signup, 'cancelled')));
        const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
        failures.forEach((outcome) => {
            console.error('Community event cancellation notification failed:', outcome.reason);
        });
        res.redirect(`/employee/events?communityDeleted=1&emailFailures=${failures.length}#community-events`);
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).render('employee/error', {
                pageTitle: 'Community event could not be deleted',
                message: error.message
            });
            return;
        }
        next(error);
    }
});

app.post(
    '/employee/community-events/:eventId/signups/:signupId/remove',
    requireEmployee,
    verifyCsrfToken,
    async function (req, res, next) {
        try {
            const result = await communityEventService.removeCommunityEventSignup(
                pool,
                Number(req.params.eventId),
                Number(req.params.signupId)
            );
            const notifications = [
                sendCommunitySignupEmail(result.event, result.signup, 'removed'),
                ...result.promotedSignups.map((signup) =>
                    sendCommunitySignupEmail(result.event, signup, 'promoted'))
            ];
            const outcomes = await Promise.allSettled(notifications);
            const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
            failures.forEach((outcome) => {
                console.error('Community event attendee notification failed:', outcome.reason);
            });
            res.redirect(`/employee/events?attendeesUpdated=1&emailFailures=${failures.length}#community-events`);
        } catch (error) {
            if (error.statusCode) {
                res.status(error.statusCode).render('employee/error', {
                    pageTitle: 'Attendee sign-up could not be removed',
                    message: error.message
                });
                return;
            }
            next(error);
        }
    }
);

app.post('/employee/events/:id/update', requireEmployee, verifyCsrfToken, async function (req, res, next) {
    const eventId = Number(req.params.id);
    const initialDeposit = typeof req.body.initial_deposit === 'string' && req.body.initial_deposit !== ''
        ? Number(req.body.initial_deposit)
        : null;
    const finalPrice = typeof req.body.final_price === 'string' && req.body.final_price !== ''
        ? Number(req.body.final_price)
        : null;
    const paymentNotes = typeof req.body.payment_notes === 'string'
        ? req.body.payment_notes.trim().slice(0, 2000)
        : '';
    const depositPaid = req.body.deposit_paid === 'on';
    const action = req.body.action === 'complete' ? 'completed' : 'confirmed';

    if (!Number.isSafeInteger(eventId) || eventId < 1 ||
        (initialDeposit !== null && (!Number.isFinite(initialDeposit) || initialDeposit < 0)) ||
        (finalPrice !== null && (!Number.isFinite(finalPrice) || finalPrice < 0))) {
        res.status(400).render('employee/error', {
            pageTitle: 'Event could not be updated',
            message: 'Enter valid, non-negative deposit and final price amounts.'
        });
        return;
    }

    try {
        const [result] = await pool.execute(
            `UPDATE scheduled_events
             SET initial_deposit = ?, deposit_paid = ?, final_price = ?,
                 payment_notes = ?, status = CASE WHEN ? = 'completed' THEN 'completed' ELSE status END
             WHERE id = ?`,
            [initialDeposit, depositPaid, finalPrice, paymentNotes, action, eventId]
        );
        if (!result.affectedRows) {
            res.status(404).render('employee/error', {
                pageTitle: 'Event not found',
                message: 'That scheduled event could not be found.'
            });
            return;
        }
        res.redirect('/employee/events?updated=1');
    } catch (error) {
        next(error);
    }
});

app.use(function (req, res) {
    res.status(404).render('404', {
        pageTitle: 'Page Request Error'
    });
});

app.use(function (error, req, res, next) {
    console.error('Request failed:', error);
    if (res.headersSent) {
        next(error);
        return;
    }
    res.status(500).render('error', {
        pageTitle: 'Something went wrong',
        message: 'The request could not be completed. Please try again later.'
    });
});

function startServer() {
    databaseStartupStarted = true;
    const server = app.listen(port, function () {
        console.log('== Server is listening on port', port);
    });
    migrateLegacyGameImages().catch((error) => {
        console.error('Could not migrate legacy game images to persistent storage:', error);
    });
    initializeDatabase().then(() => {
        databaseReady = true;
        console.log('== Database initialization is complete');
    }).catch((error) => {
        console.error('Database initialization failed; application routes will remain unavailable.', error.message);
    });
    return server;
}

if (process.env.NODE_ENV !== 'test') {
    startServer();
}

module.exports = { app, startServer, migrateLegacyGameImages };
