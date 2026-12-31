const bookingService = require('./booking-service');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
        !Number.isInteger(capacity) || capacity < 1 || capacity > 1000) {
        return { error: 'Enter a title, valid event details, a future date and time, and capacity from 1 to 1,000.' };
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
            capacity
        }
    };
}

function validateSignup(body) {
    body = body || {};
    const name = typeof body.contact_name === 'string' ? body.contact_name.trim() : '';
    const email = typeof body.contact_email === 'string' ? body.contact_email.trim().toLowerCase() : '';
    if (!name || name.length > 160 || email.length > 254 || !EMAIL_PATTERN.test(email)) {
        return { error: 'Enter your name and a valid email address to sign up.' };
    }
    return { signup: { name, email } };
}

function asMinutes(dateTime) {
    const [date, time] = dateTime.split(' ');
    return { date, minutes: Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) };
}

function overlaps(startA, endA, startB, endB) {
    return startA < endB && endA > startB;
}

async function createCommunityEvent(pool, event, employeeId) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        await connection.execute(
            'INSERT IGNORE INTO booking_calendar_days (event_date) VALUES (?)',
            [event.eventDate]
        );
        await connection.execute(
            'SELECT event_date FROM booking_calendar_days WHERE event_date = ? FOR UPDATE',
            [event.eventDate]
        );

        const [bookings] = await connection.execute(
            `SELECT TIME_FORMAT(start_time, '%H:%i') AS start_time, duration_hours
             FROM booking_requests
             WHERE event_date = ? AND status IN ('pending', 'approved')`,
            [event.eventDate]
        );
        const bookingConflict = bookings.some((booking) => {
            const start = Number(booking.start_time.slice(0, 2)) * 60 +
                Number(booking.start_time.slice(3, 5));
            return overlaps(event.startMinutes, event.endMinutes, start, start + Number(booking.duration_hours) * 60);
        });
        if (bookingConflict) {
            throw eventError('EVENT_TIME_TAKEN', 'This time overlaps an existing booking request.', 409);
        }

        const [scheduledEvents] = await connection.execute(
            `SELECT DATE_FORMAT(starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                    DATE_FORMAT(ends_at, '%Y-%m-%d %H:%i') AS ends_at
             FROM scheduled_events
             WHERE starts_at < ? AND (ends_at IS NULL OR ends_at > ?)
               AND status NOT IN ('cancelled', 'declined')`,
            [event.endsAt, event.startsAt]
        );
        const scheduleConflict = scheduledEvents.some((scheduled) => {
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
        if (scheduleConflict) {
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
                (scheduled_event_id, description, capacity, created_by)
             VALUES (?, ?, ?, ?)`,
            [scheduledResult.insertId, event.description, event.capacity, employeeId]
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
    const [events] = await pool.query(`
        SELECT community_events.id, community_events.description, community_events.capacity,
               scheduled_events.title, scheduled_events.location,
               DATE_FORMAT(scheduled_events.starts_at, '%Y-%m-%d %H:%i') AS starts_at,
               DATE_FORMAT(scheduled_events.ends_at, '%Y-%m-%d %H:%i') AS ends_at,
               DATE_FORMAT(scheduled_events.starts_at, '%a, %b %e, %Y') AS date_display,
               DATE_FORMAT(scheduled_events.starts_at, '%l:%i %p') AS start_time_display,
               DATE_FORMAT(scheduled_events.ends_at, '%l:%i %p') AS end_time_display,
               SUM(community_event_signups.status = 'confirmed') AS confirmed_count,
               SUM(community_event_signups.status = 'waitlist') AS waitlist_count
        FROM community_events
        JOIN scheduled_events ON scheduled_events.id = community_events.scheduled_event_id
        LEFT JOIN community_event_signups
            ON community_event_signups.community_event_id = community_events.id
        WHERE scheduled_events.status = 'confirmed' AND scheduled_events.ends_at > ?
        GROUP BY community_events.id, community_events.description, community_events.capacity,
                 scheduled_events.title, scheduled_events.location, scheduled_events.starts_at,
                 scheduled_events.ends_at
        ORDER BY scheduled_events.starts_at
    `, [`${currentBusinessDateTime()}:00`]);
    return events.map((event) => ({
        ...event,
        confirmed_count: Number(event.confirmed_count || 0),
        waitlist_count: Number(event.waitlist_count || 0),
        spots_remaining: Math.max(0, Number(event.capacity) - Number(event.confirmed_count || 0))
    }));
}

async function getCommunityEventSignups(pool) {
    const [signups] = await pool.query(`
        SELECT community_event_signups.community_event_id, community_event_signups.contact_name,
               community_event_signups.contact_email, community_event_signups.status,
               DATE_FORMAT(community_event_signups.created_at, '%b %e, %Y at %l:%i %p') AS signed_up_display
        FROM community_event_signups
        ORDER BY community_event_signups.created_at
    `);
    return signups;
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
        const [existing] = await connection.execute(
            `SELECT id FROM community_event_signups
             WHERE community_event_id = ? AND contact_email = ?`,
            [eventId, signup.email]
        );
        if (existing.length) {
            throw eventError('ALREADY_SIGNED_UP', 'This email address is already signed up for that event.', 409);
        }
        const [[counts]] = await connection.execute(
            `SELECT COUNT(*) AS count FROM community_event_signups
             WHERE community_event_id = ? AND status = 'confirmed'`,
            [eventId]
        );
        const status = Number(counts.count) < Number(event.capacity) ? 'confirmed' : 'waitlist';
        await connection.execute(
            `INSERT INTO community_event_signups
                (community_event_id, contact_name, contact_email, status)
             VALUES (?, ?, ?, ?)`,
            [eventId, signup.name, signup.email, status]
        );
        await connection.commit();
        transactionStarted = false;
        return { event, signup: { ...signup, status } };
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
    createCommunityEvent,
    formatEmailDateTime,
    getCommunityEventSignups,
    getCommunityEvents,
    registerForCommunityEvent,
    validateEvent,
    validateSignup
};
