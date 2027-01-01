import { DeleteProductUseCase } from '../use-cases/DeleteProductUseCase';
import { ProductRepositoryPort } from '../../domain/ports/ProductRepositoryPort';

describe('DeleteProductUseCase', () => {
  let mockProductRepo: jest.Mocked<ProductRepositoryPort>;
  let useCase: DeleteProductUseCase;

  beforeEach(() => {
    mockProductRepo = {
      findAll: jest.fn(),
      findById: jest.fn(),
      findLatest: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      archive: jest.fn(),
    } as unknown as jest.Mocked<ProductRepositoryPort>;

    useCase = new DeleteProductUseCase(mockProductRepo);
  });

  it('should archive the product and return true if successful', async () => {
    mockProductRepo.archive.mockResolvedValue(true);

    const result = await useCase.execute(5);

    expect(result).toBe(true);
    expect(mockProductRepo.archive).toHaveBeenCalledWith(5);
  });

  it('should archive the product and return false if unsuccessful', async () => {
    mockProductRepo.archive.mockResolvedValue(false);

    const result = await useCase.execute(999);

    expect(result).toBe(false);
    expect(mockProductRepo.archive).toHaveBeenCalledWith(999);
  });
});
