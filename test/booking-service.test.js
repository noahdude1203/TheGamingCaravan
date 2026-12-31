const assert = require('node:assert/strict');
const test = require('node:test');
const bookingService = require('../booking-service');

const genres = ['Cooperative', 'Strategy', 'Party'];

function validBooking(overrides = {}) {
    return {
        contact_name: 'Morgan Player',
        contact_email: 'morgan@example.com',
        contact_phone: '',
        guest_count: '20',
        venue: '123 Game Night Lane',
        event_date: '2027-02-20',
        start_time: '10:00',
        duration_hours: '3',
        game_preference: 'surprise',
        ...overrides
    };
}

test('booking dates respect next-day notice and midnight close', () => {
    const beforeFirstDate = new Date('2027-01-01T20:00:00Z');
    assert.equal(bookingService.getEarliestBookableDate(beforeFirstDate), '2027-01-02');
    assert.equal(
        bookingService.getEarliestBookableDate(new Date('2027-02-01T20:00:00Z')),
        '2027-02-02'
    );

    const shortNoticeBooking = bookingService.validateBooking(validBooking({
        event_date: '2027-02-02'
    }), genres, new Date('2027-02-01T20:00:00Z'));
    assert.equal(shortNoticeBooking.error, undefined);
    assert.equal(shortNoticeBooking.booking.shortNotice, true);
    assert.equal(bookingService.validateBooking(validBooking({
        event_date: '2027-02-15'
    }), genres, new Date('2027-02-01T20:00:00Z')).booking.shortNotice, true);
    assert.equal(bookingService.validateBooking(validBooking({
        event_date: '2027-02-16'
    }), genres, new Date('2027-02-01T20:00:00Z')).booking.shortNotice, false);
    assert.equal(bookingService.validateBooking(validBooking({
        event_date: '2027-01-01'
    }), genres, beforeFirstDate).error !== undefined, true);
    assert.equal(bookingService.validateBooking(validBooking({
        start_time: '21:30'
    }), genres, new Date('2027-02-01T20:00:00Z')).error !== undefined, true);
    assert.equal(bookingService.validateBooking(validBooking({
        event_date: '2027-02-21'
    }), genres, new Date('2027-02-01T20:00:00Z')).error !== undefined, true);
});

test('booking validation requires a preference and details for requested food', () => {
    assert.equal(bookingService.validateBooking(validBooking(), genres, new Date('2027-02-01T20:00:00Z')).error, undefined);
    assert.equal(bookingService.validateBooking(validBooking({
        game_preference: 'genres',
        genres: ['Unlisted genre']
    }), genres, new Date('2027-02-01T20:00:00Z')).error !== undefined, true);
    assert.equal(bookingService.validateBooking(validBooking({
        food_requested: 'on'
    }), genres, new Date('2027-02-01T20:00:00Z')).error !== undefined, true);
    assert.equal(bookingService.validateBooking(validBooking({
        food_requested: 'on',
        food_details: 'Vegetarian options, please.'
    }), genres, new Date('2027-02-01T20:00:00Z')).error, undefined);
});

test('booking validation accepts optional games and genres', () => {
    const surprise = bookingService.validateBooking(validBooking(), genres, new Date('2027-02-01T20:00:00Z'));
    assert.equal(surprise.error, undefined);
    assert.equal(surprise.booking.gamePreference, 'surprise');

    const selected = bookingService.validateBooking(validBooking({
        game_ids: ['12', '18'],
        genres: ['Strategy', 'Party']
    }), genres, new Date('2027-02-01T20:00:00Z'));
    assert.equal(selected.error, undefined);
    assert.deepEqual(selected.booking.gameIds, [12, 18]);
    assert.deepEqual(selected.booking.genres, ['Strategy', 'Party']);
    assert.equal(selected.booking.gamePreference, 'combined');
});

test('estimates follow the confirmed guest, duration, and food ranges', () => {
    assert.deepEqual(bookingService.calculateEstimate({
        guestCount: 20,
        durationHours: 3,
        foodRequested: false
    }), { low: 500, high: 500 });
    assert.deepEqual(bookingService.calculateEstimate({
        guestCount: 25,
        durationHours: 4,
        foodRequested: true
    }), { low: 1100, high: 1475 });
    assert.deepEqual(bookingService.calculateEstimate({
        guestCount: 25,
        durationHours: 4,
        foodRequested: true,
        shortNotice: true
    }), { low: 1650, high: 2212.5 });
});

test('monthly availability excludes blackouts, booked overlaps, and Sundays', async () => {
    const fakePool = {
        async execute(sql) {
            if (sql.includes('booking_blackouts')) {
                return [[{ event_date: '2027-02-20' }], []];
            }
            if (sql.includes('booking_requests')) {
                return [[{
                    event_date: '2027-02-22',
                    start_time: '10:00',
                    duration_hours: 3
                }], []];
            }
            if (sql.includes('scheduled_events')) {
                return [[], []];
            }
            throw new Error(`Unexpected availability query: ${sql}`);
        }
    };
    const result = await bookingService.getMonthAvailability(
        fakePool,
        '2027-02',
        3,
        new Date('2027-02-01T20:00:00Z')
    );

    assert.equal(result.shortNoticeEndDate, '2027-02-15');
    assert.ok(result.slotsByDate['2027-02-02'].length > 0);
    assert.equal(result.slotsByDate['2027-02-20'], undefined);
    assert.equal(result.slotsByDate['2027-02-21'], undefined);
    assert.equal(result.slotsByDate['2027-02-22'].includes('10:00'), false);
    assert.equal(result.slotsByDate['2027-02-22'].includes('13:00'), true);
});

test('monthly availability reserves community event times from public booking slots', async () => {
    const fakePool = {
        async execute(sql) {
            if (sql.includes('booking_blackouts') || sql.includes('booking_requests')) {
                return [[], []];
            }
            if (sql.includes('scheduled_events')) {
                return [[{
                    starts_at: '2027-02-22 14:00',
                    ends_at: '2027-02-22 16:00'
                }], []];
            }
            throw new Error(`Unexpected availability query: ${sql}`);
        }
    };
    const result = await bookingService.getMonthAvailability(
        fakePool,
        '2027-02',
        3,
        new Date('2027-02-01T20:00:00Z')
    );

    assert.equal(result.slotsByDate['2027-02-22'].includes('11:00'), true);
    assert.equal(result.slotsByDate['2027-02-22'].includes('11:30'), false);
    assert.equal(result.slotsByDate['2027-02-22'].includes('14:00'), false);
    assert.equal(result.slotsByDate['2027-02-22'].includes('16:00'), true);
});
