const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { parsePagination, literalRegex, parseOptionalNumber, parseOptionalBoolean } = require('../utils/queryValidation');
const errorHandler = require('../middleware/errorHandler');
const { createSensitiveLimiter } = require('../middleware/sensitiveRateLimit');

describe('API input and response hardening', () => {
  it('bounds pagination and rejects malformed or excessively deep pages', () => {
    assert.deepEqual(parsePagination({ page: '2', limit: '25' }), { page: 2, limit: 25, skip: 25 });
    assert.throws(() => parsePagination({ page: '-1' }), /positive integer/);
    assert.throws(() => parsePagination({ limit: '1000' }), /supported range/);
    assert.throws(() => parsePagination({ page: '100001' }), /outside the supported range/);
    assert.throws(() => parsePagination({ page: ['1', '2'] }), /positive integer/);
  });

  it('treats user search as literal text and bounds its length', () => {
    const pattern = literalRegex('.*(bus)+');
    assert.equal(pattern.test('.*(bus)+'), true);
    assert.equal(pattern.test('anybusss'), false);
    assert.throws(() => literalRegex('x'.repeat(101)), /cannot exceed/);
  });

  it('strictly parses optional numeric and boolean filters', () => {
    assert.equal(parseOptionalNumber('0'), 0);
    assert.equal(parseOptionalBoolean('false', 'isActive'), false);
    assert.throws(() => parseOptionalNumber('1e9', { field: 'minFare' }), /valid number/);
    assert.throws(() => parseOptionalBoolean('yes', 'isActive'), /true or false/);
  });

  it('does not return internal error messages or cast values to clients', () => {
    const callHandler = (error) => {
      const result = { statusCode: null, body: null };
      errorHandler(error, {}, {
        status(code) { result.statusCode = code; return this; },
        json(body) { result.body = body; return this; },
      }, () => {});
      return result;
    };

    const internal = callHandler(new Error('sensitive database detail'));
    assert.equal(internal.statusCode, 500);
    assert.equal(internal.body.message, 'Internal server error.');
    assert.equal(JSON.stringify(internal.body).includes('sensitive database detail'), false);

    const castError = Object.assign(new Error('cast failure'), { name: 'CastError', path: 'id', value: 'private-input' });
    const cast = callHandler(castError);
    assert.equal(cast.statusCode, 400);
    assert.equal(cast.body.message, 'Invalid id value.');
    assert.equal(JSON.stringify(cast.body).includes('private-input'), false);
  });

  it('applies endpoint rate limits', async (t) => {
    const app = express();
    app.get('/limited', createSensitiveLimiter(2, 'Rate limited.'), (req, res) => res.json({ success: true }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const address = server.address();
    const url = `http://127.0.0.1:${address.port}/limited`;

    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await fetch(url)).status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  });
});
