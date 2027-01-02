const assert = require('node:assert/strict');
const test = require('node:test');
const communityEventService = require('../community-event-service');

function futureEventTimes(daysAhead = 14) {
    const date = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return {
        starts_at: `${date}T18:00`,
        ends_at: `${date}T20:00`
    };
}

const validEvent = {
    title: 'Open game night',
    description: 'Bring a game you love.',
    location: 'Community hall',
    starts_at: '2027-02-15T18:00',
    ends_at: '2027-02-15T20:00',
    capacity: '12',
    price_per_person: '15.50'
};

test('community event validation accepts a future time and midnight end', () => {
    const now = new Date('2027-02-01T20:00:00Z');
    const result = communityEventService.validateEvent({
        ...validEvent,
        allow_threads: '1',
        ends_at: '2027-02-16T00:00'
    }, now);

    assert.equal(result.error, undefined);
    assert.equal(result.event.endsAt, '2027-02-16 00:00:00');
    assert.equal(result.event.endMinutes, 1440);
    assert.equal(result.event.allowThreads, true);
    assert.equal(
        communityEventService.validateEvent(validEvent, now).event.allowThreads,
        false
    );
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
    assert.ok(communityEventService.validateEvent({
        ...validEvent,
        price_per_person: '10.999'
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
    const { event } = communityEventService.validateEvent({
        ...validEvent,
        allow_threads: '1'
    }, new Date('2027-02-01T20:00:00Z'));

    assert.equal(await communityEventService.createCommunityEvent(pool, event, 7), 4);
    assert.ok(statements.some(({ sql }) => sql.includes('booking_calendar_days')));
    assert.ok(statements.some(({ sql, values }) =>
        sql.includes("VALUES (?, 'Community Event', ?, ?, ?, ?, 'confirmed')") &&
        values[1] === '2027-02-15 18:00:00' &&
        values[2] === '2027-02-15 20:00:00'));
    assert.ok(statements.some(({ sql, values }) =>
        sql.includes('allow_threads, created_by') && values[4] === true));
});

test('community events remain listed for chat until they end', async () => {
    let query;
    const pool = {
        async query(sql, values) {
            query = { sql, values };
            return [[
                {
                    id: 3,
                    title: 'In-progress game night',
                    capacity: 10,
                    price_per_person: '0',
                    starts_at: '2000-01-01 18:00',
                    ends_at: '2999-01-01 20:00'
                },
                {
                    id: 4,
                    title: 'Upcoming game night',
                    capacity: 10,
                    price_per_person: '0',
                    starts_at: '2999-01-01 18:00',
                    ends_at: '3000-01-01 20:00'
                }
            ], []];
        }
    };

    const events = await communityEventService.getCommunityEvents(pool);
    assert.match(query.sql, /scheduled_events\.ends_at > \?/);
    assert.equal(events[0].is_started, true);
    assert.equal(events[1].is_started, false);
});

test('discussion posts validate display names, message lengths, games, genres, and replies', () => {
    const message = communityEventService.validateDiscussionPost({
        post_type: 'message',
        display_name: '  Casey   Player ',
        message: ' Hello everyone! '
    });
    assert.deepEqual(message.post, {
        postType: 'message',
        displayName: 'Casey Player',
        body: 'Hello everyone!'
    });
    assert.ok(communityEventService.validateDiscussionPost({
        post_type: 'message',
        display_name: '',
        message: 'Hello'
    }).error);
    assert.ok(communityEventService.validateDiscussionPost({
        post_type: 'message',
        display_name: 'Casey',
        message: 'x'.repeat(1001)
    }).error);
    assert.deepEqual(communityEventService.validateDiscussionPost({
        post_type: 'thread',
        display_name: 'Morgan',
        looking_for: 'game:12',
        message: 'Need one more player.'
    }, { gameIds: [12] }).post, {
        postType: 'thread',
        displayName: 'Morgan',
        body: 'Need one more player.',
        gameId: 12
    });
    assert.deepEqual(communityEventService.validateDiscussionPost({
        post_type: 'thread',
        display_name: 'Morgan',
        looking_for: 'genre:Strategy',
        message: 'Any strategy game is good.'
    }, { genres: ['Strategy'] }).post, {
        postType: 'thread',
        displayName: 'Morgan',
        body: 'Any strategy game is good.',
        genre: 'Strategy'
    });
    assert.ok(communityEventService.validateDiscussionPost({
        post_type: 'thread',
        display_name: 'Morgan',
        looking_for: 'game:12',
        message: 'Need one more player.'
    }, { gameIds: [] }).error);
    assert.equal(communityEventService.validateDiscussionPost({
        post_type: 'reply',
        parent_post_id: '20',
        display_name: 'Jordan',
        message: 'I can join.'
    }).post.parentPostId, 20);
});

test('discussion posts keep replies under player threads and enforce the event toggle', async () => {
    const insertedPosts = [];
    let allowThreads = true;
    let rolledBack = false;
    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() { rolledBack = true; },
        release() {},
        async execute(sql, values) {
            if (sql.includes('FROM community_events')) {
                return [[{ id: 3, allow_threads: allowThreads ? 1 : 0 }], []];
            }
            if (sql.includes('FROM community_event_discussion_posts')) {
                const parent = insertedPosts.find((post) => post.id === values[0]);
                return [parent ? [{ id: parent.id, post_type: parent.post_type }] : [], []];
            }
            if (sql.includes('FROM board_games')) return [[{ id: values[0] }], []];
            if (sql.includes('INSERT INTO community_event_discussion_posts')) {
                insertedPosts.push({
                    id: insertedPosts.length + 1,
                    community_event_id: values[0],
                    parent_post_id: values[1],
                    post_type: values[2],
                    display_name: values[3],
                    body: values[4],
                    game_id: values[5],
                    genre: values[6]
                });
                return [{ insertId: insertedPosts.at(-1).id }, []];
            }
            throw new Error(`Unexpected query: ${sql}`);
        }
    };
    const pool = { async getConnection() { return connection; } };

    await communityEventService.createCommunityEventDiscussionPost(pool, 3, {
        postType: 'thread',
        displayName: 'Morgan',
        body: 'Need a teammate.',
        gameId: 12
    });
    await communityEventService.createCommunityEventDiscussionPost(pool, 3, {
        postType: 'reply',
        displayName: 'Jordan',
        body: 'I can join.',
        parentPostId: 1
    });
    assert.equal(insertedPosts[1].parent_post_id, 1);

    allowThreads = false;
    await assert.rejects(
        communityEventService.createCommunityEventDiscussionPost(pool, 3, {
            postType: 'thread',
            displayName: 'Morgan',
            body: 'Should not be allowed.',
            genre: 'Strategy'
        }),
        { code: 'THREADS_DISABLED' }
    );
    assert.equal(rolledBack, true);
});

test('sign-ups count every attendee toward capacity and put full parties on the waitlist', async () => {
    async function signUpWithConfirmedCount(count, attendeeCount) {
        let insertedStatus;
        let insertedAttendees;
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
                        capacity: 3,
                        title: 'Open game night',
                        location: 'Community hall',
                        price_per_person: '15.50',
                        starts_at: '2027-02-15 18:00',
                        ends_at: '2027-02-15 20:00'
                    }], []];
                }
                if (sql.includes('SELECT id, status FROM community_event_signups')) return [[], []];
                if (sql.includes('COALESCE(SUM(attendee_count)')) return [[{ count }], []];
                if (sql.includes('INSERT INTO community_event_signups')) {
                    insertedStatus = values[7];
                    insertedAttendees = JSON.parse(values[6]);
                    return [{ insertId: 10 }, []];
                }
                throw new Error(`Unexpected query: ${sql}`);
            }
        };
        const pool = { async getConnection() { return connection; } };
        const result = await communityEventService.registerForCommunityEvent(pool, 3, {
            name: 'Casey Player',
            email: 'casey@example.com',
            attendeeCount,
            ageRanges: { under_13: 0, '13_to_17': 0, '18_plus': attendeeCount },
            attendees: Array.from({ length: attendeeCount }, (_, index) => ({
                name: index === 0 ? 'Casey Player' : `Guest ${index + 1}`,
                ageRange: '18_plus'
            }))
        });
        assert.equal(result.signup.status, insertedStatus);
        assert.equal(result.signup.attendeeDisplay.length, attendeeCount);
        assert.equal(insertedAttendees.length, attendeeCount);
        assert.equal(result.signup.totalPriceDisplay, `$${(15.5 * attendeeCount).toFixed(2)}`);
        return insertedStatus;
    }

    assert.equal(await signUpWithConfirmedCount(1, 2), 'confirmed');
    assert.equal(await signUpWithConfirmedCount(2, 2), 'waitlist');
});

