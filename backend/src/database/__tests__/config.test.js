const config = require('../config/config');

describe('database config', () => {
  it('disables Sequelize SQL query logging in production', () => {
    expect(config.production.logging).toBe(false);
  });
});
