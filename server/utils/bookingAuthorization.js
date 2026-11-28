const { AppError } = require('./helpers');
const {
  getActiveOperatorCompanyId,
  assertOperatorOwnsBooking,
} = require('./operatorAuthorization');

const getAuthenticatedBookingFilter = (user) => {
  if (!user?._id) {
    throw new AppError('You are not logged in. Please log in to get access.', 401);
  }
  return { userId: user._id };
};

/**
 * Restrict customers to their own booking and operators to their company's
 * validated trip/bus ownership. A 404 conceals foreign records.
 */
const assertCanReadBooking = async (user, booking, operatorCompanyId) => {
  if (!user?._id) {
    throw new AppError('You are not logged in. Please log in to get access.', 401);
  }
  if (!booking) {
    throw new AppError('Booking not found.', 404);
  }

  if (user.role === 'admin') return;
  if (user.role === 'operator') {
    const operatorId = operatorCompanyId || await getActiveOperatorCompanyId(user);
    return assertOperatorOwnsBooking(operatorId, booking);
  }

  if (
    user.role === 'customer' &&
    String(booking.userId?._id || booking.userId) === String(user._id)
  ) {
    return;
  }

  throw new AppError('Booking not found.', 404);
};

/** Allow a customer to act only on their own booking; administrators may act on any. */
const assertCanManageBooking = async (user, booking, operatorCompanyId) => {
  if (!user?._id) {
    throw new AppError('You are not logged in. Please log in to get access.', 401);
  }
  if (!booking) {
    throw new AppError('Booking not found.', 404);
  }

  if (user.role === 'admin') return;
  if (user.role === 'operator') {
    const operatorId = operatorCompanyId || await getActiveOperatorCompanyId(user);
    return assertOperatorOwnsBooking(operatorId, booking);
  }
  if (
    user.role === 'customer' &&
    String(booking.userId?._id || booking.userId) === String(user._id)
  ) {
    return;
  }

  // Conceal another customer's booking and deny unsupported staff actions.
  throw new AppError('Booking not found.', 404);
};

module.exports = {
  getAuthenticatedBookingFilter,
  assertCanReadBooking,
  assertCanManageBooking,
};
