import { Model, ModelStatic, Sequelize } from 'sequelize';

export interface ProductAttributes {
  idProduct: number;
  idCategory: number;
  idFranchise: number;
  nameProduct: string;
  price: number;
  descriptionProduct: string | null;
  image: string | null;
  material?: string | null;
  height?: number | null;
  width?: number | null;
  depth?: number | null;
  finish?: string | null;
  productionTime?: number | null;
  stock?: number;
  archivedAt?: Date | null;
}

export interface CategoryAttributes {
  idCategory: number;
  nameCategory: string;
}

export interface FranchiseAttributes {
  idFranchise: number;
  nameFranchise: string;
}

export interface UserAttributes {
  idUser: number;
  firstName: string;
  lastName: string;
  email: string;
  image: string | null;
  passwordUser: string;
  idRole?: number;
  category?: string;
  emailVerifiedAt?: Date | null;
}

export interface EmailConfirmationTokenAttributes {
  idEmailConfirmationToken: number;
  idUser: number;
  tokenHash: string;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  activeSlot: number | null;
  createdAt: Date;
}

export interface RememberTokenAttributes {
  idRememberToken: number;
  idUser: number;
  tokenHash: string;
  expiryDate: Date;
  createdAt: Date;
  // Rotation metadata (HIGH-1 PR1) — see RememberToken.js and design.md D1/D2.
  familyId: string;
  supersededAt: Date | null;
  successorHash: string | null;
  revokedAt: Date | null;
}

export interface CustomCommissionRequestAttributes {
  idCustomCommissionRequest: number;
  name: string;
  email: string;
  phone: string | null;
  idea: string;
  idProduct: number | null;
  idUser: number | null;
  createdAt: Date;
  expiresAt: Date;
}

export interface ShoppingCartAttributes {
  idCart: number;
  idUser: number;
  idProduct: number;
  quantity: number;
  unitPrice: number;
  cartStatus: string;
}

export interface OrderAttributes {
  idOrder: number;
  idUser: number;
  idempotencyKey: string;
  orderStatus: string;
  paymentReference: string | null;
  createdAt: Date;
}

export interface OrderItemAttributes {
  idOrderItem: number;
  idOrder: number;
  idProduct: number | null;
  productName: string;
  quantity: number;
  unitPrice: number;
}

export interface ProductInstance
  extends Model<ProductAttributes, Partial<ProductAttributes>>, ProductAttributes {
  Category?: CategoryInstance;
  Franchise?: FranchiseInstance;
}

export interface CategoryInstance
  extends Model<CategoryAttributes, Partial<CategoryAttributes>>, CategoryAttributes {}

export interface FranchiseInstance
  extends Model<FranchiseAttributes, Partial<FranchiseAttributes>>, FranchiseAttributes {}

export interface UserInstance
  extends Model<UserAttributes, Partial<UserAttributes>>, UserAttributes {
  RememberTokens?: RememberTokenInstance[];
  EmailConfirmationTokens?: EmailConfirmationTokenInstance[];
}

export interface EmailConfirmationTokenInstance
  extends
    Model<EmailConfirmationTokenAttributes, Partial<EmailConfirmationTokenAttributes>>,
    EmailConfirmationTokenAttributes {
  User?: UserInstance;
}

export interface RememberTokenInstance
  extends
    Model<RememberTokenAttributes, Partial<RememberTokenAttributes>>,
    RememberTokenAttributes {
  User?: UserInstance;
}

export interface CustomCommissionRequestInstance
  extends
    Model<CustomCommissionRequestAttributes, Partial<CustomCommissionRequestAttributes>>,
    CustomCommissionRequestAttributes {
  Product?: ProductInstance | null;
}

export interface ShoppingCartInstance
  extends Model<ShoppingCartAttributes, Partial<ShoppingCartAttributes>>, ShoppingCartAttributes {
  product?: ProductInstance;
  User?: UserInstance;
}

export interface OrderInstance
  extends Model<OrderAttributes, Partial<OrderAttributes>>, OrderAttributes {
  items?: OrderItemInstance[];
  User?: UserInstance;
}

export interface OrderItemInstance
  extends Model<OrderItemAttributes, Partial<OrderItemAttributes>>, OrderItemAttributes {
  product?: ProductInstance;
}

export const Product: ModelStatic<ProductInstance>;
export const Category: ModelStatic<CategoryInstance>;
export const Franchise: ModelStatic<FranchiseInstance>;
export const User: ModelStatic<UserInstance>;
export const EmailConfirmationToken: ModelStatic<EmailConfirmationTokenInstance>;
export const RememberToken: ModelStatic<RememberTokenInstance>;
export const ShoppingCart: ModelStatic<ShoppingCartInstance>;
export const CustomCommissionRequest: ModelStatic<CustomCommissionRequestInstance>;
export const Order: ModelStatic<OrderInstance>;
export const OrderItem: ModelStatic<OrderItemInstance>;
export const sequelize: Sequelize;
