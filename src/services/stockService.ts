import prisma from '../db';

/**
 * Get available stock of a single product based on total stock minus active reservations.
 * Active reservations are CartItems in sessions with status ACTIVE or LOCKED.
 */
export async function getAvailableStock(productId: string, tx: any = prisma): Promise<number> {
  const product = await tx.product.findUnique({
    where: { id: productId }
  });
  
  if (!product) {
    throw new Error(`Product not found: ${productId}`);
  }

  const activeReservations = await tx.cartItem.aggregate({
    where: {
      productId,
      session: {
        status: {
          in: ['ACTIVE', 'LOCKED']
        }
      }
    },
    _sum: {
      quantity: true
    }
  });

  const reservedQuantity = activeReservations._sum.quantity || 0;
  return Math.max(0, product.totalStock - reservedQuantity);
}

/**
 * Get available stock snapshot for all products in the database.
 */
export async function getStockSnapshot(tx: any = prisma) {
  const products = await tx.product.findMany();
  const snapshot = [];
  
  for (const product of products) {
    const available = await getAvailableStock(product.id, tx);
    snapshot.push({
      productId: product.id,
      availableStock: available
    });
  }
  
  return snapshot;
}

/**
 * Verify stock and mutate cart in a single transaction.
 * Uses SELECT ... FOR UPDATE to lock the product row and prevent race conditions.
 */
export async function verifyAndMutateCart(
  sessionId: string,
  participantId: string,
  productId: string,
  quantityValue: number,
  addedByName: string,
  isRelative: boolean = false
) {
  return await prisma.$transaction(async (tx) => {
    // 1. Acquire exclusive lock on the product row
    await tx.$executeRaw`SELECT id FROM "Product" WHERE id = ${productId} FOR UPDATE`;

    // 2. Fetch the session status
    const session = await tx.session.findUnique({
      where: { id: sessionId }
    });

    if (!session) {
      throw new Error('SESSION_NOT_FOUND');
    }

    if (session.status !== 'ACTIVE') {
      throw new Error('SESSION_LOCKED_OR_COMPLETED');
    }

    // 3. Find existing cart item for this participant & product in this session
    const existingItem = await tx.cartItem.findFirst({
      where: {
        sessionId,
        participantId,
        productId
      }
    });

    const oldQty = existingItem ? existingItem.quantity : 0;
    
    let targetQuantity: number;
    if (isRelative) {
      targetQuantity = oldQty + quantityValue;
    } else {
      targetQuantity = quantityValue;
    }

    const change = targetQuantity - oldQty;

    // 4. Verify stock if quantity is increasing
    if (change > 0) {
      const availableStock = await getAvailableStock(productId, tx);
      if (availableStock < change) {
        throw new Error('OUT_OF_STOCK');
      }
    }

    // 5. Apply mutation
    if (targetQuantity <= 0) {
      if (existingItem) {
        await tx.cartItem.delete({
          where: { id: existingItem.id }
        });
      }
    } else {
      if (existingItem) {
        await tx.cartItem.update({
          where: { id: existingItem.id },
          data: { quantity: targetQuantity }
        });
      } else {
        await tx.cartItem.create({
          data: {
            sessionId,
            participantId,
            productId,
            quantity: targetQuantity,
            addedByName
          }
        });
      }
    }

    // 6. Fetch updated cart items for the session
    const cartItems = await tx.cartItem.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' }
    });

    // 7. Generate updated stock snapshot
    const stockSnapshot = await getStockSnapshot(tx);

    return { cartItems, stockSnapshot };
  });
}
