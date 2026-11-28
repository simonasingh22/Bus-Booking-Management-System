const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const User = require('../modules/users/User.model');
const Operator = require('../modules/operators/Operator.model');
const AuditLog = require('../modules/auditLogs/AuditLog.model');
const { register } = require('../modules/auth/auth.controller');
const { assignOperator } = require('../modules/users/users.controller');

const stub = (t, object, key, replacement) => {
  const original = object[key];
  object[key] = replacement;
  t.after(() => { object[key] = original; });
};

const invoke = (handler, req) => new Promise((resolve) => {
  const res = {
    statusCode: 200,
    cookie() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { resolve({ statusCode: this.statusCode, body }); return this; },
  };
  handler(req, res, (error) => resolve({ error }));
});

const request = (role, userId, body, params = {}) => ({
  user: { _id: userId, role, name: 'Admin User' },
  params,
  body,
  headers: {},
  socket: { remoteAddress: '127.0.0.1' },
});

describe('Customer registration and admin operator provisioning', () => {
  it('always registers a customer and ignores submitted privilege and company fields', async (t) => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'phase12a1-test-secret-with-at-least-32-bytes';
    t.after(() => {
      if (previousSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previousSecret;
    });

    let createdData;
    stub(t, User, 'findOne', async () => null);
    stub(t, User, 'create', async (data) => {
      createdData = data;
      return { _id: '65f123456789abcdef123456', toObject: () => ({ ...data, _id: '65f123456789abcdef123456' }) };
    });
    stub(t, AuditLog, 'create', async () => ({}));

    for (const role of ['customer', 'operator', 'admin']) {
      const result = await invoke(register, {
        body: {
          name: 'Sample Customer',
          email: `${role}@example.com`,
          password: 'Password@123',
          phone: '9876543210',
          role,
          operatorId: '65f123456789abcdef123456',
          operatorName: 'Unverified Company',
          operatorLicense: 'UNVERIFIED',
          companyDetails: { isApproved: true },
        },
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
      });

      assert.strictEqual(result.statusCode, 201);
      assert.strictEqual(result.body.data.user.role, 'customer');
      assert.strictEqual(createdData.role, 'customer');
      assert.strictEqual(createdData.operatorId, undefined);
      assert.deepStrictEqual(Object.keys(createdData).sort(), ['email', 'name', 'password', 'phone', 'role']);
    }
  });

  it('allows an admin to assign an existing user to an active operator without exposing sensitive fields', async (t) => {
    const userId = '65f123456789abcdef123456';
    const operatorId = '65f123456789abcdef123457';
    const target = { _id: userId, role: 'customer' };
    const sensitiveUser = {
      _id: userId,
      name: 'Operator User',
      email: 'operator@example.com',
      role: 'operator',
      operatorId,
      password: 'password-hash',
      passwordResetToken: 'reset-token',
      passwordResetExpires: new Date(),
      toObject() {
        return {
          _id: this._id,
          name: this.name,
          email: this.email,
          role: this.role,
          operatorId: this.operatorId,
          password: this.password,
          passwordResetToken: this.passwordResetToken,
          passwordResetExpires: this.passwordResetExpires,
        };
      },
    };

    stub(t, User, 'findById', async () => target);
    stub(t, Operator, 'findOne', async (filter) => filter.isActive ? { _id: operatorId, isActive: true } : null);
    stub(t, User, 'findOneAndUpdate', (filter, update, options) => {
      assert.strictEqual(String(filter._id), userId);
      assert.deepStrictEqual(update, { $set: { role: 'operator', operatorId } });
      assert.strictEqual(options.new, true);
      assert.strictEqual(options.runValidators, true);
      return { select: async (projection) => {
        assert.match(projection, /passwordResetToken/);
        return sensitiveUser;
      } };
    });
    stub(t, AuditLog, 'create', async () => ({}));

    const result = await invoke(
      assignOperator,
      request('admin', '65f123456789abcdef123458', { operatorId }, { id: userId })
    );

    assert.strictEqual(result.statusCode, 200);
    assert.strictEqual(result.body.data.user.role, 'operator');
    assert.strictEqual(result.body.data.user.operatorId, operatorId);
    assert.strictEqual('password' in result.body.data.user, false);
    assert.strictEqual('passwordResetToken' in result.body.data.user, false);
    assert.strictEqual('passwordResetExpires' in result.body.data.user, false);
  });

  it('denies customers, operators, and administrator self-assignment', async () => {
    const operatorId = '65f123456789abcdef123457';
    for (const role of ['customer', 'operator']) {
      const result = await invoke(
        assignOperator,
        request(role, '65f123456789abcdef123458', { operatorId }, { id: '65f123456789abcdef123456' })
      );
      assert.strictEqual(result.error?.statusCode, 403);
    }

    const selfResult = await invoke(
      assignOperator,
      request('admin', '65f123456789abcdef123456', { operatorId }, { id: '65f123456789abcdef123456' })
    );
    assert.strictEqual(selfResult.error?.statusCode, 403);
  });

  it('rejects malformed IDs, missing users, admins as targets, and inactive operators', async (t) => {
    const userId = '65f123456789abcdef123456';
    const operatorId = '65f123456789abcdef123457';
    const adminReq = (id, opId) => request('admin', '65f123456789abcdef123458', { operatorId: opId }, { id });

    const invalidId = await invoke(assignOperator, adminReq('not-an-id', operatorId));
    assert.strictEqual(invalidId.error?.statusCode, 400);
    const invalidOperatorId = await invoke(assignOperator, adminReq(userId, 'not-an-id'));
    assert.strictEqual(invalidOperatorId.error?.statusCode, 400);

    stub(t, User, 'findById', async () => null);
    stub(t, Operator, 'findOne', async () => ({ _id: operatorId, isActive: true }));
    const missingUser = await invoke(assignOperator, adminReq(userId, operatorId));
    assert.strictEqual(missingUser.error?.statusCode, 404);
  });

  it('rejects inactive operators and does not reassign administrator accounts', async (t) => {
    const userId = '65f123456789abcdef123456';
    const operatorId = '65f123456789abcdef123457';
    stub(t, User, 'findById', async () => ({ _id: userId, role: 'customer' }));
    stub(t, Operator, 'findOne', async () => null);

    const inactive = await invoke(
      assignOperator,
      request('admin', '65f123456789abcdef123458', { operatorId }, { id: userId })
    );
    assert.strictEqual(inactive.error?.statusCode, 404);

    stub(t, User, 'findById', async () => ({ _id: userId, role: 'admin' }));
    stub(t, Operator, 'findOne', async () => ({ _id: operatorId, isActive: true }));
    const adminTarget = await invoke(
      assignOperator,
      request('admin', '65f123456789abcdef123458', { operatorId }, { id: userId })
    );
    assert.strictEqual(adminTarget.error?.statusCode, 400);
  });
});
