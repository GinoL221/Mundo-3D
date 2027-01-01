import { CartStatus, ShoppingCart } from '../../domain/entities/ShoppingCart';
import { SyncCartUseCase } from '../use-cases/SyncCartUseCase';
import { ShoppingCartRepositoryPort } from '../../domain/ports/ShoppingCartRepositoryPort';
import { ProductRepositoryPort } from '../../domain/ports/ProductRepositoryPort';
import { Product } from '../../domain/entities/Product';
import { CartValidationException } from '../../domain/exceptions/CartValidationException';

describe('SyncCartUseCase', () => {
  let cartRepoMock: jest.Mocked<ShoppingCartRepositoryPort>;
  let productRepoMock: jest.Mocked<ProductRepositoryPort>;
  let useCase: SyncCartUseCase;

  beforeEach(() => {
    cartRepoMock = {
      findByUserId: jest.fn(),
      getDistinctCount: jest.fn(),
      syncCart: jest.fn(),
    } as unknown as jest.Mocked<ShoppingCartRepositoryPort>;

    productRepoMock = {
      findAll: jest.fn(),
      findById: jest.fn(),
      findLatest: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      archive: jest.fn(),
      adjustStock: jest.fn(),
      restoreStock: jest.fn(),
      searchPaged: jest.fn(),
    };

    useCase = new SyncCartUseCase(cartRepoMock, productRepoMock);
  });

  it('should sync items successfully by looking up prices in product repository', async () => {
    const productA = new Product(10, 'Product A', 100.0, 'Desc A', 'imgA.png', 1, 2);
    const productB = new Product(20, 'Product B', 50.0, 'Desc B', 'imgB.png', 1, 2);

    productRepoMock.findById.mockImplementation(async (id: number) => {
      if (id === 10) return productA;
      if (id === 20) return productB;
      return null;
    });

    const items = [
      { productId: 10, quantity: 2 },
      { productId: 20, quantity: 3 },
    ];

    await useCase.execute(5, items);

    expect(productRepoMock.findById).toHaveBeenCalledWith(10);
    expect(productRepoMock.findById).toHaveBeenCalledWith(20);

    expect(cartRepoMock.syncCart).toHaveBeenCalledWith(5, [
      { productId: 10, quantity: 2, unitPrice: 100.0 },
      { productId: 20, quantity: 3, unitPrice: 50.0 },
    ]);
  });

  it('should skip product and not call sync if product is not found in catalog', async () => {
    productRepoMock.findById.mockResolvedValue(null);
    cartRepoMock.findByUserId.mockResolvedValue([]);

    const items = [{ productId: 999, quantity: 1 }];

    await useCase.execute(5, items);

    expect(productRepoMock.findById).toHaveBeenCalledWith(999);
    expect(cartRepoMock.syncCart).toHaveBeenCalledWith(5, []);
  });

  it('keeps an archived product only if the cart already had it', async () => {
    const archived = Object.assign(new Product(10, 'Old', 90, null, null, 1, 2), {
      archived: true,
    });
    productRepoMock.findById.mockResolvedValue(null);
    cartRepoMock.findByUserId.mockResolvedValue([
      new ShoppingCart(1, 5, 10, 1, 80, CartStatus.ACTIVE, archived),
      new ShoppingCart(2, 5, 11, 1, 80, CartStatus.ORDERED, archived),
    ]);

    await useCase.execute(5, [
      { productId: 10, quantity: 1 },
      { productId: 11, quantity: 1 },
    ]);

    expect(cartRepoMock.syncCart).toHaveBeenCalledWith(5, [
      { productId: 10, quantity: 1, unitPrice: 80, onlyIfInCart: true },
    ]);
  });

  it('should merge duplicate productId entries into a single summed row before persisting', async () => {
    const productA = new Product(10, 'Product A', 100.0, 'Desc A', 'imgA.png', 1, 2);
    productRepoMock.findById.mockResolvedValue(productA);

    const items = [
      { productId: 10, quantity: 20 },
      { productId: 10, quantity: 15 },
    ];

    await useCase.execute(5, items);

    expect(productRepoMock.findById).toHaveBeenCalledTimes(1);
    expect(productRepoMock.findById).toHaveBeenCalledWith(10);
    expect(cartRepoMock.syncCart).toHaveBeenCalledWith(5, [
      { productId: 10, quantity: 35, unitPrice: 100.0 },
    ]);
  });

  it('should reject with CartValidationException when merged duplicate quantity exceeds the ceiling, without calling the repository', async () => {
    const items = [
      { productId: 10, quantity: 60 },
      { productId: 10, quantity: 60 },
    ];

    await expect(useCase.execute(5, items)).rejects.toThrow(CartValidationException);

    expect(cartRepoMock.syncCart).not.toHaveBeenCalled();
  });

  it('should reject with CartValidationException when a single non-duplicate item quantity exceeds the ceiling, without calling the repository', async () => {
    const items = [{ productId: 10, quantity: 100 }];

    await expect(useCase.execute(5, items)).rejects.toThrow(CartValidationException);

    expect(cartRepoMock.syncCart).not.toHaveBeenCalled();
  });
});
