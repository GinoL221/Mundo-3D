// Order-related component schemas mirror OrderDTO.ts / OrderItemDTO /
// OrderSummaryDTO (application/dtos/OrderDTO.ts) — never guessed.

const orderItemSchema = {
  type: 'object',
  properties: {
    idOrderItem: { type: 'integer' },
    idProduct: { type: 'integer', nullable: true },
    productName: { type: 'string' },
    quantity: { type: 'integer' },
    unitPrice: { type: 'number' },
    subtotal: { type: 'number' },
  },
  required: ['idOrderItem', 'idProduct', 'productName', 'quantity', 'unitPrice', 'subtotal'],
};

const orderSchema = {
  type: 'object',
  properties: {
    idOrder: { type: 'integer' },
    idUser: { type: 'integer' },
    status: { type: 'string' },
    items: { type: 'array', items: { $ref: '#/components/schemas/OrderItem' } },
    totalAmount: { type: 'number' },
    createdAt: { type: 'string', format: 'date-time' },
    paymentReference: { type: 'string', nullable: true },
  },
  required: [
    'idOrder',
    'idUser',
    'status',
    'items',
    'totalAmount',
    'createdAt',
    'paymentReference',
  ],
};

// Mirrors `OrderSummaryDTO` (application/dtos/OrderDTO.ts): the scalar
// subset used by `GET /orders/mine` (order-history spec) — no `items`.
const orderSummarySchema = {
  type: 'object',
  properties: {
    idOrder: { type: 'integer' },
    idUser: { type: 'integer' },
    status: { type: 'string' },
    totalAmount: { type: 'number' },
    createdAt: { type: 'string', format: 'date-time' },
    paymentReference: { type: 'string', nullable: true },
  },
  required: ['idOrder', 'idUser', 'status', 'totalAmount', 'createdAt', 'paymentReference'],
};

const orderCustomerSchema = {
  type: 'object',
  properties: {
    idUser: { type: 'integer' },
    displayName: { type: 'string' },
  },
  required: ['idUser', 'displayName'],
};

const workshopOrderSchema = {
  type: 'object',
  properties: {
    ...orderSchema.properties,
    customer: { $ref: '#/components/schemas/OrderCustomer' },
    payment: {
      type: 'object',
      description: 'Demo only: result of the simulated payment, kept after a manual confirmation.',
      properties: {
        method: { type: 'string', enum: ['card', 'transfer', 'cash', 'mercadopago', 'qr'] },
        status: { type: 'string', enum: ['approved', 'pending', 'rejected'] },
      },
      required: ['method', 'status'],
    },
  },
  required: [...orderSchema.required, 'customer'],
};

export const orderOpenapiSchemas = {
  OrderItem: orderItemSchema,
  Order: orderSchema,
  OrderSummary: orderSummarySchema,
  OrderCustomer: orderCustomerSchema,
  WorkshopOrder: workshopOrderSchema,
};
