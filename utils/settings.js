// utils/settings.js
// Reads the "settings" table and works out: is the restaurant open? is it the weekend?
const { pool } = require('../config/db');

// Returns an object like { restaurant_name: '...', open_time: '09:00', ... }
async function getSettings(db = pool) {
  const [rows] = await db.query('SELECT setting_key, setting_value FROM settings');
  const settings = {};
  rows.forEach((r) => { settings[r.setting_key] = r.setting_value; });
  return settings;
}

// "09:30" -> 570 minutes after midnight. "24:00" -> 1440.
function toMinutes(text, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text || '');
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

// Works out the restaurant status for a given moment (default = right now)
function getStatus(settings, now = new Date()) {
  const open = toMinutes(settings.open_time, 540);
  let close = toMinutes(settings.close_time, 1440);
  if (close === 0) close = 1440;               // 00:00 means midnight at the end of the day

  const current = now.getHours() * 60 + now.getMinutes();
  const enforce = settings.enforce_opening_hours === '1';
  const isOpen = !enforce || (current >= open && current < close);

  const day = now.getDay();                    // 0 = Sunday, 6 = Saturday
  const isWeekend = day === 0 || day === 6;
  const weekendPercent = Number(settings.weekend_discount_percent) || 0;

  return {
    isOpen,
    isWeekend,
    discountPercent: isWeekend ? weekendPercent : 0
  };
}

module.exports = { getSettings, getStatus };