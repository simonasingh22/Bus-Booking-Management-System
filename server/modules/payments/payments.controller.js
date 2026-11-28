const crypto = require('crypto');
const Payment = require('./Payment.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const Booking = require('../bookings/Booking.model');
const {
  getActiveOperatorCompanyId,
  assertOperatorOwnsBooking,
} = require('../../utils/operatorAuthorization');

const assertCanAccessPayment = async (user, payment, operatorCompanyId) => {
  if (!user?._id) {
    throw new AppError('You are not logged in. Please log in to get access.', 401);
  }
  if (!payment) {
    throw new AppError('Payment record not found.', 404);
  }
  if (user.role === 'admin') return;
  if (user.role === 'operator') {
    const operatorId = operatorCompanyId || await getActiveOperatorCompanyId(user);
    const booking = payment.bookingId
      ? await Booking.findById(payment.bookingId._id || payment.bookingId)
      : null;
    return assertOperatorOwnsBooking(operatorId, booking);
  }
  if (String(payment.userId?._id || payment.userId) !== String(user._id)) {
    throw new AppError('Payment record not found.', 404);
  }
};

const isValidRazorpaySignature = (orderId, paymentId, signature, secret) => {
  if (!orderId || !paymentId || !signature || !secret || secret === 'placeholder_secret') return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  if (expected.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
};

/**
 * @desc    Create Razorpay Order (Test Mode)
 * @route   POST /api/payments/create-order
 * @access  Private
 */
const createOrder = asyncHandler(async (req, res, next) => {
  const { amount, currency = 'INR', bookingId, receipt } = req.body;

  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    return next(new AppError('Please provide a valid payment amount.', 400));
  }

  if (bookingId) {
    const booking = await Booking.findById(bookingId);
    if (!booking || String(booking.userId) !== String(req.user._id)) {
      return next(new AppError('Booking not found.', 404));
    }
    if (booking.bookingStatus !== 'pending' || Number(booking.totalAmount) !== Number(amount)) {
      return next(new AppError('Payment amount does not match the pending booking.', 400));
    }
  }

  const amountInPaise = Math.round(Number(amount) * 100);
  const orderReceipt = receipt || `rcpt_${Date.now()}`;

  const keyId = process.env.RAZORPAY_KEY_ID || 'rzp_test_placeholder';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || 'placeholder_secret';

  let orderId = `order_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
  let gateway = 'test_simulation';

  // If live/real test credentials provided (not placeholder), try calling Razorpay API
  if (keyId.startsWith('rzp_test_') && keyId !== 'rzp_test_placeholder') {
    try {
      const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${basicAuth}`,
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency,
          receipt: orderReceipt,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        if (!data?.id) {
          return next(new AppError('Razorpay order creation failed.', 502));
        }
        orderId = data.id;
        gateway = 'razorpay';
      } else {
        return next(new AppError('Razorpay order creation failed.', 502));
      }
    } catch {
      return next(new AppError('Razorpay order creation failed.', 502));
    }
  }

  const paymentDoc = await Payment.findOneAndUpdate(
    { razorpayOrderId: orderId, userId: req.user._id },
    {
      $setOnInsert: {
        ...(bookingId ? { bookingId } : {}),
        userId: req.user._id,
        amount: Number(amount),
        currency,
        gateway,
        razorpayOrderId: orderId,
        status: 'created',
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true }
  );

  await logAuditAction({
    req,
    action: 'PAYMENT_INITIATED',
    entityType: 'Payment',
    entityId: orderId,
    details: { amount, currency, orderId, bookingId },
  });

  sendSuccess(res, 201, 'Razorpay order created successfully.', {
    orderId,
    amount: amountInPaise,
    currency,
    keyId,
    receipt: orderReceipt,
    paymentId: paymentDoc?._id,
  });
});

/**
 * @desc    Verify Razorpay payment signature and capture payment
 * @route   POST /api/payments/verify
 * @access  Private
 */
