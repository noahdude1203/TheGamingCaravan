const bookingService = require('./booking-service');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AGE_BANDS = [
    ['under_13', 'Under 13'],
    ['13_to_17', '13–17'],
    ['18_plus', '18+']
];

function eventError(code, message, statusCode = 400) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    return error;
}

function currentBusinessDateTime(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: bookingService.BUSINESS_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

function minutesFromDateTime(value) {
    return Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
}

function validDateTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        return false;
    }
    return bookingService.isValidDate(value.slice(0, 10));
}

function validateEvent(body, now = new Date()) {
    body = body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const location = typeof body.location === 'string' ? body.location.trim() : '';
    const startsAt = typeof body.starts_at === 'string' ? body.starts_at : '';
    const endsAt = typeof body.ends_at === 'string' ? body.ends_at : '';
    const capacity = Number(body.capacity);
    const allowThreads = body.allow_threads === '1' ||
        body.allow_threads === 'on' ||
        body.allow_threads === true;
    const pricePerPersonInput = typeof body.price_per_person === 'string'
        ? body.price_per_person.trim()
        : '';
    const pricePerPerson = Number(pricePerPersonInput);
    const earliestDate = bookingService.currentBusinessDate(now);
    const startsAtDate = startsAt.slice(0, 10);
    const endsAtDate = endsAt.slice(0, 10);
    const startsAtLocal = startsAt.replace('T', ' ');
    const endsAtMinutes = validDateTime(endsAt) ? minutesFromDateTime(endsAt) : -1;
    const endsAtIsMidnightNextDay = endsAtMinutes === 0 &&
        endsAtDate === bookingService.addDays(startsAtDate, 1);

    if (!title || title.length > 160 ||
        description.length > 5000 ||
        location.length > 255 ||
        !validDateTime(startsAt) || startsAtDate < earliestDate ||
        !validDateTime(endsAt) ||
        !(endsAtDate === startsAtDate || endsAtIsMidnightNextDay) ||
        (endsAtDate === startsAtDate && endsAtMinutes <= minutesFromDateTime(startsAt)) ||
        startsAtLocal <= currentBusinessDateTime(now) ||
        !Number.isInteger(capacity) || capacity < 1 || capacity > 1000 ||
        !/^\d{1,6}(?:\.\d{1,2})?$/.test(pricePerPersonInput) ||
        !Number.isFinite(pricePerPerson) || pricePerPerson < 0 || pricePerPerson > 99999.99) {
        return { error: 'Enter a title, valid event details, a future date and time, capacity from 1 to 1,000, and a price per person from $0 to $99,999.99.' };
    }

    return {
        event: {
            title,
            description,
            location,
            startsAt: startsAt.replace('T', ' ') + ':00',
            endsAt: endsAt.replace('T', ' ') + ':00',
            eventDate: startsAtDate,
            startMinutes: minutesFromDateTime(startsAt),
            endMinutes: endsAtIsMidnightNextDay ? 24 * 60 : endsAtMinutes,
            capacity,
            pricePerPerson,
            allowThreads
        }
    };
}

function validateDiscussionPost(body, options = {}) {
    body = body || {};
    const displayName = typeof options.displayName === 'string'
        ? options.displayName.trim().replace(/\s+/g, ' ')
        : typeof body.display_name === 'string'
            ? body.display_name.trim().replace(/\s+/g, ' ')
            : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const postType = body.post_type;

    if (!displayName || displayName.length > 80) {
        return { error: 'Enter a display name of 80 characters or fewer.' };
    }
    if (!message || message.length > 1000) {
        return { error: 'Enter a message of 1,000 characters or fewer.' };
    }
    if (postType === 'message') {
        return { post: { postType, displayName, body: message } };
    }
    if (postType === 'reply') {
        const parentPostId = Number(body.parent_post_id);
        if (!Number.isSafeInteger(parentPostId) || parentPostId < 1) {
            return { error: 'Choose a valid player-finder thread to reply to.' };
        }
        return { post: { postType, displayName, body: message, parentPostId } };
    }
    if (postType === 'thread') {
        const lookingFor = typeof body.looking_for === 'string' ? body.looking_for : '';
        const gameMatch = /^game:(\d+)$/.exec(lookingFor);
        if (gameMatch) {
            const gameId = Number(gameMatch[1]);
            const availableGameIds = (options.gameIds || []).map(Number);
            if (!Number.isSafeInteger(gameId) || !availableGameIds.includes(gameId)) {
                return { error: 'Choose a game currently in the collection.' };
            }
            return { post: { postType, displayName, body: message, gameId } };
        }
        const genreMatch = /^genre:(.+)$/.exec(lookingFor);
        if (genreMatch && (options.genres || []).includes(genreMatch[1])) {
            return { post: { postType, displayName, body: message, genre: genreMatch[1] } };
        }
        return { error: 'Choose a game or genre for your player-finder thread.' };
    }
    return { error: 'Choose a valid discussion post type.' };
}

