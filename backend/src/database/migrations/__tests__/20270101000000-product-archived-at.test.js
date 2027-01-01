const migration = require('../20270101000000-product-archived-at');

describe('20270101000000-product-archived-at migration', () => {
  it('adds a nullable archived_at column and removes it on down', async () => {
    const context = {
      addColumn: jest.fn().mockResolvedValue(undefined),
      removeColumn: jest.fn().mockResolvedValue(undefined),
    };

    await migration.up({ context });
    await migration.down({ context });

    expect(context.addColumn).toHaveBeenCalledWith(
      'Product',
      'archived_at',
      expect.objectContaining({ allowNull: true }),
    );
    expect(context.removeColumn).toHaveBeenCalledWith('Product', 'archived_at');
  });
});
