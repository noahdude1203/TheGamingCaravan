require('dotenv').config();

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const express = require('express');
const expresshbs = require('express-handlebars');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const fs = require('fs').promises;
const multer = require('multer');
const path = require('path');
const EmployeeSessionStore = require('./employee-session-store');
const { pool, initializeDatabase } = require('./db');

const app = express();
const port = process.env.PORT || 4005;
const sessionCookieName = 'tgc.employee.sid';
const sessionSecret = process.env.SESSION_SECRET;
const gameImageDirectory = path.join(__dirname, 'public', 'uploads', 'games');
const gameImageUrlPrefix = '/uploads/games/';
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

if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
}

app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");
    next();
});

app.engine('handlebars', expresshbs.engine({
    defaultLayout: 'main',
    layoutsDir: path.join(__dirname, 'views', 'layouts'),
    helpers: {
        includes(values, value) {
            return Array.isArray(values) && values.includes(value);
        }
    }
}));

app.set('view engine', 'handlebars');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));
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

const dummyPasswordHash = bcrypt.hashSync('not-a-real-employee-password', 12);
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false
});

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
        res.status(403).render('employee/error', {
            pageTitle: 'Request could not be verified | Employee Portal',
            message: 'This form expired or could not be verified. Return to the employee portal and try again.'
        });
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

function renderLogin(req, res, status, error) {
    res.status(status).render('employee/login', {
        pageTitle: 'Employee Login | The Gaming Caravan',
        csrfToken: createCsrfToken(req),
        error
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
        ORDER BY is_featured DESC, title
    `);
    return games.map((game) => {
        const players = formatRange(game.min_players, game.max_players, 'players');
        const recommendedPlayers = game.recommended_players
            ? `; best with ${game.recommended_players}`
            : '';
        return {
            ...game,
            genres: parseStoredGenres(game.genres_json),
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

async function removeGameImage(imagePath) {
    if (typeof imagePath !== 'string' || !imagePath.startsWith(gameImageUrlPrefix)) {
        return;
    }

    try {
        await fs.unlink(path.join(gameImageDirectory, path.basename(imagePath)));
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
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
    res.status(200).render('home', {
        pageTitle: 'The Gaming Caravan: Home'
    });
});

app.get('/about', function (req, res) {
    res.status(200).render('about', {
        pageTitle: 'About | The Gaming Caravan'
    });
});

app.get('/gallery', async function (req, res, next) {
    try {
        const games = await loadBoardGames();
        res.status(200).render('gallery', {
            pageTitle: 'Gallery | The Gaming Caravan',
            games
        });
    } catch (error) {
        next(error);
    }
});

app.get('/contact', function (req, res) {
    res.status(200).render('contact', {
        pageTitle: 'Contact | The Gaming Caravan'
    });
});

app.get(['/book', '/booking'], function (req, res) {
    res.status(200).render('booking', {
        pageTitle: 'Book with Us | The Gaming Caravan'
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
        res.render('employee/dashboard', {
            pageTitle: 'Employee Portal | The Gaming Caravan',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            gameCount: gameCounts.count,
            eventCount: eventCounts.count
        });
    } catch (error) {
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
            notice: req.query.saved === '1' ? 'Game details saved.' : null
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
            'SELECT id, image_path FROM board_games WHERE id = ?',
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
             WHERE id = ?`,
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

app.get('/employee/events', requireEmployee, async function (req, res, next) {
    try {
        const [events] = await pool.query(`
            SELECT id, title, event_type, location, notes, status,
                   DATE_FORMAT(starts_at, '%a, %b %e, %Y at %l:%i %p') AS starts_at_display,
                   DATE_FORMAT(ends_at, '%a, %b %e, %Y at %l:%i %p') AS ends_at_display
            FROM scheduled_events
            ORDER BY starts_at
        `);
        res.render('employee/events', {
            pageTitle: 'Private Scheduled Events | Employee Portal',
            employee: req.session.employee,
            csrfToken: createCsrfToken(req),
            events
        });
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
    res.status(500).render('employee/error', {
        pageTitle: 'Something went wrong',
        message: 'The request could not be completed. Please try again later.'
    });
});

async function startServer() {
    await initializeDatabase();
    app.listen(port, function () {
        console.log('== Server is listening on port', port);
    });
}

if (require.main === module) {
    startServer().catch((error) => {
        console.error('The server could not start. Check DATABASE_URL and database availability.', error.message);
        process.exitCode = 1;
    });
}

module.exports = { app, startServer };