test('removing a party promotes whole waitlist parties that fit and skips larger groups', async () => {
    const promotedIds = [];
    const { starts_at, ends_at } = futureEventTimes(30);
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
                    capacity: 5,
                    price_per_person: '15.50',
                    title: 'Open game night',
                    location: 'Community hall',
                    starts_at: starts_at.replace('T', ' '),
                    ends_at: ends_at.replace('T', ' ')
                }], []];
            }
            if (sql.includes('WHERE id = ? AND community_event_id = ?')) {
                return [[{
                    id: 20,
                    contact_name: 'Leaving Player',
                    contact_email: 'leaving@example.com',
                    attendee_count: 2,
                    age_ranges_json: '{"under_13":0,"13_to_17":0,"18_plus":2}',
                    status: 'confirmed'
                }], []];
            }
            if (sql.includes("SET status = 'removed'")) return [{ affectedRows: 1 }, []];
            if (sql.includes('COALESCE(SUM(attendee_count)')) return [[{ count: 2 }], []];
            if (sql.includes("status = 'waitlist'") && sql.includes('ORDER BY created_at')) {
                return [[
                    { id: 21, contact_name: 'Large Party', contact_email: 'large@example.com', attendee_count: 4, age_ranges_json: '{}' },
                    { id: 22, contact_name: 'Single Player', contact_email: 'single@example.com', attendee_count: 1, age_ranges_json: '{}' },
                    { id: 23, contact_name: 'Pair', contact_email: 'pair@example.com', attendee_count: 2, age_ranges_json: '{}' }
                ], []];
            }
            if (sql.includes("SET status = 'confirmed'")) {
                promotedIds.push(values[0]);
                return [{ affectedRows: 1 }, []];
            }
            throw new Error(`Unexpected query: ${sql}`);
        }
    };
    const pool = { async getConnection() { return connection; } };

    const result = await communityEventService.removeCommunityEventSignup(pool, 3, 20);
    assert.deepEqual(promotedIds, [22, 23]);
    assert.deepEqual(result.promotedSignups.map((signup) => signup.attendeeCount), [1, 2]);
    assert.equal(result.signup.status, 'removed');
    assert.equal(result.signup.totalPriceDisplay, '$31.00');
});

