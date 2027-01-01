import { QueryTypes, Transaction } from 'sequelize';
import { Product } from '../../domain/entities/Product';
import { Category } from '../../domain/entities/Category';
import { Franchise } from '../../domain/entities/Franchise';
import { ProductInsufficientStockException } from '../../domain/exceptions/ProductInsufficientStockException';
import {
  ProductRepositoryPort,
  ProductSearchOptions,
  PagedProducts,
} from '../../domain/ports/ProductRepositoryPort';
import { TransactionContext } from '../../domain/ports/UnitOfWorkPort';
import type { ProductInstance, ProductAttributes } from '../../database/models/db';
import { buildProductSearchWhere } from './productSearchWhere';
import { resolveScopedTransaction } from '../persistence/scopedTransactionContext';

// Raw column names as defined in `database/models/Product.js` (field mappings).
// Kept in sync manually with that model definition — update both if either changes.
const PRODUCT_TABLE = '`Product`';
const PRODUCT_ID_COLUMN = '`id_product`';
const PRODUCT_STOCK_COLUMN = '`stock`';
const PRODUCT_ARCHIVED_COLUMN = '`archived_at`';

export type ProductPersistence = Pick<
  typeof import('../../database/models/db'),
  'Product' | 'Category' | 'Franchise' | 'sequelize'
>;

export class ScopedSequelizeProductRepository implements ProductRepositoryPort {
  constructor(private readonly db: ProductPersistence) {}
  private toEntity(instance: ProductInstance): Product {
    const category = instance.Category
      ? new Category(instance.Category.idCategory, instance.Category.nameCategory)
      : undefined;

    const franchise = instance.Franchise
      ? new Franchise(instance.Franchise.idFranchise, instance.Franchise.nameFranchise)
      : undefined;

    return new Product(
      instance.idProduct,
      instance.nameProduct,
      Number(instance.price),
      instance.descriptionProduct,
      instance.image,
      instance.idCategory,
      instance.idFranchise,
      category,
      franchise,
      instance.material,
      instance.height !== null && instance.height !== undefined ? Number(instance.height) : null,
      instance.width !== null && instance.width !== undefined ? Number(instance.width) : null,
      instance.depth !== null && instance.depth !== undefined ? Number(instance.depth) : null,
      instance.finish,
      instance.productionTime !== null && instance.productionTime !== undefined
        ? Number(instance.productionTime)
        : null,
      instance.stock !== null && instance.stock !== undefined ? Number(instance.stock) : null,
      Boolean(instance.archivedAt),
    );
  }

  async findAll(): Promise<Product[]> {
    const instances = await this.db.Product.findAll({
      where: { archivedAt: null },
      include: [
        {
          model: this.db.Category,
          as: 'Category',
          attributes: ['idCategory', 'nameCategory'],
        },
        {
          model: this.db.Franchise,
          as: 'Franchise',
          attributes: ['idFranchise', 'nameFranchise'],
        },
      ],
    });
    return instances.map((inst) => this.toEntity(inst));
  }

  async findById(id: number): Promise<Product | null> {
    const product = await this.findByIdInternal(id);
    return product?.archived ? null : product;
  }

  // Private, transaction-aware follow-up read used by `adjustStock`. The
  // public port surface (`findById`) stays single-arg per design.md — only
  // this internal method accepts a transaction, and only `adjustStock`'s
  // own follow-up read needs it: under MySQL REPEATABLE READ, reading on a
  // different connection than the one that just wrote would observe
  // pre-decrement state.
  private async findByIdInternal(id: number, transaction?: Transaction): Promise<Product | null> {
    const instance = await this.db.Product.findByPk(id, {
      include: [
        {
          model: this.db.Category,
          as: 'Category',
          attributes: ['idCategory', 'nameCategory'],
        },
        {
          model: this.db.Franchise,
          as: 'Franchise',
          attributes: ['idFranchise', 'nameFranchise'],
        },
      ],
      transaction,
    });
    if (!instance) return null;
    return this.toEntity(instance);
  }

