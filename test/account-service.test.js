const assert = require('node:assert/strict');
const test = require('node:test');
const accountService = require('../account-service');

const fixedDate = new Date('2027-01-01T12:00:00.000Z');

test('account registration validates adulthood, email, display name, and passphrase limits', () => {
    const valid = accountService.validateRegistration({
        email: '  Casey@example.com ',
        display_name: ' Casey   Player ',
        date_of_birth: '2009-01-01',
        age_attestation: 'yes',
        password: 'a sufficiently long passphrase'
    }, fixedDate);
    assert.deepEqual(valid.account, {
        email: 'casey@example.com',
        displayName: 'Casey Player',
        password: 'a sufficiently long passphrase'
    });
    assert.doesNotMatch(JSON.stringify(valid), /2009-01-01/);
    assert.match(accountService.validateRegistration({
        email: 'player@example.com',
        display_name: 'Player',
        date_of_birth: '2009-01-02',
        age_attestation: 'yes',
        password: 'a sufficiently long passphrase'
    }, fixedDate).error, /at least 18/);
    assert.match(accountService.validateRegistration({
        email: 'player@example.com',
        display_name: 'Player',
        date_of_birth: 'not-a-date',
        age_attestation: 'yes',
        password: 'a sufficiently long passphrase'
    }, fixedDate).error, /at least 18/);
    assert.match(accountService.validateRegistration({
        email: 'player@example.com',
        display_name: 'Player',
        date_of_birth: '2000-01-01',
        age_attestation: 'yes',
        password: 'short'
    }, fixedDate).error, /12 characters/);
    assert.match(accountService.validateRegistration({
        email: 'player@example.com',
        display_name: 'Player',
        date_of_birth: '2000-01-01',
        password: 'a sufficiently long passphrase'
    }, fixedDate).error, /Confirm that you are at least 18/);
    assert.match(accountService.validateRegistration({
        email: 'player@example.com',
        display_name: 'player@example.com',
        date_of_birth: '2000-01-01',
        age_attestation: 'yes',
        password: 'a sufficiently long passphrase'
    }, fixedDate).error, /not an email address or phone number/);
});

test('adult date validation rejects impossible and future dates', () => {
    assert.equal(accountService.isAdultDateOfBirth('2009-01-01', fixedDate), true);
    assert.equal(accountService.isAdultDateOfBirth('2009-01-02', fixedDate), false);
    assert.equal(accountService.isAdultDateOfBirth('2028-01-01', fixedDate), false);
    assert.equal(accountService.isAdultDateOfBirth('2009-02-30', fixedDate), false);
});

test('email encryption is randomized and only its keyed lookup value is deterministic', () => {
    const masterKey = accountService.getAccountEncryptionKey('cd'.repeat(32));
    assert.ok(masterKey);
    const first = accountService.protectEmail('casey@example.com', masterKey);
    const second = accountService.protectEmail('casey@example.com', masterKey);
    assert.notEqual(first.encryptedEmail, second.encryptedEmail);
    assert.equal(first.emailLookupHash, second.emailLookupHash);
    assert.doesNotMatch(first.encryptedEmail, /casey@example\.com/i);
    assert.equal(accountService.revealEmail(first.encryptedEmail, masterKey), 'casey@example.com');
    assert.throws(() => accountService.revealEmail(first.encryptedEmail, Buffer.alloc(32)));
    assert.equal(accountService.getAccountEncryptionKey('not-a-key'), null);
});

test('verification tokens are random and only a fixed-length digest is suitable for storage', () => {
    const first = accountService.createVerificationToken();
    const second = accountService.createVerificationToken();
    assert.match(first.token, /^[a-f0-9]{64}$/);
    assert.notEqual(first.token, second.token);
    assert.equal(accountService.hashVerificationToken(first.token), first.tokenHash);
    assert.equal(accountService.hashVerificationToken('invalid'), null);
});
