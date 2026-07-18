import { Router, Request, Response } from 'express';
import prisma from '../db';
import { getAvailableStock } from '../services/stockService';

const router = Router();

// POST /orders/solo -> Place a solo order
router.post('/solo', async (req: Request, res: Response): Promise<void> => {
  const { items } = req.body; // Expects array of { productId: string, quantity: number }

  if (!items || !Array.isArray(items) || items.length === 0) {
    res.status(400).json({ error: 'Order items are required and must be a non-empty array' });
    return;
  }

  // Validate quantities
  for (const item of items) {
    if (!item.productId || typeof item.quantity !== 'number' || item.quantity <= 0) {
      res.status(400).json({ error: 'Invalid order items format' });
      return;
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 1. Sort item productIds to lock them in a deterministic order and prevent database deadlocks
      const sortedItems = [...items].sort((a, b) => a.productId.localeCompare(b.productId));

      // 2. Lock all relevant product rows
      for (const item of sortedItems) {
        await tx.$executeRaw`SELECT id FROM "Product" WHERE id = ${item.productId} FOR UPDATE`;
      }

      const orderItemsToCreate = [];

      // 3. Verify stock and prepare order item records
      for (const item of items) {
        const product = await tx.product.findUnique({
          where: { id: item.productId }
        });

        if (!product) {
          throw new Error(`PRODUCT_NOT_FOUND:${item.productId}`);
        }

        const available = await getAvailableStock(item.productId, tx);
        if (available < item.quantity) {
          throw new Error(`OUT_OF_STOCK:${product.name}`);
        }

        orderItemsToCreate.push({
          productId: item.productId,
          quantity: item.quantity,
          priceAtOrder: product.price
        });
      }

      // 4. Create the Order
      const order = await tx.order.create({
        data: {
          type: 'SOLO',
          status: 'PLACED'
        }
      });

      // 5. Create OrderItems & Decrement Product totalStock
      for (const orderItem of orderItemsToCreate) {
        await tx.orderItem.create({
          data: {
            orderId: order.id,
            productId: orderItem.productId,
            quantity: orderItem.quantity,
            priceAtOrder: orderItem.priceAtOrder
          }
        });

        await tx.product.update({
          where: { id: orderItem.productId },
          data: {
            totalStock: {
              decrement: orderItem.quantity
            }
          }
        });
      }

      // Return the order with order items
      return await tx.order.findUnique({
        where: { id: order.id },
        include: {
          orderItems: {
            include: {
              product: true
            }
          }
        }
      });
    });

    res.status(201).json({
      message: 'Solo order placed successfully',
      order: result
    });

  } catch (error: any) {
    const errorMsg = error.message || '';
    if (errorMsg.startsWith('PRODUCT_NOT_FOUND:')) {
      const prodId = errorMsg.split(':')[1];
      res.status(404).json({ error: `Product not found: ${prodId}` });
    } else if (errorMsg.startsWith('OUT_OF_STOCK:')) {
      const prodName = errorMsg.split(':')[1];
      res.status(400).json({ error: `Product ${prodName} is out of stock` });
    } else {
      console.error('Error placing solo order:', error);
      res.status(500).json({ error: 'Failed to place solo order' });
    }
  }
});

export default router;
