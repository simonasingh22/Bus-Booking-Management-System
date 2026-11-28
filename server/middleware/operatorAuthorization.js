const { asyncHandler } = require('../utils/helpers');
const { getActiveOperatorCompanyId } = require('../utils/operatorAuthorization');

const requireOperatorCompany = asyncHandler(async (req, res, next) => {
  if (req.user?.role === 'operator') {
    req.operatorCompanyId = await getActiveOperatorCompanyId(req.user);
  }
  next();
});

module.exports = { requireOperatorCompany };
