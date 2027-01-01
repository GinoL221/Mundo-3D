'use strict';

const { DataTypes } = require('sequelize');

// NULL means the product is on sale. Archiving replaces the hard delete, whose
// cascade also removed the product from every cart.
module.exports = {
  async up({ context: queryInterface }) {
    await queryInterface.addColumn('Product', 'archived_at', {
      type: DataTypes.DATE,
      allowNull: true,
    });
  },

  async down({ context: queryInterface }) {
    await queryInterface.removeColumn('Product', 'archived_at');
  },
};