test('editing an event locks old and new booking dates and notifies waitlist promotions', async () => {
    const { starts_at, ends_at } = futureEventTimes();
    const startsAt = starts_at;
    const endsAt = ends_at;
    const priorDate = new Date(`${startsAt.slice(0, 10)}T00:00:00Z`);
    priorDate.setUTCDate(priorDate.getUTCDate() - 1);
    const oldStartsAt = `${priorDate.toISOString().slice(0, 10)} 18:00`;
    const called = [];
    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, values) {
            called.push({ sql, values });
            if (sql.includes('FROM community_events')) {
                return [[{
                    id: 3,
                    description: 'Old details',
                    capacity: 3,
                    price_per_person: '10.00',
                    scheduled_event_id: 90,
                    scheduled_status: 'confirmed',
                    title: 'Old title',
                    location: 'Old room',
                    starts_at: oldStartsAt.slice(0, 16),
                    ends_at: `${oldStartsAt.slice(0, 10)} 20:00`
                }], []];
            }
            if (sql.includes('FROM booking_requests') || sql.includes('FROM scheduled_events')) return [[], []];
            if (sql.includes('COALESCE(SUM(attendee_count)')) return [[{ count: 1 }], []];
            if (sql.includes("status = 'waitlist'") && sql.includes('ORDER BY created_at')) {
                return [[{
                    id: 22,
                    contact_name: 'Waiting Pair',
                    contact_email: 'pair@example.com',
                    attendee_count: 2,
                    age_ranges_json: '{"under_13":0,"13_to_17":1,"18_plus":1}'
                }], []];
            }
            if (sql.includes("SET status = 'confirmed'")) return [{ affectedRows: 1 }, []];
            if (sql.includes("status IN ('confirmed', 'waitlist')")) {
                return [[
                    {
                        id: 21,
                        contact_name: 'Current Player',
                        contact_email: 'current@example.com',
                        attendee_count: 1,
                        age_ranges_json: '{"under_13":0,"13_to_17":0,"18_plus":1}',
                        status: 'confirmed'
                    },
                    {
                        id: 22,
                        contact_name: 'Waiting Pair',
                        contact_email: 'pair@example.com',
                        attendee_count: 2,
                        age_ranges_json: '{"under_13":0,"13_to_17":1,"18_plus":1}',
                        status: 'confirmed'
                    }
                ], []];
            }
            return [[], []];
        }
    };
    const pool = { async getConnection() { return connection; } };
    const validation = communityEventService.validateEvent({
        ...validEvent,
        starts_at: startsAt,
        ends_at: endsAt,
        capacity: '4',
        title: 'Updated game night',
        description: 'Updated details',
        price_per_person: '15.50',
        allow_threads: '1'
    });

    assert.equal(validation.error, undefined);
    const result = await communityEventService.updateCommunityEvent(pool, 3, validation.event);
    const lockedDates = called
        .filter(({ sql }) => sql.includes('INSERT IGNORE INTO booking_calendar_days'))
        .map(({ values }) => values[0]);
    assert.deepEqual(lockedDates, [oldStartsAt.slice(0, 10), startsAt.slice(0, 10)].sort());
    assert.equal(result.event.title, 'Updated game night');
    assert.deepEqual(result.promotedSignups.map((signup) => signup.email), ['pair@example.com']);
    assert.equal(result.signupsToNotify.length, 2);
    assert.ok(called.some(({ sql }) => sql.includes('UPDATE scheduled_events')));
    assert.ok(called.some(({ sql, values }) =>
        sql.includes('allow_threads = ?') && values[3] === true));
});

