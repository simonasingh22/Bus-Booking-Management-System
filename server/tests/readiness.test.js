const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { getDatabaseReadiness } = require('../utils/readiness');

describe('deployment readiness status', () => {
  it('reports ready only when MongoDB is connected', () => {
    assert.deepEqual(getDatabaseReadiness(1), {
      statusCode: 200,
      body: {
        success: true,
        status: 'ready',
        checks: { database: 'connected' },
      },
    });
  });

  it('fails readiness closed while MongoDB is disconnected or connecting', () => {
    for (const readyState of [0, 2, 3, 99]) {
      assert.deepEqual(getDatabaseReadiness(readyState), {
        statusCode: 503,
        body: {
          success: false,
          status: 'not_ready',
          checks: { database: 'unavailable' },
        },
      });
    }
  });
});
