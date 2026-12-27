'use strict';

// Slot-only source; the control-plane migrator must not discover it. Nullable so
// payments written before the journal stay valid. Rollback discards the journal.
module.exports = {
  async up({ context }) {
    await context.sequelize.query(
      'ALTER TABLE `DemoCheckoutPayment` ADD COLUMN `attempts` JSON NULL',
    );
  },

  async down({ context }) {
    await context.sequelize.query('ALTER TABLE `DemoCheckoutPayment` DROP COLUMN `attempts`');
  },
};