  async findLatest(): Promise<Product | null> {
    const instance = await this.db.Product.findOne({
      where: { archivedAt: null },
      include: [
        {
          model: this.db.Category,
          as: 'Category',
          attributes: ['idCategory', 'nameCategory'],
        },
        {
          model: this.db.Franchise,
          as: 'Franchise',
          attributes: ['idFranchise', 'nameFranchise'],
        },
      ],
      order: [['idProduct', 'DESC']],
    });
    if (!instance) return null;
    return this.toEntity(instance);
  }

  async create(
    product: Omit<
      Product,
      | 'idProduct'
      | 'IDProduct'
      | 'NameProduct'
      | 'Price'
      | 'DescriptionProduct'
      | 'Image'
      | 'IDCategory'
      | 'IDFranchise'
      | 'Category'
      | 'Franchise'
      | 'Material'
      | 'Height'
      | 'Width'
      | 'Depth'
      | 'Finish'
      | 'ProductionTime'
      | 'Stock'
      | 'archived'
    >,
  ): Promise<Product> {
    const instance = await this.db.Product.create({
      nameProduct: product.nameProduct,
      price: product.price,
      descriptionProduct: product.descriptionProduct,
      image: product.image,
      idCategory: product.idCategory,
      idFranchise: product.idFranchise,
      material: product.material,
      height: product.height,
      width: product.width,
      depth: product.depth,
      finish: product.finish,
      productionTime: product.productionTime,
      stock: product.stock,
    } as Partial<ProductAttributes>);

    const created = await this.findById(instance.idProduct);
    if (!created) {
      return new Product(
        instance.idProduct,
        instance.nameProduct,
        Number(instance.price),
        instance.descriptionProduct,
        instance.image,
        instance.idCategory,
        instance.idFranchise,
        undefined,
        undefined,
        instance.material,
        instance.height !== null && instance.height !== undefined ? Number(instance.height) : null,
        instance.width !== null && instance.width !== undefined ? Number(instance.width) : null,
        instance.depth !== null && instance.depth !== undefined ? Number(instance.depth) : null,
        instance.finish,
        instance.productionTime !== null && instance.productionTime !== undefined
          ? Number(instance.productionTime)
          : null,
        instance.stock !== null && instance.stock !== undefined ? Number(instance.stock) : null,
      );
    }
    return created;
  }

  // NOTE: `stock` is intentionally NOT accepted here — see ProductRepositoryPort's
  // `Omit<Partial<Product>, 'stock'>` signature. Per product-inventory spec
  // ("Product Update"), PUT /api/products/:id MUST NOT modify stock; stock is
  // exclusively mutated via `adjustStock` (PATCH .../stock).
  async update(id: number, product: Omit<Partial<Product>, 'stock'>): Promise<Product | null> {
    const instance = await this.db.Product.findByPk(id);
    if (!instance || instance.archivedAt) return null;

    const updatedData: Partial<ProductInstance> = {};
    if (product.nameProduct !== undefined) updatedData.nameProduct = product.nameProduct;
    if (product.price !== undefined) updatedData.price = product.price;
    if (product.descriptionProduct !== undefined)
      updatedData.descriptionProduct = product.descriptionProduct;
    if (product.image !== undefined) updatedData.image = product.image;
    if (product.idCategory !== undefined) updatedData.idCategory = product.idCategory;
    if (product.idFranchise !== undefined) updatedData.idFranchise = product.idFranchise;
    if (product.material !== undefined) updatedData.material = product.material;
    if (product.height !== undefined) updatedData.height = product.height;
    if (product.width !== undefined) updatedData.width = product.width;
    if (product.depth !== undefined) updatedData.depth = product.depth;
    if (product.finish !== undefined) updatedData.finish = product.finish;
    if (product.productionTime !== undefined) updatedData.productionTime = product.productionTime;

    // The product can be archived after the read above.
    if (Object.keys(updatedData).length > 0) {
      const [updated] = await this.db.Product.update(updatedData, {
        where: { idProduct: id, archivedAt: null },
      });
      if (updated === 0) return null;
    }

    return this.findByIdInternal(id);
  }