function validateSignup(body) {
    body = body || {};
    const email = typeof body.contact_email === 'string' ? body.contact_email.trim().toLowerCase() : '';
    const phone = typeof body.contact_phone === 'string' ? body.contact_phone.trim() : '';
    const phoneDigitCount = phone.replace(/\D/g, '').length;
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
        return { error: 'Enter a valid email address to sign up.' };
    }
    if ((body.contact_phone != null && typeof body.contact_phone !== 'string') ||
        phone.length > 32 ||
        (phone && (!/^\+?[0-9\s().-]+$/.test(phone) || phoneDigitCount < 7 || phoneDigitCount > 15))) {
        return { error: 'Enter a valid phone number or leave the phone field blank.' };
    }
    const names = Array.isArray(body.attendee_name)
        ? body.attendee_name
        : typeof body.attendee_name === 'string' ? [body.attendee_name] : [];
    const ageBandInputs = Array.isArray(body.attendee_age_range)
        ? body.attendee_age_range
        : typeof body.attendee_age_range === 'string' ? [body.attendee_age_range] : [];
    if (names.length < 1 || names.length > 1000 || names.length !== ageBandInputs.length) {
        return { error: 'Add at least one attendee and provide a name and age range for each person.' };
    }

    const ageRanges = {};
    for (const [key] of AGE_BANDS) {
        ageRanges[key] = 0;
    }
    const attendees = [];
    for (let index = 0; index < names.length; index += 1) {
        const name = typeof names[index] === 'string' ? names[index].trim() : '';
        const ageRange = ageBandInputs[index];
        if (!name || name.length > 160 || !AGE_BANDS.some(([key]) => key === ageRange)) {
            return { error: 'Enter a name and choose a valid age range for every attendee.' };
        }
        attendees.push({ name, ageRange });
        ageRanges[ageRange] += 1;
    }
    return {
        signup: {
            name: attendees[0].name,
            email,
            phone: phone || null,
            attendeeCount: attendees.length,
            ageRanges,
            attendees
        }
    };
}

function formatMoney(amount) {
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD'
    }).format(Number(amount));
}

function calculateTotalPrice(pricePerPerson, attendeeCount) {
    return Math.round(Number(pricePerPerson) * 100) * Number(attendeeCount) / 100;
}

function formatAgeRanges(ageRanges) {
    return AGE_BANDS
        .filter(([key]) => Number(ageRanges[key]) > 0)
        .map(([key, label]) => `${ageRanges[key]} ${label}`)
        .join(', ');
}

function formatAttendees(attendees) {
    return attendees.map((attendee) => {
        const ageBand = AGE_BANDS.find(([key]) => key === attendee.ageRange);
        return {
            name: attendee.name,
            ageRangeDisplay: ageBand ? ageBand[1] : 'Age range not recorded'
        };
    });
}

function parseAttendees(value) {
    if (!value) return [];
    const attendees = JSON.parse(value);
    if (!Array.isArray(attendees)) return [];
    return attendees.filter((attendee) =>
        attendee && typeof attendee.name === 'string' &&
        AGE_BANDS.some(([key]) => key === attendee.ageRange)
    );
}

function parseAgeRanges(value) {
    const ageRanges = value ? JSON.parse(value) : {};
    return Object.fromEntries(AGE_BANDS.map(([key]) => [key, Number(ageRanges[key] || 0)]));
}

