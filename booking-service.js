const BUSINESS_TIME_ZONE = 'America/Los_Angeles';
const BOOKING_FIRST_DATE = '2027-01-18';
const SHORT_NOTICE_WINDOW_DAYS = 14;
const EARLIEST_START_MINUTES = 10 * 60;
const LATEST_END_MINUTES = 24 * 60;
const START_INTERVAL_MINUTES = 30;
const MINIMUM_DURATION_HOURS = 3;
const MAXIMUM_DURATION_HOURS = 14;

function formatDate(year, month, day) {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function isValidDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day;
}

function addDays(dateString, days) {
    const [year, month, day] = dateString.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return formatDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function currentBusinessDate(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: BUSINESS_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function getEarliestBookableDate(now = new Date()) {
    const nextDate = addDays(currentBusinessDate(now), 1);
    return nextDate > BOOKING_FIRST_DATE ? nextDate : BOOKING_FIRST_DATE;
}

function getShortNoticeEndDate(now = new Date()) {
    return addDays(currentBusinessDate(now), SHORT_NOTICE_WINDOW_DAYS);
}

function getMonthRange(month) {
    if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month)) {
        return null;
    }
    const [year, monthNumber] = month.split('-').map(Number);
    if (monthNumber < 1 || monthNumber > 12) {
        return null;
    }
    const startDate = `${month}-01`;
    const nextMonth = monthNumber === 12
        ? `${year + 1}-01-01`
        : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
    return { startDate, nextMonth };
}

function dateWeekday(dateString) {
    const [year, month, day] = dateString.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function timeToMinutes(value) {
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        return null;
    }
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
}

function minutesToTime(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function normalizeList(value) {
    return [...new Set(typeof value === 'string' ? [value] : Array.isArray(value) ? value : [])];
}

function validateBooking(body, genreOptions, now = new Date()) {
    body = body || {};
    const contactName = typeof body.contact_name === 'string' ? body.contact_name.trim() : '';
    const contactEmail = typeof body.contact_email === 'string' ? body.contact_email.trim().toLowerCase() : '';
    const contactPhone = typeof body.contact_phone === 'string' ? body.contact_phone.trim() : '';
    const venue = typeof body.venue === 'string' ? body.venue.trim() : '';
    const eventDate = typeof body.event_date === 'string' ? body.event_date : '';
    const startTime = typeof body.start_time === 'string' ? body.start_time : '';
    const durationHours = Number(body.duration_hours);
    const guestCount = Number(body.guest_count);
    const foodRequested = body.food_requested === 'on';
    const foodDetails = typeof body.food_details === 'string' ? body.food_details.trim() : '';
    const additionalDetails = typeof body.additional_details === 'string'
        ? body.additional_details.trim()
        : '';
    const gameIds = [...new Set(normalizeList(body.game_ids).map(Number))];
    const genres = normalizeList(body.genres);
    const earliestDate = getEarliestBookableDate(now);
    const shortNoticeEndDate = getShortNoticeEndDate(now);
    const startMinutes = timeToMinutes(startTime);

    if (!contactName || contactName.length > 160 ||
        contactEmail.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail) ||
        contactPhone.length > 40 ||
        !venue || venue.length > 255 ||
        !Number.isInteger(guestCount) || guestCount < 1 || guestCount > 1000 ||
        !isValidDate(eventDate) || eventDate < earliestDate || dateWeekday(eventDate) === 0 ||
        !Number.isInteger(durationHours) ||
        durationHours < MINIMUM_DURATION_HOURS || durationHours > MAXIMUM_DURATION_HOURS ||
        startMinutes === null || startMinutes < EARLIEST_START_MINUTES ||
        startMinutes % START_INTERVAL_MINUTES !== 0 ||
        startMinutes + durationHours * 60 > LATEST_END_MINUTES ||
        (foodRequested && (!foodDetails || foodDetails.length > 2000)) ||
        foodDetails.length > 2000 || additionalDetails.length > 5000) {
        return { error: 'Check your contact details, event date and time, guest count, duration, and food details.' };
    }

    if (gameIds.some((id) => !Number.isSafeInteger(id) || id < 1)) {
        return { error: 'Choose valid games or leave the Games field blank.' };
    }
    if (genres.some((genre) => !genreOptions.includes(genre))) {
        return { error: 'Choose valid game genres or leave the Genres field blank.' };
    }

    const gamePreference = gameIds.length && genres.length
        ? 'combined'
        : gameIds.length
            ? 'games'
            : genres.length
                ? 'genres'
                : 'surprise';

    return {
        booking: {
            contactName,
            contactEmail,
            contactPhone,
            guestCount,
            venue,
            eventDate,
            shortNotice: eventDate <= shortNoticeEndDate,
            startTime,
            durationHours,
            foodRequested,
            foodDetails: foodRequested ? foodDetails : '',
            gamePreference,
            gameIds,
            genres,
            additionalDetails
        }
    };
}

