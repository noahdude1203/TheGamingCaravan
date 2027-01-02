process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'mysql://test:test@127.0.0.1:3306/test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-at-least-32-bytes-long';
process.env.ACCOUNT_ENCRYPTION_KEY = process.env.ACCOUNT_ENCRYPTION_KEY || 'ab'.repeat(32);
process.env.PORT = '0';

const assert = require('node:assert/strict');
const test = require('node:test');
const database = require('../db');
const { app, startServer } = require('../server');

test('HTTP listener starts before database initialization completes', async (t) => {
    database.pool.query = () => new Promise(() => {});

    const server = startServer();
    t.after(async () => {
        await new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
        await database.pool.end();
    });

    await new Promise((resolve) => server.once('listening', resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '5');
    assert.match(await response.text(), /application is starting/i);
});