test('event edits cannot reduce capacity below confirmed attendance', async () => {
    const { starts_at, ends_at } = futureEventTimes(45);
    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql) {
            if (sql.includes('FROM community_events')) {
                return [[{
                    id: 3,
                    description: 'Game night',
                    capacity: 4,
                    price_per_person: '15.50',
                    scheduled_event_id: 90,
                    scheduled_status: 'confirmed',
                    title: 'Open game night',
                    location: 'Community hall',
                    starts_at: starts_at.replace('T', ' '),
                    ends_at: ends_at.replace('T', ' ')
                }], []];
            }
            if (sql.includes('COALESCE(SUM(attendee_count)')) return [[{ count: 3 }], []];
            return [[], []];
        }
    };
    const pool = { async getConnection() { return connection; } };
    const validation = communityEventService.validateEvent({
        ...validEvent,
        starts_at,
        ends_at,
        capacity: '2'
    });

    await assert.rejects(
        communityEventService.updateCommunityEvent(pool, 3, validation.event),
        { code: 'CAPACITY_BELOW_ATTENDANCE' }
    );
});

test('permanent deletion removes sign-ups before the event and schedule while returning cancellation contacts', async () => {
    const statements = [];
    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql) {
            statements.push(sql);
            if (sql.includes('FROM community_events')) {
                return [[{
                    id: 3,
                    description: 'Game night',
                    capacity: 5,
                    price_per_person: '15.50',
                    scheduled_event_id: 90,
                    scheduled_status: 'confirmed',
                    title: 'Open game night',
                    location: 'Community hall',
                    starts_at: '2030-02-15 18:00',
                    ends_at: '2030-02-15 20:00'
                }], []];
            }
            if (sql.includes("status IN ('confirmed', 'waitlist')")) {
                return [[{
                    id: 12,
                    contact_name: 'Community Player',
                    contact_email: 'player@example.com',
                    attendee_count: 2,
                    age_ranges_json: '{"under_13":0,"13_to_17":0,"18_plus":2}',
                    status: 'waitlist'
                }], []];
            }
            return [[], []];
        }
    };
    const pool = { async getConnection() { return connection; } };

    const result = await communityEventService.deleteCommunityEvent(pool, 3);
    const signupDeleteIndex = statements.findIndex((sql) => sql.includes('DELETE FROM community_event_signups'));
    const eventDeleteIndex = statements.findIndex((sql) => sql.includes('DELETE FROM community_events'));
    const scheduleDeleteIndex = statements.findIndex((sql) => sql.includes('DELETE FROM scheduled_events'));
    assert.ok(signupDeleteIndex < eventDeleteIndex && eventDeleteIndex < scheduleDeleteIndex);
    assert.equal(result.cancellationRecipients[0].email, 'player@example.com');
    assert.equal(result.cancellationRecipients[0].attendeeCount, 2);
});