function asMinutes(dateTime) {
    const [date, time] = dateTime.split(' ');
    return { date, minutes: Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) };
}

function overlaps(startA, endA, startB, endB) {
    return startA < endB && endA > startB;
}

async function lockBookingDates(connection, dates) {
    for (const eventDate of [...new Set(dates)].sort()) {
        await connection.execute(
            'INSERT IGNORE INTO booking_calendar_days (event_date) VALUES (?)',
            [eventDate]
        );
        await connection.execute(
            'SELECT event_date FROM booking_calendar_days WHERE event_date = ? FOR UPDATE',
            [eventDate]
        );
    }
}

async function findBookingConflict(connection, event) {
    const [bookings] = await connection.execute(
        `SELECT TIME_FORMAT(start_time, '%H:%i') AS start_time, duration_hours
         FROM booking_requests
         WHERE event_date = ? AND status IN ('pending', 'approved')`,
        [event.eventDate]
    );
    return bookings.some((booking) => {
        const start = Number(booking.start_time.slice(0, 2)) * 60 +
            Number(booking.start_time.slice(3, 5));
        return overlaps(event.startMinutes, event.endMinutes, start, start + Number(booking.duration_hours) * 60);
    });
}

async function findScheduledEventConflict(connection, event, excludedEventId) {
    const exclusion = excludedEventId ? ' AND id <> ?' : '';
    const values = excludedEventId
        ? [event.endsAt, event.startsAt, excludedEventId]
        : [event.endsAt, event.startsAt];
    const [scheduledEvents] = await connection.execute(
        `SELECT DATE_FORMAT(starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                DATE_FORMAT(ends_at, '%Y-%m-%d %H:%i') AS ends_at
         FROM scheduled_events
         WHERE starts_at < ? AND (ends_at IS NULL OR ends_at > ?)
           AND status NOT IN ('cancelled', 'declined')${exclusion}`,
        values
    );
    return scheduledEvents.some((scheduled) => {
        const start = asMinutes(scheduled.starts_at);
        const end = scheduled.ends_at
            ? asMinutes(scheduled.ends_at)
            : { date: start.date, minutes: 24 * 60 };
        const startsBeforeEventEnds = start.date < event.eventDate ||
            (start.date === event.eventDate && start.minutes < event.endMinutes);
        const endsAfterEventStarts = end.date > event.eventDate ||
            (end.date === event.eventDate && end.minutes > event.startMinutes);
        return startsBeforeEventEnds && endsAfterEventStarts;
    });
}

