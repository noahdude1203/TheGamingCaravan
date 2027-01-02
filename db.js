require('dotenv').config();

const mysql = require('mysql2/promise');

if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL must be configured before starting the application.');
}

const pool = mysql.createPool(process.env.DATABASE_URL);

async function initializeDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS employees (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            email VARCHAR(254) NOT NULL UNIQUE,
            password_hash VARCHAR(255) NOT NULL,
            role VARCHAR(32) NOT NULL DEFAULT 'staff',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_accounts (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            encrypted_email TEXT NOT NULL,
            email_lookup_hash CHAR(64) NOT NULL UNIQUE,
            password_hash VARCHAR(255) NOT NULL,
            display_name VARCHAR(80) NOT NULL,
            age_verified_at TIMESTAMP NULL,
            email_verified_at TIMESTAMP NULL,
            email_verification_token_hash CHAR(64) NULL UNIQUE,
            email_verification_expires_at DATETIME NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS board_games (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            title VARCHAR(160) NOT NULL,
            description TEXT NOT NULL,
            min_players SMALLINT UNSIGNED NULL,
            max_players SMALLINT UNSIGNED NULL,
            recommended_players SMALLINT UNSIGNED NULL,
            min_play_minutes SMALLINT UNSIGNED NULL,
            max_play_minutes SMALLINT UNSIGNED NULL,
            complexity_weight DECIMAL(2,1) NULL,
            genres_json TEXT NULL,
            image_path VARCHAR(255) NULL,
            is_featured BOOLEAN NOT NULL DEFAULT FALSE,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    const [gameColumns] = await pool.query('SHOW COLUMNS FROM board_games');
    const existingGameColumns = new Set(gameColumns.map((column) => column.Field));
    const newGameColumns = [
        ['min_players', 'SMALLINT UNSIGNED NULL'],
        ['max_players', 'SMALLINT UNSIGNED NULL'],
        ['recommended_players', 'SMALLINT UNSIGNED NULL'],
        ['min_play_minutes', 'SMALLINT UNSIGNED NULL'],
        ['max_play_minutes', 'SMALLINT UNSIGNED NULL'],
        ['complexity_weight', 'DECIMAL(2,1) NULL'],
        ['genres_json', 'TEXT NULL'],
        ['image_path', 'VARCHAR(255) NULL'],
        ['is_active', 'BOOLEAN NOT NULL DEFAULT TRUE']
    ];

    for (const [columnName, columnDefinition] of newGameColumns) {
        if (!existingGameColumns.has(columnName)) {
            await pool.query(`ALTER TABLE board_games ADD COLUMN ${columnName} ${columnDefinition}`);
        }
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS scheduled_events (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            title VARCHAR(160) NOT NULL,
            event_type VARCHAR(100) NOT NULL DEFAULT '',
            starts_at DATETIME NOT NULL,
            ends_at DATETIME NULL,
            location VARCHAR(255) NOT NULL DEFAULT '',
            notes TEXT NOT NULL,
            status VARCHAR(32) NOT NULL DEFAULT 'confirmed',
            booking_request_id INT UNSIGNED NULL,
            initial_deposit DECIMAL(10,2) NULL,
            deposit_paid BOOLEAN NOT NULL DEFAULT FALSE,
            final_price DECIMAL(10,2) NULL,
            payment_notes TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    const [scheduledEventColumns] = await pool.query('SHOW COLUMNS FROM scheduled_events');
    const scheduledEventColumnNames = new Set(scheduledEventColumns.map((column) => column.Field));
    const scheduledEventMigrations = [
        ['booking_request_id', 'INT UNSIGNED NULL'],
        ['initial_deposit', 'DECIMAL(10,2) NULL'],
        ['deposit_paid', 'BOOLEAN NOT NULL DEFAULT FALSE'],
        ['final_price', 'DECIMAL(10,2) NULL'],
        ['payment_notes', 'TEXT NOT NULL']
    ];
    for (const [columnName, columnDefinition] of scheduledEventMigrations) {
        if (!scheduledEventColumnNames.has(columnName)) {
            await pool.query(`ALTER TABLE scheduled_events ADD COLUMN ${columnName} ${columnDefinition}`);
        }
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_events (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            scheduled_event_id INT UNSIGNED NOT NULL UNIQUE,
            description TEXT NOT NULL,
            capacity SMALLINT UNSIGNED NOT NULL,
            price_per_person DECIMAL(10,2) NOT NULL DEFAULT 0,
            allow_threads BOOLEAN NOT NULL DEFAULT FALSE,
            created_by INT UNSIGNED NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT community_events_schedule
                FOREIGN KEY (scheduled_event_id) REFERENCES scheduled_events(id),
            CONSTRAINT community_events_employee
                FOREIGN KEY (created_by) REFERENCES employees(id)
        ) ENGINE=InnoDB
    `);

    const [communityEventColumns] = await pool.query('SHOW COLUMNS FROM community_events');
    const communityEventColumnNames = new Set(communityEventColumns.map((column) => column.Field));
    if (!communityEventColumnNames.has('price_per_person')) {
        await pool.query(
            'ALTER TABLE community_events ADD COLUMN price_per_person DECIMAL(10,2) NOT NULL DEFAULT 0'
        );
    }
    if (!communityEventColumnNames.has('allow_threads')) {
        await pool.query(
            'ALTER TABLE community_events ADD COLUMN allow_threads BOOLEAN NOT NULL DEFAULT FALSE'
        );
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_event_signups (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            community_event_id INT UNSIGNED NOT NULL,
            contact_name VARCHAR(160) NOT NULL,
            contact_email VARCHAR(254) NOT NULL,
            contact_phone VARCHAR(32) NULL,
            attendee_count SMALLINT UNSIGNED NOT NULL DEFAULT 1,
            age_ranges_json TEXT NULL,
            attendees_json TEXT NULL,
            status VARCHAR(16) NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY community_event_signup_email (community_event_id, contact_email),
            INDEX community_event_signup_status (community_event_id, status),
            CONSTRAINT community_event_signups_event
                FOREIGN KEY (community_event_id) REFERENCES community_events(id)
        ) ENGINE=InnoDB
    `);

    const [communitySignupColumns] = await pool.query('SHOW COLUMNS FROM community_event_signups');
    const communitySignupColumnNames = new Set(communitySignupColumns.map((column) => column.Field));
    const communitySignupMigrations = [
        ['attendee_count', 'SMALLINT UNSIGNED NOT NULL DEFAULT 1'],
        ['age_ranges_json', 'TEXT NULL'],
        ['attendees_json', 'TEXT NULL'],
        ['contact_phone', 'VARCHAR(32) NULL']
    ];
    for (const [columnName, columnDefinition] of communitySignupMigrations) {
        if (!communitySignupColumnNames.has(columnName)) {
            await pool.query(`ALTER TABLE community_event_signups ADD COLUMN ${columnName} ${columnDefinition}`);
        }
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_event_discussion_posts (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            community_event_id INT UNSIGNED NOT NULL,
            parent_post_id BIGINT UNSIGNED NULL,
            post_type VARCHAR(16) NOT NULL,
            display_name VARCHAR(80) NOT NULL,
            body VARCHAR(1000) NOT NULL,
            game_id INT UNSIGNED NULL,
            genre VARCHAR(60) NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX community_discussion_event_created (community_event_id, created_at, id),
            INDEX community_discussion_parent_created (parent_post_id, created_at, id),
            CONSTRAINT community_discussion_event
                FOREIGN KEY (community_event_id) REFERENCES community_events(id) ON DELETE CASCADE,
            CONSTRAINT community_discussion_parent
                FOREIGN KEY (parent_post_id) REFERENCES community_event_discussion_posts(id) ON DELETE CASCADE,
            CONSTRAINT community_discussion_game
                FOREIGN KEY (game_id) REFERENCES board_games(id) ON DELETE SET NULL
        ) ENGINE=InnoDB
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS booking_calendar_days (
            event_date DATE NOT NULL PRIMARY KEY,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS booking_blackouts (
            event_date DATE NOT NULL PRIMARY KEY,
            note VARCHAR(255) NOT NULL DEFAULT '',
            blocked_by INT UNSIGNED NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT booking_blackouts_employee
                FOREIGN KEY (blocked_by) REFERENCES employees(id)
        ) ENGINE=InnoDB
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS booking_requests (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            contact_name VARCHAR(160) NOT NULL,
            contact_email VARCHAR(254) NOT NULL,
            contact_phone VARCHAR(40) NOT NULL DEFAULT '',
            guest_count SMALLINT UNSIGNED NOT NULL,
            venue VARCHAR(255) NOT NULL,
            event_date DATE NOT NULL,
            start_time TIME NOT NULL,
            duration_hours SMALLINT UNSIGNED NOT NULL,
            food_requested BOOLEAN NOT NULL DEFAULT FALSE,
            food_details TEXT NOT NULL,
            game_preference VARCHAR(24) NOT NULL,
            game_ids_json TEXT NOT NULL,
            genres_json TEXT NOT NULL,
            additional_details TEXT NOT NULL,
            estimate_low DECIMAL(10,2) NOT NULL,
            estimate_high DECIMAL(10,2) NOT NULL,
            status VARCHAR(24) NOT NULL DEFAULT 'pending',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX booking_requests_date_status (event_date, status),
            INDEX booking_requests_slot (event_date, start_time)
        ) ENGINE=InnoDB
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS employee_sessions (
            session_id VARCHAR(128) NOT NULL PRIMARY KEY,
            expires_at BIGINT UNSIGNED NOT NULL,
            session_data MEDIUMTEXT NOT NULL,
            INDEX employee_sessions_expiration (expires_at)
        ) ENGINE=InnoDB
    `);

    await pool.execute('DELETE FROM employee_sessions WHERE expires_at <= ?', [Date.now()]);
}

module.exports = { pool, initializeDatabase };