const verifyPayment = asyncHandler(async (req, res, next) => {
  const {
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    bookingId,
    isSimulation = false,
  } = req.body;

  if (!razorpayOrderId || !razorpayPaymentId) {
    return next(new AppError('Please provide razorpayOrderId and razorpayPaymentId.', 400));
  }

  // Bind verification to the authenticated user's order before signature or
  // simulation handling. The client flag alone never establishes simulation.
  let payment = await Payment.findOne({ razorpayOrderId, userId: req.user._id });
  if (!payment) {
    return next(new AppError('Payment order was not found for this account.', 404));
  }

  if (req.user.role === 'operator') {
    if (!payment.bookingId) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
    const operatorLinkedBooking = await Booking.findById(payment.bookingId);
    try {
      await assertOperatorOwnsBooking(req.operatorCompanyId, operatorLinkedBooking);
    } catch (error) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
  }

  if (bookingId) {
    const requestedBooking = await Booking.findById(bookingId).select('userId tripId busId operatorId');
    if (
      !requestedBooking ||
      (req.user.role === 'operator'
        ? String(payment.bookingId) !== String(bookingId)
        : String(requestedBooking.userId) !== String(req.user._id)) ||
      (payment.bookingId && String(payment.bookingId) !== String(bookingId))
    ) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
    if (req.user.role === 'operator') {
      try {
        await assertOperatorOwnsBooking(req.operatorCompanyId, requestedBooking);
      } catch (error) {
        return next(new AppError('Payment order was not found for this account.', 404));
      }
    }
  }

  if (payment.bookingId && req.user.role !== 'operator') {
    const linkedBooking = await Booking.findById(payment.bookingId).select('userId');
    if (!linkedBooking || String(linkedBooking.userId) !== String(req.user._id)) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
  }

  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  const isSimulationPayment = payment.gateway === 'test_simulation';
  const isValid = isSimulationPayment
    ? isSimulation === true
    : isSimulation !== true && isValidRazorpaySignature(razorpayOrderId, razorpayPaymentId, razorpaySignature, keySecret);

  if (!isValid) {
    await logAuditAction({
      req,
      action: 'PAYMENT_FAILED',
      entityType: 'Payment',
      entityId: razorpayOrderId,
      details: { reason: 'Invalid signature', razorpayPaymentId },
    });
    return next(new AppError('Payment signature verification failed.', 400));
  }

  // 2. Update Payment Document. Repeated verification returns the same payment.
  if (payment.status === 'refunded') {
    return next(new AppError('This payment has already been refunded.', 409));
  }

  if (payment.status !== 'captured') {
    payment.status = 'captured';
    // Preserve the server-side gateway classification established at order creation.
    payment.razorpayPaymentId = razorpayPaymentId;
    payment.razorpaySignature = razorpaySignature || null;
    await payment.save();
  }

  await logAuditAction({
    req,
    action: 'PAYMENT_SUCCESS',
    entityType: 'Payment',
    entityId: razorpayPaymentId,
    details: { orderId: razorpayOrderId, bookingId },
  });

  sendSuccess(res, 200, 'Payment verified and captured successfully.', {
    verified: true,
    paymentId: razorpayPaymentId,
    orderId: razorpayOrderId,
    status: 'captured',
  });
});

/**
 * @desc    Get payment receipt and audit details
 * @route   GET /api/payments/:id
 * @access  Private
 */
const getPaymentById = asyncHandler(async (req, res, next) => {
  const payment = await Payment.findById(req.params.id)
    .populate('bookingId', 'pnr totalAmount userId')
    .populate('userId', 'name email');

  if (!payment) {
    return next(new AppError('Payment record not found.', 404));
  }

  try {
    await assertCanAccessPayment(req.user, payment, req.operatorCompanyId);
  } catch (error) {
    return next(error);
  }

  if (req.user.role === 'customer') {
    const paymentRecord = payment.toObject ? payment.toObject() : payment;
    const booking = paymentRecord.bookingId;
    if (booking) {
      const linkedBooking = await Booking.findById(booking._id || booking).select('userId');
      if (!linkedBooking || String(linkedBooking.userId) !== String(req.user._id)) {
        return next(new AppError('Payment record not found.', 404));
      }
    }
    sendSuccess(res, 200, 'Payment details retrieved.', {
      payment: {
        _id: paymentRecord._id,
        bookingId: booking && typeof booking === 'object'
          ? { _id: booking._id, pnr: booking.pnr, totalAmount: booking.totalAmount }
          : booking,
        amount: paymentRecord.amount,
        currency: paymentRecord.currency,
        status: paymentRecord.status,
        refund: paymentRecord.refund,
        createdAt: paymentRecord.createdAt,
        updatedAt: paymentRecord.updatedAt,
      },
    });
    return;
  }

  sendSuccess(res, 200, 'Payment details retrieved.', { payment });
});

module.exports = {
  createOrder,
  verifyPayment,
  getPaymentById,
  isValidRazorpaySignature,
  assertCanAccessPayment,
};
