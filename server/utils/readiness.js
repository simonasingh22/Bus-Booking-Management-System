const getDatabaseReadiness = (readyState) => {
  const connected = readyState === 1;

  return {
    statusCode: connected ? 200 : 503,
    body: {
      success: connected,
      status: connected ? 'ready' : 'not_ready',
      checks: { database: connected ? 'connected' : 'unavailable' },
    },
  };
};

module.exports = { getDatabaseReadiness };
