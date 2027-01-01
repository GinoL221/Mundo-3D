import { CartAvailability, ShoppingCart } from '../../domain/entities/ShoppingCart';

export interface ShoppingCartDTO {
  idCart: number;
  idUser: number;
  idProduct: number;
  quantity: number;
  unitPrice: number;
  status: string;
  hasPriceDrift: boolean;
  availability: CartAvailability;
  product: {
    idProduct: number;
    nameProduct: string;
    price: number;
    image: string | null;
  };
}

export interface GetCartResult {
  items: ShoppingCartDTO[];
  total: number;
}

export function mapToShoppingCartDTO(entity: ShoppingCart): ShoppingCartDTO {
  const hasDrift = entity.product ? entity.hasPriceDrift(entity.product.price) : false;

  return {
    idCart: entity.idCart,
    idUser: entity.idUser,
    idProduct: entity.idProduct,
    quantity: entity.quantity,
    unitPrice: entity.unitPrice,
    status: entity.status,
    hasPriceDrift: hasDrift,
    availability: entity.availability,
    product: {
      idProduct: entity.idProduct,
      nameProduct: entity.product ? entity.product.nameProduct : 'Unknown Product',
      price: entity.currentPrice,
      image: entity.product ? entity.product.image : null,
    },
  };
}
