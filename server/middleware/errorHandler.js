/**
 * Global error handler middleware.
 * Always mounted last in the Express middleware chain.
 */
const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal Server Error';

  if (err.type === 'entity.too.large') {
    statusCode = 413;
    message = 'Request body is too large.';
  } else if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Request body contains invalid JSON.';
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    statusCode = 400;
    const fields = Object.keys(err.errors || {});
    message = fields.length ? `Validation failed for: ${fields.join(', ')}.` : 'Request validation failed.';
  }

  // Mongoose duplicate key error
  if (err.code === 11000) {
    statusCode = 409;
    const field = Object.keys(err.keyValue || {})[0] || 'field';
    message = `Duplicate value for ${field}. Please use a different value.`;
  }

  // Mongoose cast error (invalid ObjectId)
  if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid ${err.path || 'request'} value.`;
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    message = 'Invalid token. Please log in again.';
  }
  if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Token expired. Please log in again.';
  }

  const isMappedError = err.isOperational ||
    err.name === 'ValidationError' ||
    err.name === 'CastError' ||
    err.name === 'JsonWebTokenError' ||
    err.name === 'TokenExpiredError' ||
    err.code === 11000 ||
    err.type === 'entity.too.large' ||
    err.type === 'entity.parse.failed';
  if (!isMappedError || (statusCode >= 500 && !err.isOperational)) {
    statusCode = statusCode >= 400 && statusCode < 500 && isMappedError ? statusCode : 500;
    message = 'Internal server error.';
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack }),
  });
};

module.exports = errorHandler;