function calculateEstimate(booking) {
    const eventBase = booking.guestCount <= 20
        ? 500
        : 100 + 20 * booking.guestCount;
    const additionalHour = 100 + Math.max(0, booking.guestCount - 20) * 5;
    const eventTotal = eventBase + (booking.durationHours - MINIMUM_DURATION_HOURS) * additionalHour;
    const foodLow = booking.foodRequested ? booking.guestCount * 15 : 0;
    const foodHigh = booking.foodRequested ? booking.guestCount * 30 : 0;
    const multiplier = booking.shortNotice ? 1.5 : 1;
    return {
        low: (eventTotal + foodLow) * multiplier,
        high: (eventTotal + foodHigh) * multiplier
    };
}

function eventIntervalForDate(event, date) {
    const [startDate, startTime] = event.starts_at.split(' ');
    if (startDate > date || !event.ends_at && startDate !== date) {
        return null;
    }
    const startMinutes = startDate < date ? 0 : timeToMinutes(startTime);
    if (startMinutes === null) {
        return null;
    }
    if (!event.ends_at) {
        return { start: 0, end: LATEST_END_MINUTES };
    }
    const [endDate, endTime] = event.ends_at.split(' ');
    const endMinutes = endDate > date ? LATEST_END_MINUTES : timeToMinutes(endTime);
    if (endMinutes === null || endMinutes <= startMinutes) {
        return null;
    }
    return { start: startMinutes, end: endMinutes };
}

function intervalsOverlap(firstStart, firstEnd, secondStart, secondEnd) {
    return firstStart < secondEnd && firstEnd > secondStart;
}

function bookingError(code, message, statusCode = 409) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = statusCode;
    return error;
}

async function getMonthAvailability(pool, month, durationHours, now = new Date()) {
    const range = getMonthRange(month);
    if (!range || !Number.isInteger(durationHours) ||
        durationHours < MINIMUM_DURATION_HOURS || durationHours > MAXIMUM_DURATION_HOURS) {
        throw bookingError('INVALID_AVAILABILITY_QUERY', 'Choose a valid calendar month and event length.', 400);
    }

    const earliestDate = getEarliestBookableDate(now);
    const shortNoticeEndDate = getShortNoticeEndDate(now);
    const monthEndTime = `${range.nextMonth} 00:00:00`;
    const monthStartTime = `${range.startDate} 00:00:00`;
    const [blackoutRows] = await pool.execute(
        `SELECT DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date
         FROM booking_blackouts WHERE event_date >= ? AND event_date < ?`,
        [range.startDate, range.nextMonth]
    );
    const [bookingRows] = await pool.execute(
        `SELECT DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date,
                TIME_FORMAT(start_time, '%H:%i') AS start_time, duration_hours
         FROM booking_requests
         WHERE event_date >= ? AND event_date < ? AND status IN ('pending', 'approved')`,
        [range.startDate, range.nextMonth]
    );
    const [eventRows] = await pool.execute(
        `SELECT DATE_FORMAT(starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                DATE_FORMAT(ends_at, '%Y-%m-%d %H:%i') AS ends_at
         FROM scheduled_events
         WHERE starts_at < ?
           AND ((ends_at IS NULL AND starts_at >= ?) OR ends_at > ?)
           AND status NOT IN ('cancelled', 'declined')`,
        [monthEndTime, monthStartTime, monthStartTime]
    );
    const blackouts = new Set(blackoutRows.map((row) => row.event_date));
    const slotsByDate = {};
    const [year, monthNumber] = range.startDate.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();

    for (let day = 1; day <= daysInMonth; day += 1) {
        const date = formatDate(year, monthNumber, day);
        if (date < earliestDate || dateWeekday(date) === 0 || blackouts.has(date)) {
            continue;
        }
        const bookedIntervals = bookingRows
            .filter((booking) => booking.event_date === date)
            .map((booking) => {
                const start = timeToMinutes(booking.start_time);
                return { start, end: start + Number(booking.duration_hours) * 60 };
            })
            .filter((interval) => interval.start !== null);
        const scheduledIntervals = eventRows
            .map((event) => eventIntervalForDate(event, date))
            .filter(Boolean);
        const availableTimes = [];

        for (let start = EARLIEST_START_MINUTES;
            start + durationHours * 60 <= LATEST_END_MINUTES;
            start += START_INTERVAL_MINUTES) {
            const end = start + durationHours * 60;
            const booked = bookedIntervals.some((interval) =>
                intervalsOverlap(start, end, interval.start, interval.end));
            const scheduled = scheduledIntervals.some((interval) =>
                intervalsOverlap(start, end, interval.start, interval.end));
            if (!booked && !scheduled) {
                availableTimes.push(minutesToTime(start));
            }
        }

        if (availableTimes.length) {
            slotsByDate[date] = availableTimes;
        }
    }

    return { earliestDate, shortNoticeEndDate, slotsByDate };
}