  // Every other method treats an archived product as missing, except
  // `restoreStock`.
  async archive(id: number): Promise<boolean> {
    const [archivedCount] = await this.db.Product.update(
      { archivedAt: new Date() },
      { where: { idProduct: id, archivedAt: null } },
    );
    return archivedCount > 0;
  }

  // Atomic, race-safe stock adjustment. Implemented as a single conditional
  // `UPDATE ... SET stock = stock + :delta WHERE id = :id AND stock + :delta >= 0`
  // instead of a JS-level read-then-write, so two concurrent calls can never both
  // pass a negative-stock check and then overwrite each other's write (TOCTOU/lost
  // update). Sequelize's `sequelize.query(sql, { type: QueryTypes.UPDATE })` on the
  // MySQL dialect used by this project resolves to `[undefined, affectedRowCount]`,
  // giving us a reliable affected-row count to distinguish "not found" from
  // "floor condition failed" without a second read-then-write race window.
  // `tx` is optional and purely additive (orders-checkout Work Unit 4): the
  // standalone PATCH /api/products/:id/stock path calls this with no `tx`,
  // behaving exactly as before. `CreateOrderUseCase` passes its
  // `TransactionContext` so the decrement participates in the checkout
  // transaction and rolls back with it.
  async adjustStock(id: number, delta: number, tx?: TransactionContext): Promise<Product | null> {
    if (!Number.isInteger(delta) || delta === 0) {
      throw new Error('Delta must be a non-zero integer');
    }

    const transaction = resolveScopedTransaction(tx, this.db.sequelize);

    const [, affectedRows] = await this.db.sequelize.query(
      `UPDATE ${PRODUCT_TABLE} SET ${PRODUCT_STOCK_COLUMN} = ${PRODUCT_STOCK_COLUMN} + :delta ` +
        `WHERE ${PRODUCT_ID_COLUMN} = :id AND ${PRODUCT_STOCK_COLUMN} + :delta >= 0 ` +
        `AND ${PRODUCT_ARCHIVED_COLUMN} IS NULL`,
      {
        replacements: { id, delta },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );

    if (affectedRows === 0) {
      const existing = await this.db.Product.findByPk(id, { transaction });
      if (!existing || existing.archivedAt) return null;
      throw new ProductInsufficientStockException('Insufficient stock');
    }

    return this.findByIdInternal(id, transaction);
  }

  async restoreStock(id: number, quantity: number, tx: TransactionContext): Promise<void> {
    await this.db.Product.increment('stock', {
      by: quantity,
      where: { idProduct: id },
      transaction: resolveScopedTransaction(tx, this.db.sequelize),
    });
  }

  // product-catalog-search: public paginated search/filter, additive and
  // independent of `findAll()`. NO `distinct: true` here — unlike
  // `SequelizeOrderRepository.findByUserId`'s hasMany `items` include,
  // `Category`/`Franchise` are belongsTo (N:1, models/index.js:45,55), so
  // the join cannot multiply rows and `COUNT(*)` is already the product
  // count.
  async searchPaged({
    search,
    idCategory,
    idFranchise,
    limit,
    offset,
  }: ProductSearchOptions): Promise<PagedProducts> {
    const { rows, count } = await this.db.Product.findAndCountAll({
      where: {
        ...buildProductSearchWhere({ search, idCategory, idFranchise }),
        archivedAt: null,
      },
      include: [
        { model: this.db.Category, as: 'Category', attributes: ['idCategory', 'nameCategory'] },
        { model: this.db.Franchise, as: 'Franchise', attributes: ['idFranchise', 'nameFranchise'] },
      ],
      order: [['idProduct', 'ASC']],
      limit,
      offset,
    });

    return { products: rows.map((inst) => this.toEntity(inst)), total: count };
  }
}