test('signup validation accepts named attendees with age bands and a contact email', () => {
    assert.deepEqual(communityEventService.validateSignup({
        contact_email: 'CASEY@example.com ',
        contact_phone: '+1 (206) 555-0100',
        attendee_name: [' Casey Player ', 'Teen Player', ' Child Player '],
        attendee_age_range: ['18_plus', '13_to_17', 'under_13']
    }), {
        signup: {
            name: 'Casey Player',
            email: 'casey@example.com',
            phone: '+1 (206) 555-0100',
            attendeeCount: 3,
            ageRanges: { under_13: 1, '13_to_17': 1, '18_plus': 1 },
            attendees: [
                { name: 'Casey Player', ageRange: '18_plus' },
                { name: 'Teen Player', ageRange: '13_to_17' },
                { name: 'Child Player', ageRange: 'under_13' }
            ]
        }
    });
    assert.ok(communityEventService.validateSignup({
        contact_email: 'not-an-email',
        attendee_name: 'Casey Player',
        attendee_age_range: '18_plus'
    }).error);
    assert.ok(communityEventService.validateSignup({
        contact_email: 'casey@example.com',
        attendee_name: ['Casey Player', ''],
        attendee_age_range: ['18_plus', 'under_13']
    }).error);
    assert.ok(communityEventService.validateSignup({
        contact_email: 'casey@example.com',
        attendee_name: ['Casey Player', 'Second Player'],
        attendee_age_range: ['18_plus']
    }).error);
    assert.ok(communityEventService.validateSignup({
        contact_email: 'casey@example.com',
        attendee_name: 'Casey Player',
        attendee_age_range: 'adult'
    }).error);
    assert.ok(communityEventService.validateSignup({
        contact_email: 'casey@example.com',
        contact_phone: '555-CALL-NOW',
        attendee_name: 'Casey Player',
        attendee_age_range: '18_plus'
    }).error);
});
