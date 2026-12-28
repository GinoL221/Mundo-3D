'use strict';

// Slot-only source; the control-plane migrator must not discover it. One row per
// demo lease. No foreign key: the lease lives in the control database, so the slot
// reset deletes and verifies these rows explicitly.
const CREATE_GRACE = `CREATE TABLE \`DemoCheckoutGrace\` (
  \`lease_id\` VARCHAR(64) NOT NULL PRIMARY KEY,
  \`deadline\` DATETIME(3) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

module.exports = {
  async up({ context }) {
    await context.sequelize.query(CREATE_GRACE);
  },

  async down() {
    throw new Error('Demo checkout grace rollback requires an explicit safe plan');
  },
};