async function createCommunityEvent(pool, event, employeeId) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        await lockBookingDates(connection, [event.eventDate]);
        if (await findBookingConflict(connection, event)) {
            throw eventError('EVENT_TIME_TAKEN', 'This time overlaps an existing booking request.', 409);
        }
        if (await findScheduledEventConflict(connection, event)) {
            throw eventError('EVENT_TIME_TAKEN', 'This time overlaps another scheduled event.', 409);
        }

        const [scheduledResult] = await connection.execute(
            `INSERT INTO scheduled_events
                (title, event_type, starts_at, ends_at, location, notes, status)
             VALUES (?, 'Community Event', ?, ?, ?, ?, 'confirmed')`,
            [event.title, event.startsAt, event.endsAt, event.location, event.description]
        );
        const [result] = await connection.execute(
            `INSERT INTO community_events
                (scheduled_event_id, description, capacity, price_per_person, allow_threads, created_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                scheduledResult.insertId,
                event.description,
                event.capacity,
                event.pricePerPerson,
                event.allowThreads,
                employeeId
            ]
        );
        await connection.commit();
        transactionStarted = false;
        return result.insertId;
    } catch (error) {
        if (transactionStarted) {
            await connection.rollback();
        }
        throw error;
    } finally {
        connection.release();
    }
}

async function getCommunityEvents(pool) {
    const currentTime = `${currentBusinessDateTime()}:00`;
    const [events] = await pool.query(`
        SELECT community_events.id, community_events.description, community_events.capacity,
               community_events.price_per_person, community_events.allow_threads,
               scheduled_events.title, scheduled_events.location,
               DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%d %H:%i') AS starts_at,
               DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%d %H:%i') AS ends_at,
               DATE_FORMAT(scheduled_events.starts_at, '%a, %b %e, %Y') AS date_display,
               DATE_FORMAT(scheduled_events.starts_at, '%l:%i %p') AS start_time_display,
               DATE_FORMAT(scheduled_events.ends_at, '%l:%i %p') AS end_time_display,
               SUM(CASE WHEN community_event_signups.status = 'confirmed'
                        THEN community_event_signups.attendee_count ELSE 0 END) AS confirmed_count,
               SUM(CASE WHEN community_event_signups.status = 'waitlist'
                        THEN community_event_signups.attendee_count ELSE 0 END) AS waitlist_count
        FROM community_events
        JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
        LEFT JOIN community_event_signups
            ON community_event_signups.community_event_id = community_events.id
        WHERE scheduled_events.status = 'confirmed' AND scheduled_events.ends_at > ?
        GROUP BY community_events.id, community_events.description, community_events.capacity,
                 community_events.price_per_person, community_events.allow_threads, scheduled_events.title,
                 scheduled_events.location, scheduled_events.starts_at,
                 scheduled_events.ends_at
        ORDER BY scheduled_events.starts_at
    `, [currentTime]);
    return events.map((event) => ({
        ...event,
        confirmed_count: Number(event.confirmed_count || 0),
        waitlist_count: Number(event.waitlist_count || 0),
        is_started: event.starts_at <= currentTime.slice(0, 16),
        spots_remaining: Math.max(0, Number(event.capacity) - Number(event.confirmed_count || 0)),
        entry_price_display: Number(event.price_per_person) === 0
            ? 'Free'
            : formatMoney(event.price_per_person)
    }));
}

async function getCommunityEventDiscussion(pool, eventId) {
    const [rows] = await pool.query(`
        SELECT post.id, post.parent_post_id, post.post_type, post.display_name, post.body,
               post.genre, board_games.title AS game_title,
               DATE_FORMAT(post.created_at, '%b %e, %Y at %l:%i %p') AS created_at_display
        FROM community_event_discussion_posts AS post
        LEFT JOIN board_games ON board_games.id = post.game_id
        WHERE post.community_event_id = ?
        ORDER BY post.created_at DESC, post.id DESC
        LIMIT 251
    `, [eventId]);
    const hasOlderPosts = rows.length > 250;
    const orderedPosts = rows.slice(0, 250).reverse().map((post) => ({
        ...post,
        replies: [],
        lookingForDisplay: post.game_title
            ? `Looking for players for ${post.game_title}`
            : post.genre
                ? `Looking for players for ${post.genre}`
                : null
    }));
    const postsById = new Map(orderedPosts.map((post) => [String(post.id), post]));
    const messages = [];
    const threads = [];
    orderedPosts.forEach((post) => {
        if (post.parent_post_id != null) {
            const parent = postsById.get(String(post.parent_post_id));
            if (parent && parent.post_type === 'thread') parent.replies.push(post);
        } else if (post.post_type === 'thread') {
            threads.push(post);
        } else if (post.post_type === 'message') {
            messages.push(post);
        }
    });
    return { messages, threads, hasOlderPosts };
}

async function getCommunityEventSignups(pool) {
    const [signups] = await pool.query(`
        SELECT community_event_signups.id, community_event_signups.community_event_id,
               community_event_signups.contact_name, community_event_signups.contact_email,
               community_event_signups.contact_phone,
               community_event_signups.attendee_count, community_event_signups.age_ranges_json,
               community_event_signups.attendees_json,
               community_event_signups.status,
               DATE_FORMAT(community_event_signups.created_at, '%b %e, %Y at %l:%i %p') AS signed_up_display
        FROM community_event_signups
        ORDER BY community_event_signups.created_at, community_event_signups.id
    `);
    return signups.map((signup) => {
        signup.ageRanges = parseAgeRanges(signup.age_ranges_json);
        signup.ageRangeDisplay = formatAgeRanges(signup.ageRanges);
        signup.attendees = parseAttendees(signup.attendees_json);
        signup.attendeeDisplay = formatAttendees(signup.attendees);
        return signup;
    });
}

async function registerForCommunityEvent(pool, eventId, signup) {
    if (!Number.isSafeInteger(eventId) || eventId < 1) {
        throw eventError('INVALID_EVENT', 'Choose a valid event.', 400);
    }
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [events] = await connection.execute(
            `SELECT community_events.id, community_events.description, community_events.capacity,
                    community_events.price_per_person,
                    scheduled_events.title, scheduled_events.location,
                    DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                    DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%d %H:%i') AS ends_at
             FROM community_events
             JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
             WHERE community_events.id = ? AND scheduled_events.status = 'confirmed'
               AND scheduled_events.ends_at > ?
             FOR UPDATE`,
            [eventId, `${currentBusinessDateTime()}:00`]
        );
        const event = events[0];
        if (!event) {
            throw eventError('EVENT_NOT_FOUND', 'That event is no longer open for sign-ups.', 404);
        }
        if (signup.attendeeCount > Number(event.capacity)) {
            throw eventError(
                'PARTY_EXCEEDS_CAPACITY',
                `Your party can include no more than ${event.capacity} attendees for this event.`,
                400
            );
        }
        const [existing] = await connection.execute(
            `SELECT id, status FROM community_event_signups
             WHERE community_event_id = ? AND contact_email = ?`,
            [eventId, signup.email]
        );
        if (existing.length && existing[0].status !== 'removed') {
            throw eventError('ALREADY_SIGNED_UP', 'This email address is already signed up for that event.', 409);
        }
        const [[counts]] = await connection.execute(
            `SELECT COALESCE(SUM(attendee_count), 0) AS count FROM community_event_signups
             WHERE community_event_id = ? AND status = 'confirmed'`,
            [eventId]
        );
        const status = Number(counts.count) + signup.attendeeCount <= Number(event.capacity)
            ? 'confirmed'
            : 'waitlist';
        if (existing.length) {
            await connection.execute(
                `UPDATE community_event_signups
                 SET contact_name = ?, contact_phone = ?, attendee_count = ?,
                     age_ranges_json = ?, attendees_json = ?, status = ?
                 WHERE id = ?`,
                [
                    signup.name,
                    signup.phone || null,
                    signup.attendeeCount,
                    JSON.stringify(signup.ageRanges),
                    JSON.stringify(signup.attendees),
                    status,
                    existing[0].id
                ]
            );
        } else {
            await connection.execute(
                `INSERT INTO community_event_signups
                    (community_event_id, contact_name, contact_email, contact_phone,
                     attendee_count, age_ranges_json, attendees_json, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    eventId,
                    signup.name,
                    signup.email,
                    signup.phone || null,
                    signup.attendeeCount,
                    JSON.stringify(signup.ageRanges),
                    JSON.stringify(signup.attendees),
                    status
                ]
            );
        }
        await connection.commit();
        transactionStarted = false;
        const totalPrice = calculateTotalPrice(event.price_per_person, signup.attendeeCount);
        return {
            event,
            signup: {
                ...signup,
                status,
                ageRangeDisplay: formatAgeRanges(signup.ageRanges),
                attendeeDisplay: formatAttendees(signup.attendees),
                totalPrice,
                totalPriceDisplay: formatMoney(totalPrice)
            }
        };
    } catch (error) {
        if (transactionStarted) {
            await connection.rollback();
        }
        if (error.code === 'ER_DUP_ENTRY') {
            throw eventError('ALREADY_SIGNED_UP', 'This email address is already signed up for that event.', 409);
        }
        throw error;
    } finally {
        connection.release();
    }
}

