const assert = require('node:assert/strict');
const test = require('node:test');
const communityEventService = require('../community-event-service');

const validEvent = {
    title: 'Open game night',
    description: 'Bring a game you love.',
    location: 'Community hall',
    starts_at: '2027-02-15T18:00',
    ends_at: '2027-02-15T20:00',
    capacity: '12'
};

test('community event validation accepts a future time and midnight end', () => {
    const now = new Date('2027-02-01T20:00:00Z');
    const result = communityEventService.validateEvent({
        ...validEvent,
        ends_at: '2027-02-16T00:00'
    }, now);

    assert.equal(result.error, undefined);
    assert.equal(result.event.endsAt, '2027-02-16 00:00:00');
    assert.equal(result.event.endMinutes, 1440);
});

test('community event validation rejects past, reversed, and oversized events', () => {
    const now = new Date('2027-02-01T20:00:00Z');
    assert.ok(communityEventService.validateEvent({
        ...validEvent,
        starts_at: '2027-01-31T18:00'
    }, now).error);
    assert.ok(communityEventService.validateEvent({
        ...validEvent,
        ends_at: '2027-02-15T17:00'
    }, now).error);
    assert.ok(communityEventService.validateEvent({
        ...validEvent,
        ends_at: '2027-02-16T01:00'
    }, now).error);
    assert.ok(communityEventService.validateEvent({
        ...validEvent,
        capacity: '1001'
    }, now).error);
});

test('community event creation uses the shared calendar lock and scheduled-events table', async () => {
    const statements = [];
    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, values) {
            statements.push({ sql, values });
            if (sql.includes('FROM booking_requests')) return [[], []];
            if (sql.includes('FROM scheduled_events')) return [[], []];
            if (sql.includes('INSERT INTO scheduled_events')) return [{ insertId: 90 }, []];
            if (sql.includes('INSERT INTO community_events')) return [{ insertId: 4 }, []];
            return [[], []];
        }
    };
    const pool = { async getConnection() { return connection; } };
    const { event } = communityEventService.validateEvent(validEvent, new Date('2027-02-01T20:00:00Z'));

    assert.equal(await communityEventService.createCommunityEvent(pool, event, 7), 4);
    assert.ok(statements.some(({ sql }) => sql.includes('booking_calendar_days')));
    assert.ok(statements.some(({ sql, values }) =>
        sql.includes("VALUES (?, 'Community Event', ?, ?, ?, ?, 'confirmed')") &&
        values[1] === '2027-02-15 18:00:00' &&
        values[2] === '2027-02-15 20:00:00'));
});

test('sign-ups are confirmed up to capacity and then added to the waitlist', async () => {
    async function signUpWithConfirmedCount(count) {
        let insertedStatus;
        const connection = {
            async beginTransaction() {},
            async commit() {},
            async rollback() {},
            release() {},
            async execute(sql, values) {
                if (sql.includes('FROM community_events')) {
                    return [[{
                        id: 3,
                        description: 'Game night',
                        capacity: 1,
                        title: 'Open game night',
                        location: 'Community hall',
                        starts_at: '2027-02-15 18:00',
                        ends_at: '2027-02-15 20:00'
                    }], []];
                }
                if (sql.includes('SELECT id FROM community_event_signups')) return [[], []];
                if (sql.includes('COUNT(*)')) return [[{ count }], []];
                if (sql.includes('INSERT INTO community_event_signups')) {
                    insertedStatus = values[3];
                    return [{ insertId: 10 }, []];
                }
                throw new Error(`Unexpected query: ${sql}`);
            }
        };
        const pool = { async getConnection() { return connection; } };
        const result = await communityEventService.registerForCommunityEvent(pool, 3, {
            name: 'Casey Player',
            email: 'casey@example.com'
        });
        assert.equal(result.signup.status, insertedStatus);
        return insertedStatus;
    }

    assert.equal(await signUpWithConfirmedCount(0), 'confirmed');
    assert.equal(await signUpWithConfirmedCount(1), 'waitlist');
});

test('signup validation requires a name and valid email', () => {
    assert.deepEqual(communityEventService.validateSignup({
        contact_name: ' Casey Player ',
        contact_email: 'CASEY@example.com '
    }), {
        signup: { name: 'Casey Player', email: 'casey@example.com' }
    });
    assert.ok(communityEventService.validateSignup({
        contact_name: 'Casey Player',
        contact_email: 'not-an-email'
    }).error);
});
