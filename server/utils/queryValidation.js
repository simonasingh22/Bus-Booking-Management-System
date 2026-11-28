const { AppError } = require('./helpers');

const parsePagination = (query, { defaultLimit = 20, maxLimit = 100, maxOffset = 100000 } = {}) => {
  const readPositiveInteger = (value, fallback, field, maximum) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
      throw new AppError(`${field} must be a positive integer.`, 400);
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
      throw new AppError(`${field} is outside the supported range.`, 400);
    }
    return parsed;
  };

  const page = readPositiveInteger(query.page, 1, 'page', Number.MAX_SAFE_INTEGER);
  const limit = readPositiveInteger(query.limit, defaultLimit, 'limit', maxLimit);
  const skip = (page - 1) * limit;
  if (!Number.isSafeInteger(skip) || skip > maxOffset) {
    throw new AppError('Requested page is outside the supported range.', 400);
  }
  return { page, limit, skip };
};

const literalRegex = (value, { field = 'search', maxLength = 100, exact = false } = {}) => {
  if (typeof value !== 'string') {
    throw new AppError(`${field} must be a string.`, 400);
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new AppError(`${field} cannot exceed ${maxLength} characters.`, 400);
  }
  if (!normalized) return null;

  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(exact ? `^${escaped}$` : escaped, 'i');
};

const parseOptionalNumber = (value, { field, min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)) {
    throw new AppError(`${field} must be a valid number.`, 400);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new AppError(`${field} is outside the supported range.`, 400);
  }
  return parsed;
};

const parseOptionalBoolean = (value, field) => {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new AppError(`${field} must be true or false.`, 400);
};

module.exports = {
  parsePagination,
  literalRegex,
  parseOptionalNumber,
  parseOptionalBoolean,
};