function decorateSignup(signup, event) {
    const attendeeCount = Number(signup.attendee_count);
    const ageRanges = parseAgeRanges(signup.age_ranges_json);
    const attendees = parseAttendees(signup.attendees_json);
    const totalPrice = calculateTotalPrice(event.price_per_person, attendeeCount);
    return {
        ...signup,
        name: signup.contact_name,
        email: signup.contact_email,
        attendeeCount,
        ageRanges,
        attendees,
        attendeeDisplay: formatAttendees(attendees),
        ageRangeDisplay: formatAgeRanges(ageRanges),
        totalPrice,
        totalPriceDisplay: formatMoney(totalPrice)
    };
}

async function promoteWaitlist(connection, eventId, event) {
    if (event.starts_at <= `${currentBusinessDateTime()}:00`) {
        return [];
    }
    const [[confirmed]] = await connection.execute(
        `SELECT COALESCE(SUM(attendee_count), 0) AS count
         FROM community_event_signups
         WHERE community_event_id = ? AND status = 'confirmed'`,
        [eventId]
    );
    let availableSpots = Number(event.capacity) - Number(confirmed.count);
    const [waitlist] = await connection.execute(
        `SELECT id, contact_name, contact_email, contact_phone, attendee_count, age_ranges_json, attendees_json
         FROM community_event_signups
         WHERE community_event_id = ? AND status = 'waitlist'
         ORDER BY created_at, id
         FOR UPDATE`,
        [eventId]
    );
    const promotedSignups = [];
    for (const waitingSignup of waitlist) {
        const attendeeCount = Number(waitingSignup.attendee_count);
        if (attendeeCount > availableSpots) continue;
        await connection.execute(
            `UPDATE community_event_signups SET status = 'confirmed'
             WHERE id = ? AND status = 'waitlist'`,
            [waitingSignup.id]
        );
        promotedSignups.push(decorateSignup({
            ...waitingSignup,
            status: 'confirmed'
        }, event));
        availableSpots -= attendeeCount;
    }
    return promotedSignups;
}