async function lockBookingDate(connection, eventDate) {
    await connection.execute(
        'INSERT IGNORE INTO booking_calendar_days (event_date) VALUES (?)',
        [eventDate]
    );
    await connection.execute(
        'SELECT event_date FROM booking_calendar_days WHERE event_date = ? FOR UPDATE',
        [eventDate]
    );
}

async function withBookingDateLock(pool, eventDate, callback) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        await lockBookingDate(connection, eventDate);
        const result = await callback(connection);
        await connection.commit();
        transactionStarted = false;
        return result;
    } catch (error) {
        if (transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error('Could not roll back a booking calendar transaction:', rollbackError);
            }
        }
        throw error;
    } finally {
        connection.release();
    }
}

async function findSlotConflict(connection, booking, excludeRequestId) {
    const [blackouts] = await connection.execute(
        'SELECT event_date FROM booking_blackouts WHERE event_date = ?',
        [booking.eventDate]
    );
    if (blackouts.length) {
        return bookingError('DATE_BLOCKED', 'That date has been blocked. Choose another date.');
    }

    const start = timeToMinutes(booking.startTime);
    const end = start + booking.durationHours * 60;
    const exclusion = excludeRequestId ? ' AND id <> ?' : '';
    const bookingParameters = excludeRequestId
        ? [booking.eventDate, excludeRequestId]
        : [booking.eventDate];
    const [requests] = await connection.execute(
        `SELECT TIME_FORMAT(start_time, '%H:%i') AS start_time, duration_hours
         FROM booking_requests
         WHERE event_date = ? AND status IN ('pending', 'approved')${exclusion}`,
        bookingParameters
    );
    const requestConflict = requests.some((request) => {
        const requestStart = timeToMinutes(request.start_time);
        const requestEnd = requestStart + Number(request.duration_hours) * 60;
        return intervalsOverlap(start, end, requestStart, requestEnd);
    });
    if (requestConflict) {
        return bookingError('SLOT_TAKEN', 'That time was just requested. Choose another start time.');
    }

    const nextDate = addDays(booking.eventDate, 1);
    const dayStart = `${booking.eventDate} 00:00:00`;
    const dayEnd = `${nextDate} 00:00:00`;
    const [events] = await connection.execute(
        `SELECT DATE_FORMAT(starts_at, '%Y-%m-%d %H:%i') AS starts_at,
                DATE_FORMAT(ends_at, '%Y-%m-%d %H:%i') AS ends_at
         FROM scheduled_events
         WHERE starts_at < ?
           AND ((ends_at IS NULL AND starts_at >= ?) OR ends_at > ?)
           AND status NOT IN ('cancelled', 'declined')`,
        [dayEnd, dayStart, dayStart]
    );
    const eventConflict = events.some((event) => {
        const interval = eventIntervalForDate(event, booking.eventDate);
        return interval && intervalsOverlap(start, end, interval.start, interval.end);
    });
    if (eventConflict) {
        return bookingError('SLOT_TAKEN', 'That time is no longer available. Choose another start time.');
    }
    return null;
}

