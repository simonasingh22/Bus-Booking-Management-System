const AuditLog = require('./AuditLog.model');
const mongoose = require('mongoose');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { parsePagination } = require('../../utils/queryValidation');

/**
 * @desc    Get audit trail logs with filtering and pagination
 * @route   GET /api/audit-logs
 * @access  Private (Admin or Operator)
 */
const getAuditLogs = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });

  const query = {};

  if (req.user.role === 'operator') {
    query.userId = req.user._id;
  } else if (req.query.userId) {
    if (typeof req.query.userId !== 'string' || !mongoose.isValidObjectId(req.query.userId)) {
      throw new AppError('userId must be a valid identifier.', 400);
    }
    query.userId = req.query.userId;
  }

  if (req.query.action) {
    if (typeof req.query.action !== 'string' || !AuditLog.schema.path('action').enumValues.includes(req.query.action)) {
      throw new AppError('action is not supported.', 400);
    }
    query.action = req.query.action;
  }

  if (req.query.entityType) {
    if (typeof req.query.entityType !== 'string' || !AuditLog.schema.path('entityType').enumValues.includes(req.query.entityType)) {
      throw new AppError('entityType is not supported.', 400);
    }
    query.entityType = req.query.entityType;
  }

  if (req.query.entityId) {
    if (typeof req.query.entityId !== 'string' || req.query.entityId.length > 100) {
      throw new AppError('entityId must be a string of at most 100 characters.', 400);
    }
    query.entityId = req.query.entityId;
  }

  const [logs, total] = await Promise.all([
    AuditLog.find(query).sort({ timestamp: -1 }).skip(skip).limit(limit),
    AuditLog.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Audit logs retrieved successfully.', {
    logs,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

/**
 * @desc    Get single audit log entry by ID
 * @route   GET /api/audit-logs/:id
 * @access  Private (Admin)
 */
const getAuditLogById = asyncHandler(async (req, res, next) => {
  const log = await AuditLog.findById(req.params.id);
  if (!log) {
    return next(new AppError('Audit log entry not found.', 404));
  }

  sendSuccess(res, 200, 'Audit log details retrieved.', { log });
});

module.exports = {
  getAuditLogs,
  getAuditLogById,
};
