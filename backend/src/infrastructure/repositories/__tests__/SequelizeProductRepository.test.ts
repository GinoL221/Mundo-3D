import { QueryTypes, Op, WhereOptions } from 'sequelize';
import { SequelizeProductRepository } from '../SequelizeProductRepository';
import db, { ProductInstance } from '../../../database/models/db';
import { SequelizeUnitOfWork } from '../../persistence/SequelizeUnitOfWork';

jest.mock('../../../database/models/db', () => ({
  Product: {
    findAll: jest.fn(),
    findByPk: jest.fn(),
    findOne: jest.fn(),
    findAndCountAll: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    increment: jest.fn(),
  },
  Category: {},
  Franchise: {},
  sequelize: {
    transaction: jest.fn(),
    query: jest.fn(),
  },
}));

describe('SequelizeProductRepository', () => {
  let repository: SequelizeProductRepository;

  beforeEach(() => {
    repository = new SequelizeProductRepository();
    jest.clearAllMocks();
  });

  describe('findAll', () => {
    it('should return all products mapped to domain entities', async () => {
      const mockInstances = [
        {
          idProduct: 1,
          nameProduct: 'Product A',
          price: '100.50',
          descriptionProduct: 'Desc A',
          image: 'imageA.jpg',
          idCategory: 10,
          idFranchise: 20,
          Category: { idCategory: 10, nameCategory: 'Category A' },
          Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
        },
      ];
      jest
        .mocked(db.Product.findAll)
        .mockResolvedValue(mockInstances as unknown as ProductInstance[]);

      const result = await repository.findAll();

      expect(result).toHaveLength(1);
      expect(result[0].idProduct).toBe(1);
      expect(result[0].nameProduct).toBe('Product A');
      expect(result[0].price).toBe(100.5);
      expect(result[0].Category?.nameCategory).toBe('Category A');
      expect(result[0].Franchise?.nameFranchise).toBe('Franchise A');

      // Legacy compatibility assertions
      expect(result[0].IDProduct).toBe(1);
      expect(result[0].NameProduct).toBe('Product A');
      expect(result[0].Price).toBe(100.5);
      expect(result[0].IDCategory).toBe(10);
      expect(result[0].IDFranchise).toBe(20);
    });
  });

  describe('findById', () => {
    it('should return mapped product if found', async () => {
      const mockInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        Category: { idCategory: 10, nameCategory: 'Category A' },
        Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
      };
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue(mockInstance as unknown as ProductInstance);

      const result = await repository.findById(1);

      expect(result).not.toBeNull();
      expect(result?.idProduct).toBe(1);
      expect(result?.price).toBe(100.5);
      expect(result?.Category?.nameCategory).toBe('Category A');

      // Legacy compatibility assertions
      expect(result?.IDProduct).toBe(1);
      expect(result?.Price).toBe(100.5);
    });

    it('should return null if product is not found', async () => {
      jest.mocked(db.Product.findByPk).mockResolvedValue(null);
      const result = await repository.findById(999);
      expect(result).toBeNull();
    });

    it('should map correctly when Category and Franchise details are missing', async () => {
      const mockInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        Category: null,
        Franchise: null,
      };
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue(mockInstance as unknown as ProductInstance);

      const result = await repository.findById(1);

      expect(result).not.toBeNull();
      expect(result?.Category).toBeUndefined();
      expect(result?.Franchise).toBeUndefined();
    });
  });

  describe('findLatest', () => {
    it('should return the latest product by ID', async () => {
      const mockInstance = {
        idProduct: 2,
        nameProduct: 'Product B',
        price: '200.00',
        descriptionProduct: 'Desc B',
        image: 'imageB.jpg',
        idCategory: 10,
        idFranchise: 20,
        Category: { idCategory: 10, nameCategory: 'Category A' },
        Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
      };
      jest.mocked(db.Product.findOne).mockResolvedValue(mockInstance as unknown as ProductInstance);

      const result = await repository.findLatest();

      expect(result).not.toBeNull();
      expect(result?.idProduct).toBe(2);
      expect(result?.nameProduct).toBe('Product B');

      // Legacy compatibility assertions
      expect(result?.IDProduct).toBe(2);
      expect(result?.NameProduct).toBe('Product B');
    });

    it('should return null if there are no products', async () => {
      jest.mocked(db.Product.findOne).mockResolvedValue(null);
      const result = await repository.findLatest();
      expect(result).toBeNull();
    });
  });

  describe('create', () => {
    it('should create and return the product', async () => {
      const mockCreatedInstance = {
        idProduct: 3,
        nameProduct: 'Product C',
        price: '300.00',
        descriptionProduct: 'Desc C',
        image: 'imageC.jpg',
        idCategory: 10,
        idFranchise: 20,
      };

      const mockFetchedInstance = {
        ...mockCreatedInstance,
        Category: { idCategory: 10, nameCategory: 'Category A' },
        Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
      };

      jest
        .mocked(db.Product.create)
        .mockResolvedValue(mockCreatedInstance as unknown as ProductInstance);
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.create({
        nameProduct: 'Product C',
        price: 300.0,
        descriptionProduct: 'Desc C',
        image: 'imageC.jpg',
        idCategory: 10,
        idFranchise: 20,
      });

      expect(result.idProduct).toBe(3);
      expect(result.price).toBe(300.0);
      expect(result.Category?.nameCategory).toBe('Category A');

      // Legacy compatibility assertions
      expect(result.IDProduct).toBe(3);
      expect(result.Price).toBe(300.0);
    });

    it('should fallback to creation instance mapping if findById returns null in create', async () => {
      const mockCreatedInstance = {
        idProduct: 3,
        nameProduct: 'Product C',
        price: '300.00',
        descriptionProduct: 'Desc C',
        image: 'imageC.jpg',
        idCategory: 10,
        idFranchise: 20,
      };

      jest
        .mocked(db.Product.create)
        .mockResolvedValue(mockCreatedInstance as unknown as ProductInstance);
      jest.mocked(db.Product.findByPk).mockResolvedValue(null);

      const result = await repository.create({
        nameProduct: 'Product C',
        price: 300.0,
        descriptionProduct: 'Desc C',
        image: 'imageC.jpg',
        idCategory: 10,
        idFranchise: 20,
      });

      expect(result.idProduct).toBe(3);
      expect(result.price).toBe(300.0);
      expect(result.Category).toBeUndefined();
      expect(result.Franchise).toBeUndefined();
    });

    it('should create and return the product with 3D printing attributes', async () => {
      const mockCreatedInstance = {
        idProduct: 4,
        nameProduct: '3D Product',
        price: '150.00',
        descriptionProduct: '3D print',
        image: '3d.jpg',
        idCategory: 1,
        idFranchise: 2,
        material: 'PLA',
        height: 10.5,
        width: 8.0,
        depth: 5.5,
        finish: 'Pintado',
        productionTime: 4,
      };

      const mockFetchedInstance = {
        ...mockCreatedInstance,
        Category: { idCategory: 1, nameCategory: 'Accesorios' },
        Franchise: { idFranchise: 2, nameFranchise: 'Zelda' },
      };

      jest
        .mocked(db.Product.create)
        .mockResolvedValue(mockCreatedInstance as unknown as ProductInstance);
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.create({
        nameProduct: '3D Product',
        price: 150.0,
        descriptionProduct: '3D print',
        image: '3d.jpg',
        idCategory: 1,
        idFranchise: 2,
        material: 'PLA',
        height: 10.5,
        width: 8.0,
        depth: 5.5,
        finish: 'Pintado',
        productionTime: 4,
      });

      expect(result.idProduct).toBe(4);
      expect(result.price).toBe(150.0);
      expect(result.Material).toBe('PLA');
      expect(result.Height).toBe(10.5);
      expect(result.Width).toBe(8.0);
      expect(result.Depth).toBe(5.5);
      expect(result.Finish).toBe('Pintado');
      expect(result.ProductionTime).toBe(4);
      expect(jest.mocked(db.Product.create)).toHaveBeenCalledWith(
        expect.objectContaining({
          material: 'PLA',
          height: 10.5,
          width: 8.0,
          depth: 5.5,
          finish: 'Pintado',
          productionTime: 4,
        }),
      );
    });
  });

  describe('update', () => {
    it('should update the product and return updated entity', async () => {
      const mockUpdate = jest.mocked(db.Product.update).mockResolvedValue([1]);
      const mockInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
      };

      const mockFetchedInstance = {
        idProduct: 1,
        nameProduct: 'Product A Updated',
        price: '120.00',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        Category: { idCategory: 10, nameCategory: 'Category A' },
        Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
      };

      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce(mockInstance as unknown as ProductInstance)
        .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.update(1, { nameProduct: 'Product A Updated', price: 120.0 });

      expect(mockUpdate).toHaveBeenCalledWith(
        { nameProduct: 'Product A Updated', price: 120.0 },
        {
          where: { idProduct: 1, archivedAt: null },
        },
      );
      expect(result?.nameProduct).toBe('Product A Updated');
      expect(result?.price).toBe(120.0);

      // Legacy compatibility assertions
      expect(result?.NameProduct).toBe('Product A Updated');
      expect(result?.Price).toBe(120.0);
    });

    it('should update other fields like description, image, idCategory, idFranchise', async () => {
      const mockUpdate = jest.mocked(db.Product.update).mockResolvedValue([1]);
      const mockInstance = {
        idProduct: 1,
      };

      const mockFetchedInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'New Desc',
        image: 'new.jpg',
        idCategory: 11,
        idFranchise: 21,
      };

      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce(mockInstance as unknown as ProductInstance)
        .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.update(1, {
        descriptionProduct: 'New Desc',
        image: 'new.jpg',
        idCategory: 11,
        idFranchise: 21,
      });

      expect(mockUpdate).toHaveBeenCalledWith(
        {
          descriptionProduct: 'New Desc',
          image: 'new.jpg',
          idCategory: 11,
          idFranchise: 21,
        },
        {
          where: { idProduct: 1, archivedAt: null },
        },
      );
      expect(result?.descriptionProduct).toBe('New Desc');
      expect(result?.image).toBe('new.jpg');
    });

    it('should return null if product to update is not found', async () => {
      jest.mocked(db.Product.findByPk).mockResolvedValue(null);
      const result = await repository.update(999, { nameProduct: 'New Name' });
      expect(result).toBeNull();
    });

    it('returns null when the product is archived after it was read', async () => {
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue({ idProduct: 1 } as unknown as ProductInstance);
      jest.mocked(db.Product.update).mockResolvedValue([0]);

      expect(await repository.update(1, { nameProduct: 'New name' })).toBeNull();
    });
  });

  describe('stock propagation', () => {
    it('should propagate stock through findById', async () => {
      const mockInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        stock: 5,
        Category: { idCategory: 10, nameCategory: 'Category A' },
        Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
      };
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue(mockInstance as unknown as ProductInstance);

      const result = await repository.findById(1);

      expect(result?.stock).toBe(5);
      expect(result?.Stock).toBe(5);
    });

    it('should pass stock through on create', async () => {
      const mockCreatedInstance = {
        idProduct: 5,
        nameProduct: 'Product E',
        price: '50.00',
        descriptionProduct: 'Desc E',
        image: 'imageE.jpg',
        idCategory: 10,
        idFranchise: 20,
        stock: 12,
      };
      const mockFetchedInstance = { ...mockCreatedInstance };

      jest
        .mocked(db.Product.create)
        .mockResolvedValue(mockCreatedInstance as unknown as ProductInstance);
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValue(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.create({
        nameProduct: 'Product E',
        price: 50.0,
        descriptionProduct: 'Desc E',
        image: 'imageE.jpg',
        idCategory: 10,
        idFranchise: 20,
        stock: 12,
      });

      expect(result.stock).toBe(12);
      expect(jest.mocked(db.Product.create)).toHaveBeenCalledWith(
        expect.objectContaining({ stock: 12 }),
      );
    });

    it('should NOT accept stock through update — persisted stock must be unchanged (spec: Product Update)', async () => {
      const mockUpdate = jest.mocked(db.Product.update).mockResolvedValue([1]);
      const mockInstance = { idProduct: 1, stock: 5 };
      const mockFetchedInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        stock: 5,
      };

      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce(mockInstance as unknown as ProductInstance)
        .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.update(1, {
        nameProduct: 'Product A',
        // @ts-expect-error stock is intentionally excluded from update()'s input type (CRITICAL 1 fix)
        stock: 999,
      });

      expect(mockUpdate).toHaveBeenCalledWith(
        { nameProduct: 'Product A' },
        {
          where: { idProduct: 1, archivedAt: null },
        },
      );
      expect(mockUpdate).not.toHaveBeenCalledWith(
        expect.objectContaining({ stock: expect.anything() }),
        expect.anything(),
      );
      expect(result?.stock).toBe(5);
    });
  });

  describe('adjustStock', () => {
    // CRITICAL 2 fix: adjustStock must be an atomic SQL UPDATE (SET stock = stock + delta
    // WHERE id = :id AND stock + delta >= 0), never a JS-level read-then-write, so two
    // concurrent calls cannot race past the "never negative" invariant (TOCTOU).
    // `db.sequelize.query` is overloaded per QueryTypes in the real Sequelize typings,
    // which is awkward for `jest.mocked` — cast to a plain jest.Mock for test wiring.
    const mockSequelizeQuery = db.sequelize.query as unknown as jest.Mock;

    it('should increase stock by a positive delta via an atomic floor-guarded UPDATE and return the updated product', async () => {
      mockSequelizeQuery.mockResolvedValueOnce([undefined, 1]);
      const mockFetchedInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        stock: 8,
      };
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.adjustStock(1, 3);

      expect(mockSequelizeQuery).toHaveBeenCalledWith(
        expect.stringMatching(
          /UPDATE.*SET.*stock.*=.*stock.*\+.*:delta.*WHERE.*:id.*AND.*stock.*\+.*:delta.*>=\s*0/is,
        ),
        expect.objectContaining({
          replacements: { id: 1, delta: 3 },
          type: QueryTypes.UPDATE,
        }),
      );
      expect(result?.stock).toBe(8);
    });

    it('should decrease stock by a negative delta via the same atomic UPDATE and return the updated product', async () => {
      mockSequelizeQuery.mockResolvedValueOnce([undefined, 1]);
      const mockFetchedInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        stock: 3,
      };
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.adjustStock(1, -2);

      expect(mockSequelizeQuery).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          replacements: { id: 1, delta: -2 },
          type: QueryTypes.UPDATE,
        }),
      );
      expect(result?.stock).toBe(3);
    });

    it('should allow the boundary case where the resulting stock lands exactly on 0', async () => {
      mockSequelizeQuery.mockResolvedValueOnce([undefined, 1]);
      const mockFetchedInstance = {
        idProduct: 1,
        nameProduct: 'Product A',
        price: '100.50',
        descriptionProduct: 'Desc A',
        image: 'imageA.jpg',
        idCategory: 10,
        idFranchise: 20,
        stock: 0,
      };
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

      const result = await repository.adjustStock(1, -2);

      expect(result?.stock).toBe(0);
    });

    it('should throw "Insufficient stock" and NOT persist when the atomic floor condition rejects the update on an existing product', async () => {
      mockSequelizeQuery.mockResolvedValueOnce([undefined, 0]);
      jest
        .mocked(db.Product.findByPk)
        .mockResolvedValueOnce({ idProduct: 1, stock: 2 } as unknown as ProductInstance);

      await expect(repository.adjustStock(1, -5)).rejects.toThrow('Insufficient stock');
    });

    it('should return null when the product does not exist (zero rows affected and no product found)', async () => {
      mockSequelizeQuery.mockResolvedValueOnce([undefined, 0]);
      jest.mocked(db.Product.findByPk).mockResolvedValueOnce(null);

      const result = await repository.adjustStock(999, 1);

      expect(result).toBeNull();
    });

    it('should reject a non-integer delta before attempting the update', async () => {
      await expect(repository.adjustStock(1, 2.5)).rejects.toThrow(
        'Delta must be a non-zero integer',
      );
      expect(mockSequelizeQuery).not.toHaveBeenCalled();
    });

    it('should reject a non-finite (NaN) delta before attempting the update', async () => {
      await expect(repository.adjustStock(1, NaN)).rejects.toThrow(
        'Delta must be a non-zero integer',
      );
      expect(mockSequelizeQuery).not.toHaveBeenCalled();
    });

    it('should reject a delta of exactly 0 before attempting the update (spec: Zero or non-integer delta rejected)', async () => {
      await expect(repository.adjustStock(1, 0)).rejects.toThrow(
        'Delta must be a non-zero integer',
      );
      expect(mockSequelizeQuery).not.toHaveBeenCalled();
    });

    // orders-checkout Work Unit 4: `adjustStock` gains an optional `tx` third
    // parameter so checkout can decrement stock inside its own transaction.
    // The follow-up read MUST run on that same transaction's connection —
    // reading on a separate connection would observe pre-decrement state
    // under MySQL's REPEATABLE READ isolation (design.md's explicit warning).
    describe('optional transaction parameter (orders-checkout)', () => {
      it('passes the transaction through to the atomic UPDATE and the tx-scoped follow-up read when provided', async () => {
        const mockTx = { id: 'fake-tx', sequelize: db.sequelize };
        (db.sequelize.transaction as jest.Mock).mockImplementation(
          async (work: (tx: object) => Promise<unknown>) => work(mockTx),
        );
        mockSequelizeQuery.mockResolvedValueOnce([undefined, 1]);
        const mockFetchedInstance = {
          idProduct: 1,
          nameProduct: 'Product A',
          price: '100.50',
          descriptionProduct: 'Desc A',
          image: 'imageA.jpg',
          idCategory: 10,
          idFranchise: 20,
          stock: 8,
        };
        jest
          .mocked(db.Product.findByPk)
          .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

        const result = await new SequelizeUnitOfWork().runInTransaction((tx) =>
          repository.adjustStock(1, 3, tx),
        );

        expect(mockSequelizeQuery).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ transaction: mockTx }),
        );
        expect(db.Product.findByPk).toHaveBeenCalledWith(
          1,
          expect.objectContaining({ transaction: mockTx }),
        );
        expect(result?.stock).toBe(8);
      });

      it('leaves standalone (no-tx) behavior identical to today — transaction is undefined, not omitted', async () => {
        mockSequelizeQuery.mockResolvedValueOnce([undefined, 1]);
        const mockFetchedInstance = {
          idProduct: 1,
          nameProduct: 'Product A',
          price: '100.50',
          stock: 8,
        };
        jest
          .mocked(db.Product.findByPk)
          .mockResolvedValueOnce(mockFetchedInstance as unknown as ProductInstance);

        await repository.adjustStock(1, 3);

        expect(mockSequelizeQuery).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ transaction: undefined }),
        );
      });
    });
  });

  describe('searchPaged', () => {
    function mockSearchResult(overrides: { rows?: unknown[]; count?: number } = {}) {
      jest.mocked(db.Product.findAndCountAll).mockResolvedValueOnce({
        rows: overrides.rows ?? [],
        count: overrides.count ?? 0,
      } as never);
    }

    it('combines a search term across name_product and description_product with Op.or', async () => {
      mockSearchResult();

      await repository.searchPaged({ search: 'goku', limit: 20, offset: 0 });

      expect(db.Product.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            [Op.and]: [
              {
                [Op.or]: [
                  { nameProduct: { [Op.like]: '%goku%' } },
                  { descriptionProduct: { [Op.like]: '%goku%' } },
                ],
              },
            ],
            archivedAt: null,
          },
        }),
      );
    });

    it('AND-combines search, idCategory, and idFranchise when all are supplied', async () => {
      mockSearchResult();

      await repository.searchPaged({
        search: 'goku',
        idCategory: 3,
        idFranchise: 5,
        limit: 20,
        offset: 0,
      });

      const callArgs = jest.mocked(db.Product.findAndCountAll).mock.calls[0][0] as {
        where: WhereOptions;
      };
      const andConditions = (callArgs.where as Record<symbol, Record<string, unknown>[]>)[Op.and];
      expect(andConditions).toHaveLength(3);
      expect(andConditions).toContainEqual({ idCategory: 3 });
      expect(andConditions).toContainEqual({ idFranchise: 5 });
      expect(andConditions).toContainEqual({
        [Op.or]: [
          { nameProduct: { [Op.like]: '%goku%' } },
          { descriptionProduct: { [Op.like]: '%goku%' } },
        ],
      });
    });

    it('applies only idCategory when search and idFranchise are absent', async () => {
      mockSearchResult();

      await repository.searchPaged({ idCategory: 3, limit: 20, offset: 0 });

      expect(db.Product.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { [Op.and]: [{ idCategory: 3 }], archivedAt: null },
        }),
      );
    });

    it('only excludes archived products when no filters are supplied', async () => {
      mockSearchResult();

      await repository.searchPaged({ limit: 20, offset: 0 });

      expect(db.Product.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({ where: { archivedAt: null } }),
      );
    });

    it('escapes literal %, _ and \\ in the search term before building the LIKE pattern', async () => {
      mockSearchResult();

      await repository.searchPaged({ search: '50%_a\\b', limit: 20, offset: 0 });

      const callArgs = jest.mocked(db.Product.findAndCountAll).mock.calls[0][0] as {
        where: WhereOptions;
      };
      const andConditions = (callArgs.where as Record<symbol, Record<symbol, unknown>[]>)[Op.and];
      const orClause = andConditions[0] as Record<
        symbol,
        { nameProduct: Record<symbol, string> }[]
      >;
      const [nameCondition] = orClause[Op.or];
      expect(nameCondition.nameProduct[Op.like]).toBe('%50\\%\\_a\\\\b%');
    });

    it('orders by idProduct ASC and does not request distinct (belongsTo includes never multiply rows)', async () => {
      mockSearchResult();

      await repository.searchPaged({ limit: 20, offset: 0 });

      const callArgs = jest.mocked(db.Product.findAndCountAll).mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(callArgs.order).toEqual([['idProduct', 'ASC']]);
      expect(callArgs).not.toHaveProperty('distinct');
    });

    it('forwards limit and offset untouched for windowing', async () => {
      mockSearchResult();

      await repository.searchPaged({ limit: 10, offset: 30 });

      expect(db.Product.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 10, offset: 30 }),
      );
    });

    it('eager-loads Category and Franchise via belongsTo include and maps rows to entities with total count', async () => {
      mockSearchResult({
        rows: [
          {
            idProduct: 1,
            nameProduct: 'Goku Figure',
            price: '100.00',
            descriptionProduct: 'Desc',
            image: 'img.jpg',
            idCategory: 10,
            idFranchise: 20,
            Category: { idCategory: 10, nameCategory: 'Category A' },
            Franchise: { idFranchise: 20, nameFranchise: 'Franchise A' },
          },
        ],
        count: 1,
      });

      const result = await repository.searchPaged({ search: 'goku', limit: 20, offset: 0 });

      expect(db.Product.findAndCountAll).toHaveBeenCalledWith(
        expect.objectContaining({
          include: [
            expect.objectContaining({ model: db.Category, as: 'Category' }),
            expect.objectContaining({ model: db.Franchise, as: 'Franchise' }),
          ],
        }),
      );
      expect(result.total).toBe(1);
      expect(result.products).toHaveLength(1);
      expect(result.products[0].nameProduct).toBe('Goku Figure');
      expect(result.products[0].Category?.nameCategory).toBe('Category A');
    });
  });

  describe('archive', () => {
    it('marks an active product and keeps the row', async () => {
      jest.mocked(db.Product.update).mockResolvedValue([1]);

      expect(await repository.archive(1)).toBe(true);
      expect(db.Product.update).toHaveBeenCalledWith(
        { archivedAt: expect.any(Date) },
        { where: { idProduct: 1, archivedAt: null } },
      );
    });

    it('returns false when the product is missing or already archived', async () => {
      jest.mocked(db.Product.update).mockResolvedValue([0]);

      expect(await repository.archive(999)).toBe(false);
    });
  });

  describe('archived products', () => {
    const archived = {
      idProduct: 1,
      nameProduct: 'Archived',
      price: '10.00',
      archivedAt: new Date(),
    };

    beforeEach(() => {
      jest.mocked(db.Product.findByPk).mockResolvedValue(archived as unknown as ProductInstance);
    });

    it('are missing for reads, edits and stock adjustments', async () => {
      (db.sequelize.query as unknown as jest.Mock).mockResolvedValueOnce([undefined, 0]);

      expect(await repository.findById(1)).toBeNull();
      expect(await repository.update(1, { nameProduct: 'New name' })).toBeNull();
      expect(db.Product.update).not.toHaveBeenCalled();
      expect(await repository.adjustStock(1, 3)).toBeNull();
    });

    it('are excluded from the full list and the latest product', async () => {
      jest.mocked(db.Product.findAll).mockResolvedValue([]);
      jest.mocked(db.Product.findOne).mockResolvedValue(null);

      await repository.findAll();
      await repository.findLatest();

      const active = expect.objectContaining({ where: { archivedAt: null } });
      expect(db.Product.findAll).toHaveBeenCalledWith(active);
      expect(db.Product.findOne).toHaveBeenCalledWith(active);
    });
  });
});
