const crypto = require('node:crypto');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateDisplayName(value) {
    const displayName = typeof value === 'string'
        ? value.trim().replace(/\s+/g, ' ')
        : '';
    if (!displayName || displayName.length > 80 || /[\u0000-\u001f\u007f]/.test(displayName)) {
        return { error: 'Enter a display name of 1 to 80 characters.' };
    }
    const phoneLikeName = /^\+?[\d\s().-]+$/.test(displayName) &&
        displayName.replace(/\D/g, '').length >= 7;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(displayName) || phoneLikeName) {
        return { error: 'Choose a display name that is not an email address or phone number.' };
    }
    return { displayName };
}

function isAdultDateOfBirth(value, now = new Date()) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const birthDate = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(birthDate.getTime()) || birthDate.toISOString().slice(0, 10) !== value) {
        return false;
    }
    const latestAdultBirthDate = new Date(Date.UTC(
        now.getUTCFullYear() - 18,
        now.getUTCMonth(),
        now.getUTCDate()
    ));
    return birthDate <= latestAdultBirthDate;
}

function validateRegistration(body, now = new Date()) {
    body = body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const { displayName, error: displayNameError } = validateDisplayName(body.display_name);

    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
        return { error: 'Enter a valid email address.' };
    }
    if (displayNameError) return { error: displayNameError };
    if (Array.from(password).length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
        return { error: 'Use a password with at least 12 characters and no more than 72 UTF-8 bytes.' };
    }
    if (!isAdultDateOfBirth(body.date_of_birth, now)) {
        return { error: 'You must be at least 18 years old to create an account.' };
    }
    if (body.age_attestation !== 'yes') {
        return { error: 'Confirm that you are at least 18 years old and that your date of birth is accurate.' };
    }
    return { account: { email, password, displayName } };
}

function createVerificationToken() {
    const token = crypto.randomBytes(32).toString('hex');
    return { token, tokenHash: hashVerificationToken(token) };
}

function getAccountEncryptionKey(value) {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) return null;
    return Buffer.from(value, 'hex');
}

function protectEmail(email, masterKey) {
    const encryptionKey = crypto.createHmac('sha256', masterKey)
        .update('thegamingcaravan:account-email-encryption')
        .digest();
    const lookupKey = crypto.createHmac('sha256', masterKey)
        .update('thegamingcaravan:account-email-lookup')
        .digest();
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, nonce);
    const ciphertext = Buffer.concat([cipher.update(email, 'utf8'), cipher.final()]);
    const encryptedEmail = [
        nonce.toString('hex'),
        cipher.getAuthTag().toString('hex'),
        ciphertext.toString('hex')
    ].join('.');
    const emailLookupHash = crypto.createHmac('sha256', lookupKey)
        .update(email, 'utf8')
        .digest('hex');
    return { encryptedEmail, emailLookupHash };
}

function revealEmail(encryptedEmail, masterKey) {
    if (typeof encryptedEmail !== 'string') throw new Error('Stored account email is invalid.');
    const [nonceHex, tagHex, ciphertextHex] = encryptedEmail.split('.');
    if (!/^[a-f0-9]{24}$/.test(nonceHex || '') ||
        !/^[a-f0-9]{32}$/.test(tagHex || '') ||
        !/^(?:[a-f0-9]{2})+$/i.test(ciphertextHex || '')) {
        throw new Error('Stored account email is invalid.');
    }
    const encryptionKey = crypto.createHmac('sha256', masterKey)
        .update('thegamingcaravan:account-email-encryption')
        .digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(nonceHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([
        decipher.update(Buffer.from(ciphertextHex, 'hex')),
        decipher.final()
    ]).toString('utf8');
}

function hashVerificationToken(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

module.exports = {
    createVerificationToken,
    getAccountEncryptionKey,
    hashVerificationToken,
    isAdultDateOfBirth,
    protectEmail,
    revealEmail,
    validateDisplayName,
    validateRegistration
};
