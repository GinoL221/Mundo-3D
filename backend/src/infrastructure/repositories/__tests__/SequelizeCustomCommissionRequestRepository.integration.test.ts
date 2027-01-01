/**
 * REAL-DATABASE integration test: a commission must not be stored for a product
 * that is archived while the request is being created.
 */
import { SelectedProductNotFoundException } from '../../../domain/exceptions/SelectedProductNotFoundException';
import { SequelizeCustomCommissionRequestRepository } from '../SequelizeCustomCommissionRequestRepository';
import {
  bootstrapTestDatabase,
  cleanupProductFixture,
  closeTestDatabase,
  getTestDb,
  seedProductWithDependencies,
  TestProductFixture,
} from '../../../__tests__/helpers/testDb';

jest.setTimeout(30000);

describe('SequelizeCustomCommissionRequestRepository — real DB', () => {
  const repository = new SequelizeCustomCommissionRequestRepository();
  let fixture: TestProductFixture;

  const request = () => ({
    name: 'Ari',
    email: 'ari@example.com',
    phone: null,
    idea: 'Dragon',
    idProduct: fixture.productId,
    idUser: null,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const stored = () =>
    getTestDb().CustomCommissionRequest.count({ where: { idProduct: fixture.productId } });

  beforeAll(async () => {
    await bootstrapTestDatabase();
  });

  beforeEach(async () => {
    fixture = await seedProductWithDependencies();
  });

  afterEach(async () => {
    await getTestDb().CustomCommissionRequest.destroy({ where: { idProduct: fixture.productId } });
    await cleanupProductFixture(fixture);
  });

  afterAll(async () => {
    await closeTestDatabase();
  });

  it('stores a request for a product on sale', async () => {
    await expect(repository.create(request())).resolves.toMatchObject({
      idProduct: fixture.productId,
    });
    expect(await stored()).toBe(1);
  });

  it('rejects the request when an archive in progress commits first', async () => {
    const db = getTestDb();
    const archive = await db.sequelize.transaction();
    let outcome: Promise<unknown>;
    try {
      await db.Product.update(
        { archivedAt: new Date() },
        { where: { idProduct: fixture.productId }, transaction: archive },
      );
      outcome = repository.create(request()).then(
        () => 'created',
        (error: unknown) => error,
      );
      // Lets the insert reach the row the archive holds.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await archive.commit();
    } catch (error) {
      await archive.rollback();
      throw error;
    }

    expect(await outcome).toBeInstanceOf(SelectedProductNotFoundException);
    expect(await stored()).toBe(0);
  });
});