async function createBookingRequest(pool, booking, estimate) {
    return withBookingDateLock(pool, booking.eventDate, async (connection) => {
        const conflict = await findSlotConflict(connection, booking);
        if (conflict) {
            throw conflict;
        }

        const [result] = await connection.execute(
            `INSERT INTO booking_requests (
                contact_name, contact_email, contact_phone, guest_count, venue,
                event_date, start_time, duration_hours, food_requested, food_details,
                game_preference, game_ids_json, genres_json, additional_details,
                estimate_low, estimate_high, status
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [
                booking.contactName,
                booking.contactEmail,
                booking.contactPhone,
                booking.guestCount,
                booking.venue,
                booking.eventDate,
                booking.startTime,
                booking.durationHours,
                booking.foodRequested,
                booking.foodDetails,
                booking.gamePreference,
                JSON.stringify(booking.gameIds),
                JSON.stringify(booking.genres),
                booking.additionalDetails,
                estimate.low,
                estimate.high
            ]
        );
        return result.insertId;
    });
}

async function getBookingRequests(pool) {
    const [requests] = await pool.query(`
        SELECT id, contact_name, contact_email, contact_phone, guest_count, venue,
               DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date,
               TIME_FORMAT(start_time, '%H:%i') AS start_time, duration_hours,
               food_requested, food_details, game_preference, game_ids_json,
               genres_json, additional_details, estimate_low, estimate_high,
               status, DATE_FORMAT(created_at, '%b %e, %Y at %l:%i %p') AS created_at_display
        FROM booking_requests
        ORDER BY event_date, start_time, created_at
    `);
    return requests.map((request) => ({
        ...request,
        gameIds: JSON.parse(request.game_ids_json),
        genres: JSON.parse(request.genres_json),
        estimateDisplay: formatEstimate(request.estimate_low, request.estimate_high)
    }));
}

function formatEstimate(low, high) {
    const formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    const lowValue = Number(low);
    const highValue = Number(high);
    return lowValue === highValue
        ? formatter.format(lowValue)
        : `${formatter.format(lowValue)}-${formatter.format(highValue)}`;
}

async function setBookingRequestStatus(pool, requestId, status) {
    if (!Number.isSafeInteger(requestId) || requestId < 1 ||
        !['approved', 'declined'].includes(status)) {
        throw bookingError('INVALID_STATUS', 'Choose a valid booking request and status.', 400);
    }
    const [matchingRequests] = await pool.execute(
        'SELECT DATE_FORMAT(event_date, \'%Y-%m-%d\') AS event_date FROM booking_requests WHERE id = ?',
        [requestId]
    );
    if (!matchingRequests.length) {
        throw bookingError('REQUEST_NOT_FOUND', 'That booking request could not be found.', 404);
    }

    return withBookingDateLock(pool, matchingRequests[0].event_date, async (connection) => {
        const [requests] = await connection.execute(
            `SELECT DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date,
                    TIME_FORMAT(start_time, '%H:%i') AS start_time,
                    duration_hours, status, contact_name, venue, guest_count,
                    game_ids_json, genres_json, additional_details
             FROM booking_requests WHERE id = ? FOR UPDATE`,
            [requestId]
        );
        const request = requests[0];
        if (!request) {
            throw bookingError('REQUEST_NOT_FOUND', 'That booking request could not be found.', 404);
        }
        if (request.status !== 'pending') {
            throw bookingError('REQUEST_ALREADY_REVIEWED', 'Only pending requests can be changed.');
        }

        if (status === 'approved') {
            const startsAt = `${request.event_date} ${request.start_time}:00`;
            const gameSelections = JSON.parse(request.game_ids_json || '[]');
            const genreSelections = JSON.parse(request.genres_json || '[]');
            const notes = [
                `${request.guest_count} guests`,
                gameSelections.length ? `Selected game IDs: ${gameSelections.join(', ')}` : '',
                genreSelections.length ? `Genres: ${genreSelections.join(', ')}` : '',
                request.additional_details ? `Additional details: ${request.additional_details}` : ''
            ].filter(Boolean).join('\n');

            await connection.execute(
                `INSERT INTO scheduled_events (
                    title, event_type, starts_at, ends_at, location, notes,
                    status, booking_request_id
                 ) VALUES (?, 'Booking', ?, DATE_ADD(?, INTERVAL ? HOUR), ?, ?, 'confirmed', ?)`,
                [
                    `${request.contact_name} - Booking`,
                    startsAt,
                    startsAt,
                    Number(request.duration_hours),
                    request.venue,
                    notes,
                    requestId
                ]
            );
        }

        await connection.execute(
            'UPDATE booking_requests SET status = ? WHERE id = ? AND status = \'pending\'',
            [status, requestId]
        );
        return status;
    });
}

async function getBlackoutDates(pool) {
    const [dates] = await pool.query(`
        SELECT DATE_FORMAT(booking_blackouts.event_date, '%Y-%m-%d') AS event_date,
               booking_blackouts.note, employees.email AS blocked_by_email
        FROM booking_blackouts
        JOIN employees ON employees.id = booking_blackouts.blocked_by
        ORDER BY booking_blackouts.event_date
    `);
    return dates;
}

async function addBlackoutDate(pool, eventDate, note, employeeId) {
    if (!isValidDate(eventDate) || eventDate < currentBusinessDate() ||
        typeof note !== 'string' || note.length > 255 ||
        !Number.isSafeInteger(Number(employeeId)) || Number(employeeId) < 1) {
        throw bookingError('INVALID_BLACKOUT', 'Choose a valid future date and a note of no more than 255 characters.', 400);
    }
    return withBookingDateLock(pool, eventDate, async (connection) => {
        const [existing] = await connection.execute(
            'SELECT event_date FROM booking_blackouts WHERE event_date = ?',
            [eventDate]
        );
        if (existing.length) {
            throw bookingError('DATE_ALREADY_BLOCKED', 'That date is already blocked.');
        }
        const [requests] = await connection.execute(
            `SELECT id FROM booking_requests
             WHERE event_date = ? AND status IN ('pending', 'approved') LIMIT 1`,
            [eventDate]
        );
        const nextDate = addDays(eventDate, 1);
        const [events] = await connection.execute(
            `SELECT id FROM scheduled_events
             WHERE starts_at < ?
               AND ((ends_at IS NULL AND starts_at >= ?) OR ends_at > ?)
               AND status NOT IN ('cancelled', 'declined')
             LIMIT 1`,
            [`${nextDate} 00:00:00`, `${eventDate} 00:00:00`, `${eventDate} 00:00:00`]
        );
        if (requests.length || events.length) {
            throw bookingError('DATE_HAS_EVENTS', 'This date has an active booking request or scheduled event. Review it before blocking the day.');
        }

        await connection.execute(
            'INSERT INTO booking_blackouts (event_date, note, blocked_by) VALUES (?, ?, ?)',
            [eventDate, note, employeeId]
        );
    });
}

async function removeBlackoutDate(pool, eventDate) {
    if (!isValidDate(eventDate)) {
        throw bookingError('INVALID_BLACKOUT', 'Choose a valid date to unblock.', 400);
    }
    return withBookingDateLock(pool, eventDate, async (connection) => {
        const [result] = await connection.execute(
            'DELETE FROM booking_blackouts WHERE event_date = ?',
            [eventDate]
        );
        if (!result.affectedRows) {
            throw bookingError('BLACKOUT_NOT_FOUND', 'That blocked date could not be found.', 404);
        }
    });
}

module.exports = {
    BUSINESS_TIME_ZONE,
    BOOKING_FIRST_DATE,
    SHORT_NOTICE_WINDOW_DAYS,
    EARLIEST_START_MINUTES,
    LATEST_END_MINUTES,
    START_INTERVAL_MINUTES,
    MINIMUM_DURATION_HOURS,
    MAXIMUM_DURATION_HOURS,
    addBlackoutDate,
    calculateEstimate,
    createBookingRequest,
    dateWeekday,
    currentBusinessDate,
    formatEstimate,
    getBlackoutDates,
    getEarliestBookableDate,
    getShortNoticeEndDate,
    getMonthAvailability,
    getBookingRequests,
    isValidDate,
    removeBlackoutDate,
    setBookingRequestStatus,
    validateBooking
};
