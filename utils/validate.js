// utils/validate.js
// Form validation used by the server (never trust the browser alone).

// Trim a text value and limit its length. Non-text becomes an empty string.
function clean(value, max = 255) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isEmail(value) {
  return typeof value === 'string' && value.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

// Remove spaces and dashes from a phone number
function normalizePhone(value) {
  return typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
}

// Pakistani mobile numbers: 03001234567 or +923001234567
function isPhone(value) {
  return /^(\+92|0)3\d{9}$/.test(normalizePhone(value));
}

function isName(value) {
  return typeof value === 'string' && /^[A-Za-z\u0600-\u06FF .'-]{2,50}$/.test(value);
}

// At least 8 characters, with at least one letter and one number
function isStrongPassword(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 72 &&
    /[A-Za-z]/.test(value) && /\d/.test(value);
}

module.exports = { clean, isEmail, normalizePhone, isPhone, isName, isStrongPassword };