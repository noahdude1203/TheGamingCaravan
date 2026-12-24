require('dotenv').config();

const bcrypt = require('bcryptjs');
const readline = require('readline');
const { pool, initializeDatabase } = require('../db');

function ask(question) {
    const terminal = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    return new Promise((resolve) => {
        terminal.question(question, (answer) => {
            terminal.close();
            resolve(answer);
        });
    });
}

function askHidden(question) {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
        return Promise.reject(new Error('Create employee accounts from an interactive terminal.'));
    }

    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdout.write(question);

    return new Promise((resolve, reject) => {
        let password = '';

        function finish(error) {
            process.stdin.removeListener('keypress', onKeypress);
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdout.write('\n');
            if (error) {
                reject(error);
            } else {
                resolve(password);
            }
        }

        function onKeypress(character, key) {
            if (key && key.ctrl && key.name === 'c') {
                finish(new Error('Account creation cancelled.'));
            } else if (key && key.name === 'return') {
                finish();
            } else if (key && key.name === 'backspace') {
                password = Array.from(password).slice(0, -1).join('');
            } else if (character && !key.ctrl && !key.meta) {
                password += character;
            }
        }

        process.stdin.on('keypress', onKeypress);
    });
}

async function createEmployee() {
    await initializeDatabase();

    const email = (process.argv[2] || await ask('Employee email: ')).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        throw new Error('Enter a valid email address (up to 254 characters).');
    }

    const password = await askHidden('Password (12-72 characters, input hidden): ');
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
        throw new Error('Use a password between 12 and 72 bytes long.');
    }

    const confirmation = await askHidden('Confirm password: ');
    if (password !== confirmation) {
        throw new Error('The passwords did not match.');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await pool.execute(
        "INSERT INTO employees (email, password_hash, role) VALUES (?, ?, 'admin')",
        [email, passwordHash]
    );
    console.log(`Created employee account for ${email}.`);
}

createEmployee()
    .catch((error) => {
        console.error('Could not create employee account:', error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