async function getActiveSignups(connection, eventId, event) {
    const [signups] = await connection.execute(
        `SELECT id, contact_name, contact_email, contact_phone, attendee_count, age_ranges_json, attendees_json, status
         FROM community_event_signups
         WHERE community_event_id = ? AND status IN ('confirmed', 'waitlist')
         ORDER BY created_at, id`,
        [eventId]
    );
    return signups.map((signup) => decorateSignup(signup, event));
}

async function updateCommunityEvent(pool, eventId, event) {
    if (!Number.isSafeInteger(eventId) || eventId < 1) {
        throw eventError('INVALID_EVENT', 'Choose a valid community event.', 400);
    }
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [events] = await connection.execute(
            `SELECT community_events.id, community_events.description, community_events.capacity,
                    community_events.price_per_person, community_events.allow_threads,
                    scheduled_events.id AS scheduled_event_id,
                    scheduled_events.status AS scheduled_status, scheduled_events.title,
                    scheduled_events.location,
                    DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                    DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%d %H:%i') AS ends_at
             FROM community_events
             JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
             WHERE community_events.id = ?
             FOR UPDATE`,
            [eventId]
        );
        const current = events[0];
        if (!current || current.scheduled_status !== 'confirmed') {
            throw eventError('EVENT_NOT_FOUND', 'That active community event could not be found.', 404);
        }

        const currentStartDate = current.starts_at.slice(0, 10);
        await lockBookingDates(connection, [currentStartDate, event.eventDate]);
        if (await findBookingConflict(connection, event)) {
            throw eventError('EVENT_TIME_TAKEN', 'This time overlaps an existing booking request.', 409);
        }
        if (await findScheduledEventConflict(connection, event, Number(current.scheduled_event_id))) {
            throw eventError('EVENT_TIME_TAKEN', 'This time overlaps another scheduled event.', 409);
        }

        const [[confirmed]] = await connection.execute(
            `SELECT COALESCE(SUM(attendee_count), 0) AS count
             FROM community_event_signups
             WHERE community_event_id = ? AND status = 'confirmed'`,
            [eventId]
        );
        if (event.capacity < Number(confirmed.count)) {
            throw eventError(
                'CAPACITY_BELOW_ATTENDANCE',
                `Capacity cannot be lower than the ${confirmed.count} attendees already confirmed.`,
                409
            );
        }

        const updated = {
            ...current,
            title: event.title,
            description: event.description,
            location: event.location,
            starts_at: event.startsAt.slice(0, 16),
            ends_at: event.endsAt.slice(0, 16),
            capacity: event.capacity,
            price_per_person: event.pricePerPerson,
            allow_threads: event.allowThreads
        };
        const changed = current.title !== updated.title ||
            current.description !== updated.description ||
            current.location !== updated.location ||
            current.starts_at !== updated.starts_at ||
            current.ends_at !== updated.ends_at ||
            Number(current.capacity) !== updated.capacity ||
            Math.round(Number(current.price_per_person) * 100) !== Math.round(updated.price_per_person * 100);

        await connection.execute(
            `UPDATE scheduled_events
             SET title = ?, starts_at = ?, ends_at = ?, location = ?, notes = ?
             WHERE id = ?`,
            [event.title, event.startsAt, event.endsAt, event.location, event.description, current.scheduled_event_id]
        );
        await connection.execute(
            `UPDATE community_events
             SET description = ?, capacity = ?, price_per_person = ?, allow_threads = ?
             WHERE id = ?`,
            [event.description, event.capacity, event.pricePerPerson, event.allowThreads, eventId]
        );

        const activeEvent = {
            ...updated,
            starts_at: updated.starts_at,
            ends_at: updated.ends_at
        };
        const promotedSignups = changed
            ? await promoteWaitlist(connection, eventId, activeEvent)
            : [];
        const signupsToNotify = changed
            ? await getActiveSignups(connection, eventId, activeEvent)
            : [];
        await connection.commit();
        transactionStarted = false;
        return { event: activeEvent, signupsToNotify, promotedSignups };
    } catch (error) {
        if (transactionStarted) {
            await connection.rollback();
        }
        throw error;
    } finally {
        connection.release();
    }
}

