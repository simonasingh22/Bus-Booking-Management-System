const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

describe('Swagger deployment configuration', () => {
  it('uses the configured public API base URL for deployed API docs', () => {
    const originalApiUrl = process.env.API_URL;
    process.env.API_URL = 'https://api.example.test/api';
    const configPath = require.resolve('../config/swagger');
    delete require.cache[configPath];

    try {
      const spec = require('../config/swagger');
      assert.equal(spec.servers[0].url, process.env.API_URL);
      assert.equal(spec.servers[0].description, 'Configured API server');
    } finally {
      delete require.cache[configPath];
      if (originalApiUrl === undefined) delete process.env.API_URL;
      else process.env.API_URL = originalApiUrl;
    }
  });
});
