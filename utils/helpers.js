// utils/helpers.js
// Small helpers used by many route files.

// Express 4 does not catch errors inside async functions by itself.
// Wrap every async route with asyncHandler(...) so errors reach our error handler.
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Round money to 2 decimals (avoids 0.1 + 0.2 = 0.30000000000000004)
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// An error that carries an HTTP status code, e.g.  throw new HttpError(400, 'Cart is empty');
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { asyncHandler, round2, HttpError };