const session = require('express-session');
const { pool } = require('./db');

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

class EmployeeSessionStore extends session.Store {
    get(sessionId, callback) {
        pool.execute(
            'SELECT session_data FROM employee_sessions WHERE session_id = ? AND expires_at > ?',
            [sessionId, Date.now()]
        ).then(([rows]) => {
            if (!rows.length) {
                callback(null, null);
                return;
            }

            callback(null, JSON.parse(rows[0].session_data));
        }).catch(callback);
    }

    set(sessionId, sessionData, callback) {
        const cookieExpiry = sessionData.cookie && sessionData.cookie.expires
            ? new Date(sessionData.cookie.expires).getTime()
            : Date.now() + SESSION_TTL_MS;
        const expiresAt = Number.isFinite(cookieExpiry) ? cookieExpiry : Date.now() + SESSION_TTL_MS;

        pool.execute(
            `INSERT INTO employee_sessions (session_id, expires_at, session_data)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at), session_data = VALUES(session_data)`,
            [sessionId, expiresAt, JSON.stringify(sessionData)]
        ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
    }

    touch(sessionId, sessionData, callback) {
        const cookieExpiry = sessionData.cookie && sessionData.cookie.expires
            ? new Date(sessionData.cookie.expires).getTime()
            : Date.now() + SESSION_TTL_MS;
        const expiresAt = Number.isFinite(cookieExpiry) ? cookieExpiry : Date.now() + SESSION_TTL_MS;

        pool.execute(
            'UPDATE employee_sessions SET expires_at = ? WHERE session_id = ?',
            [expiresAt, sessionId]
        ).then(() => callback && callback(null)).catch((error) => callback && callback(error));
    }

    destroy(sessionId, callback) {
        pool.execute('DELETE FROM employee_sessions WHERE session_id = ?', [sessionId])
            .then(() => callback && callback(null))
            .catch((error) => callback && callback(error));
    }
}

module.exports = EmployeeSessionStore;