async function createCommunityEventDiscussionPost(pool, eventId, post) {
    if (!Number.isSafeInteger(eventId) || eventId < 1) {
        throw eventError('INVALID_EVENT', 'Choose a valid event.', 400);
    }
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [events] = await connection.execute(
            `SELECT community_events.id, community_events.allow_threads
             FROM community_events
             JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
             WHERE community_events.id = ? AND scheduled_events.status = 'confirmed'
               AND scheduled_events.starts_at > ?
             FOR UPDATE`,
            [eventId, `${currentBusinessDateTime()}:00`]
        );
        const event = events[0];
        if (!event) {
            throw eventError('EVENT_NOT_FOUND', 'That event is no longer open for discussion.', 404);
        }
        if (post.postType !== 'message' && !event.allow_threads) {
            throw eventError('THREADS_DISABLED', 'Player-finder threads are disabled for this event.', 409);
        }

        let parentPostId = null;
        if (post.postType === 'reply') {
            const [parents] = await connection.execute(
                `SELECT id, post_type
                 FROM community_event_discussion_posts
                 WHERE id = ? AND community_event_id = ?
                 FOR UPDATE`,
                [post.parentPostId, eventId]
            );
            if (!parents[0] || parents[0].post_type !== 'thread') {
                throw eventError('THREAD_NOT_FOUND', 'That player-finder thread could not be found.', 404);
            }
            parentPostId = post.parentPostId;
        }
        if (post.gameId) {
            const [games] = await connection.execute(
                'SELECT id FROM board_games WHERE id = ? AND is_active = TRUE',
                [post.gameId]
            );
            if (!games.length) {
                throw eventError('GAME_NOT_FOUND', 'That game is no longer in the collection.', 400);
            }
        }

        const [result] = await connection.execute(
            `INSERT INTO community_event_discussion_posts
                (community_event_id, parent_post_id, post_type, display_name, body, game_id, genre)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                eventId,
                parentPostId,
                post.postType,
                post.displayName,
                post.body,
                post.gameId || null,
                post.genre || null
            ]
        );
        await connection.commit();
        transactionStarted = false;
        return result.insertId;
    } catch (error) {
        if (transactionStarted) await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function deleteCommunityEvent(pool, eventId) {
    if (!Number.isSafeInteger(eventId) || eventId < 1) {
        throw eventError('INVALID_EVENT', 'Choose a valid community event.', 400);
    }
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [events] = await connection.execute(
            `SELECT community_events.id, community_events.description, community_events.capacity,
                    community_events.price_per_person, scheduled_events.id AS scheduled_event_id,
                    scheduled_events.status AS scheduled_status, scheduled_events.title,
                    scheduled_events.location,
                    DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                    DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%d %H:%i') AS ends_at
             FROM community_events
             JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
             WHERE community_events.id = ?
             FOR UPDATE`,
            [eventId]
        );
        const event = events[0];
        if (!event || event.scheduled_status === 'cancelled') {
            throw eventError('EVENT_NOT_FOUND', 'That community event could not be found.', 404);
        }
        await lockBookingDates(connection, [event.starts_at.slice(0, 10)]);
        const cancellationRecipients = event.ends_at > `${currentBusinessDateTime()}:00`
            ? await getActiveSignups(connection, eventId, event)
            : [];
        await connection.execute(
            'DELETE FROM community_event_signups WHERE community_event_id = ?',
            [eventId]
        );
        await connection.execute('DELETE FROM community_events WHERE id = ?', [eventId]);
        await connection.execute(
            'DELETE FROM scheduled_events WHERE id = ?',
            [event.scheduled_event_id]
        );
        await connection.commit();
        transactionStarted = false;
        return { event, cancellationRecipients };
    } catch (error) {
        if (transactionStarted) {
            await connection.rollback();
        }
        throw error;
    } finally {
        connection.release();
    }
}

async function removeCommunityEventSignup(pool, eventId, signupId) {
    if (!Number.isSafeInteger(eventId) || eventId < 1 ||
        !Number.isSafeInteger(signupId) || signupId < 1) {
        throw eventError('INVALID_SIGNUP', 'Choose a valid event sign-up.', 400);
    }

    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [events] = await connection.execute(
            `SELECT community_events.id, community_events.description, community_events.capacity,
                    community_events.price_per_person, scheduled_events.title, scheduled_events.location,
                    DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                    DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%d %H:%i') AS ends_at
             FROM community_events
             JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
             WHERE community_events.id = ? AND scheduled_events.status <> 'cancelled'
             FOR UPDATE`,
            [eventId]
        );
        const event = events[0];
        if (!event) {
            throw eventError('EVENT_NOT_FOUND', 'That community event could not be found.', 404);
        }

        const [signups] = await connection.execute(
            `SELECT id, contact_name, contact_email, contact_phone, attendee_count, age_ranges_json, attendees_json, status
             FROM community_event_signups
             WHERE id = ? AND community_event_id = ?
             FOR UPDATE`,
            [signupId, eventId]
        );
        const signup = signups[0];
        if (!signup || signup.status === 'removed') {
            throw eventError('SIGNUP_NOT_FOUND', 'That active attendee sign-up could not be found.', 404);
        }
        const removedSignup = decorateSignup(signup, event);
        removedSignup.status = 'removed';
        await connection.execute(
            `UPDATE community_event_signups SET status = 'removed'
             WHERE id = ? AND status <> 'removed'`,
            [signupId]
        );
        const promotedSignups = await promoteWaitlist(connection, eventId, event);
        await connection.commit();
        transactionStarted = false;
        return { event, signup: removedSignup, promotedSignups };
    } catch (error) {
        if (transactionStarted) {
            await connection.rollback();
        }
        throw error;
    } finally {
        connection.release();
    }
}

function formatEmailDateTime(value) {
    const [date, time] = value.split(' ');
    const dateDisplay = new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC'
    }).format(new Date(`${date}T00:00:00Z`));
    const timeDisplay = new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'UTC'
    }).format(new Date(`2000-01-01T${time}:00Z`));
    return `${dateDisplay} at ${timeDisplay} Pacific Time`;
}

module.exports = {
    currentBusinessDateTime,
    calculateTotalPrice,
    createCommunityEvent,
    createCommunityEventDiscussionPost,
    deleteCommunityEvent,
    formatEmailDateTime,
    formatMoney,
    getCommunityEventDiscussion,
    getCommunityEventSignups,
    getCommunityEvents,
    removeCommunityEventSignup,
    registerForCommunityEvent,
    updateCommunityEvent,
    validateDiscussionPost,
    validateEvent,
    validateSignup
};
