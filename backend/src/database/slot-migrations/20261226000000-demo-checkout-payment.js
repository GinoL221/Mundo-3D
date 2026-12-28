'use strict';

// Slot-only source; the control-plane migrator must not discover it. Reset deletes
// and verifies payments explicitly rather than relying on foreign key enforcement.
const CREATE_PAYMENT = `CREATE TABLE \`DemoCheckoutPayment\` (
  \`id_order\` int(11) NOT NULL PRIMARY KEY,
  \`lease_id\` VARCHAR(64) NOT NULL,
  \`delivery\` VARCHAR(16) NOT NULL,
  \`address\` VARCHAR(16) NULL,
  \`method\` VARCHAR(16) NOT NULL,
  \`payment_status\` VARCHAR(16) NOT NULL,
  \`shipping\` DECIMAL(12,2) NOT NULL,
  \`total\` DECIMAL(12,2) NOT NULL,
  \`attempt\` INTEGER UNSIGNED NOT NULL,
  \`retry_keys\` TEXT NOT NULL,
  \`provider_reference\` VARCHAR(255) NULL,
  \`redirect_url\` VARCHAR(2048) NULL,
  CONSTRAINT \`fk_demo_checkout_order\` FOREIGN KEY (\`id_order\`) REFERENCES \`Order\` (\`id_order\`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

module.exports = {
  async up({ context }) {
    await context.sequelize.query(CREATE_PAYMENT);
  },

  async down() {
    throw new Error('Demo checkout rollback requires an explicit safe plan');
  },
};
