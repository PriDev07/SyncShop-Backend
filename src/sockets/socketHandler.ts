import { Server, Socket } from 'socket.io';
import prisma from '../db';
import { getStockSnapshot, verifyAndMutateCart, getAvailableStock } from '../services/stockService';

// Map to hold disconnect grace period timers (keyed by participantId)
const disconnectTimers = new Map<string, NodeJS.Timeout>();

export function registerSocketHandlers(io: Server) {
  io.on('connection', (socket: Socket) => {
    console.log(`Socket connected: ${socket.id}`);

    // client -> join_session
    socket.on('join_session', async (payload: { sessionId: string; participantId: string }) => {
      const { sessionId, participantId } = payload;
      if (!sessionId || !participantId) {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'sessionId and participantId are required' });
        return;
      }

      try {
        const session = await prisma.session.findUnique({
          where: { id: sessionId }
        });

        if (!session) {
          socket.emit('error', { code: 'SESSION_NOT_FOUND', message: 'Session not found' });
          return;
        }

        if (session.status !== 'ACTIVE' && session.status !== 'LOCKED') {
          socket.emit('error', { code: 'SESSION_NOT_ACTIVE', message: 'Session is not active' });
          return;
        }

        // Join Socket.IO room
        socket.join(sessionId);

        // Store session and participant IDs in socket data for disconnect handling
        socket.data.sessionId = sessionId;
        socket.data.participantId = participantId;

        // Cancel disconnect grace timer if it exists
        if (disconnectTimers.has(participantId)) {
          clearTimeout(disconnectTimers.get(participantId));
          disconnectTimers.delete(participantId);
        }

        // Update participant connected state
        await prisma.participant.update({
          where: { id: participantId },
          data: { isConnected: true }
        });

        // Broadcast updated participants to room
        const participants = await prisma.participant.findMany({
          where: { sessionId },
          orderBy: { joinedAt: 'asc' }
        });
        io.to(sessionId).emit('participants:updated', { participants });

        // Retrieve current cart & stock snapshot and emit specifically to the joining socket
        const cartItems = await prisma.cartItem.findMany({
          where: { sessionId },
          orderBy: { createdAt: 'asc' }
        });
        const stockSnapshot = await getStockSnapshot();

        socket.emit('cart:updated', { cartItems, stockSnapshot });
        socket.emit('participants:updated', { participants });

        console.log(`Participant ${participantId} joined session room ${sessionId}`);

      } catch (err) {
        console.error('Error in join_session socket event:', err);
        socket.emit('error', { code: 'SERVER_ERROR', message: 'An internal error occurred' });
      }
    });

    // client -> cart:add_item
    socket.on('cart:add_item', async (payload: { sessionId: string; participantId: string; productId: string; quantity: number }) => {
      const { sessionId, participantId, productId, quantity } = payload;
      if (!sessionId || !participantId || !productId || typeof quantity !== 'number' || quantity <= 0) {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid payload for cart:add_item' });
        return;
      }

      try {
        const participant = await prisma.participant.findUnique({
          where: { id: participantId }
        });

        if (!participant) {
          socket.emit('error', { code: 'PARTICIPANT_NOT_FOUND', message: 'Participant not found' });
          return;
        }

        const { cartItems, stockSnapshot } = await verifyAndMutateCart(
          sessionId,
          participantId,
          productId,
          quantity,
          participant.displayName,
          true // isRelative = true
        );

        io.to(sessionId).emit('cart:updated', { cartItems, stockSnapshot });
        
        // Broadcast stock update for the product globally to all sockets
        const updatedStock = stockSnapshot.find(s => s.productId === productId);
        if (updatedStock) {
          io.emit('stock:updated', updatedStock);
        }

      } catch (err: any) {
        if (err.message === 'OUT_OF_STOCK') {
          socket.emit('error', { code: 'OUT_OF_STOCK', message: 'Requested quantity exceeds available stock' });
        } else {
          console.error('Error in cart:add_item:', err);
          socket.emit('error', { code: 'MUTATION_ERROR', message: err.message || 'Failed to add item to cart' });
        }
      }
    });

    // client -> cart:update_quantity
    socket.on('cart:update_quantity', async (payload: { sessionId: string; participantId: string; cartItemId: string; quantity: number }) => {
      const { sessionId, participantId, cartItemId, quantity } = payload;
      if (!sessionId || !participantId || !cartItemId || typeof quantity !== 'number' || quantity < 0) {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid payload for cart:update_quantity' });
        return;
      }

      try {
        const cartItem = await prisma.cartItem.findUnique({
          where: { id: cartItemId }
        });

        if (!cartItem || cartItem.sessionId !== sessionId || cartItem.participantId !== participantId) {
          socket.emit('error', { code: 'CART_ITEM_NOT_FOUND', message: 'Cart item not found' });
          return;
        }

        const participant = await prisma.participant.findUnique({
          where: { id: participantId }
        });

        if (!participant) {
          socket.emit('error', { code: 'PARTICIPANT_NOT_FOUND', message: 'Participant not found' });
          return;
        }

        const { cartItems, stockSnapshot } = await verifyAndMutateCart(
          sessionId,
          participantId,
          cartItem.productId,
          quantity,
          participant.displayName
        );

        io.to(sessionId).emit('cart:updated', { cartItems, stockSnapshot });

        const updatedStock = stockSnapshot.find(s => s.productId === cartItem.productId);
        if (updatedStock) {
          io.emit('stock:updated', updatedStock);
        }

      } catch (err: any) {
        if (err.message === 'OUT_OF_STOCK') {
          socket.emit('error', { code: 'OUT_OF_STOCK', message: 'Requested quantity exceeds available stock' });
        } else {
          console.error('Error in cart:update_quantity:', err);
          socket.emit('error', { code: 'MUTATION_ERROR', message: err.message || 'Failed to update quantity' });
        }
      }
    });

    // client -> cart:remove_item
    socket.on('cart:remove_item', async (payload: { sessionId: string; participantId: string; cartItemId: string }) => {
      const { sessionId, participantId, cartItemId } = payload;
      if (!sessionId || !participantId || !cartItemId) {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid payload for cart:remove_item' });
        return;
      }

      try {
        const cartItem = await prisma.cartItem.findUnique({
          where: { id: cartItemId }
        });

        if (!cartItem || cartItem.sessionId !== sessionId || cartItem.participantId !== participantId) {
          socket.emit('error', { code: 'CART_ITEM_NOT_FOUND', message: 'Cart item not found' });
          return;
        }

        const participant = await prisma.participant.findUnique({
          where: { id: participantId }
        });

        if (!participant) {
          socket.emit('error', { code: 'PARTICIPANT_NOT_FOUND', message: 'Participant not found' });
          return;
        }

        const { cartItems, stockSnapshot } = await verifyAndMutateCart(
          sessionId,
          participantId,
          cartItem.productId,
          0,
          participant.displayName
        );

        io.to(sessionId).emit('cart:updated', { cartItems, stockSnapshot });

        const updatedStock = stockSnapshot.find(s => s.productId === cartItem.productId);
        if (updatedStock) {
          io.emit('stock:updated', updatedStock);
        }

      } catch (err: any) {
        console.error('Error in cart:remove_item:', err);
        socket.emit('error', { code: 'MUTATION_ERROR', message: err.message || 'Failed to remove item' });
      }
    });

    // client -> participant:ready
    socket.on('participant:ready', async (payload: { sessionId: string; participantId: string; isReady: boolean }) => {
      const { sessionId, participantId, isReady } = payload;
      if (!sessionId || !participantId || typeof isReady !== 'boolean') {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid payload for participant:ready' });
        return;
      }

      try {
        await prisma.participant.update({
          where: { id: participantId, sessionId },
          data: { isReady }
        });

        const participants = await prisma.participant.findMany({
          where: { sessionId },
          orderBy: { joinedAt: 'asc' }
        });

        io.to(sessionId).emit('participants:updated', { participants });

      } catch (err) {
        console.error('Error in participant:ready:', err);
        socket.emit('error', { code: 'MUTATION_ERROR', message: 'Failed to update ready state' });
      }
    });

    // client -> order:place (host-only)
    socket.on('order:place', async (payload: { sessionId: string; participantId: string }) => {
      const { sessionId, participantId } = payload;
      if (!sessionId || !participantId) {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid payload for order:place' });
        return;
      }

      try {
        const orderResult = await prisma.$transaction(async (tx) => {
          // 1. Lock the session row to serialize concurrent order placements
          await tx.$executeRaw`SELECT id FROM "Session" WHERE id = ${sessionId} FOR UPDATE`;

          const session = await tx.session.findUnique({
            where: { id: sessionId },
            include: { participants: true }
          });

          if (!session) {
            throw new Error('SESSION_NOT_FOUND');
          }

          if (session.status !== 'ACTIVE') {
            throw new Error('SESSION_NOT_ACTIVE');
          }

          // Host Gate
          if (session.hostId !== participantId) {
            throw new Error('FORBIDDEN');
          }

          // Ready Gate
          const unreadyParticipants = session.participants.filter(p => !p.isReady);
          if (unreadyParticipants.length > 0) {
            const names = unreadyParticipants.map(p => p.displayName).join(', ');
            throw new Error(`PARTICIPANTS_NOT_READY:${names}`);
          }

          const cartItems = await tx.cartItem.findMany({
            where: { sessionId },
            include: { product: true }
          });

          if (cartItems.length === 0) {
            throw new Error('EMPTY_CART');
          }

          // Sort items to prevent deadlocks
          const sortedItems = [...cartItems].sort((a, b) => a.productId.localeCompare(b.productId));

          // Lock product rows
          for (const item of sortedItems) {
            await tx.$executeRaw`SELECT id FROM "Product" WHERE id = ${item.productId} FOR UPDATE`;
          }

          // Verify stock again
          for (const item of cartItems) {
            const product = await tx.product.findUnique({
              where: { id: item.productId }
            });
            if (!product) throw new Error(`PRODUCT_NOT_FOUND:${item.productId}`);

            const available = await getAvailableStock(item.productId, tx);
            if (available < 0) {
              throw new Error(`OUT_OF_STOCK:${product.name}`);
            }
          }

          // Create the Order
          const order = await tx.order.create({
            data: {
              sessionId,
              type: 'GROUP',
              status: 'PLACED'
            }
          });

          // Create OrderItems and Decrement totalStock
          for (const item of cartItems) {
            await tx.orderItem.create({
              data: {
                orderId: order.id,
                productId: item.productId,
                quantity: item.quantity,
                priceAtOrder: item.product.price,
                addedByName: item.addedByName
              }
            });

            await tx.product.update({
              where: { id: item.productId },
              data: {
                totalStock: {
                  decrement: item.quantity
                }
              }
            });
          }

          // Clear all CartItems of the session (releases reservations)
          await tx.cartItem.deleteMany({
            where: { sessionId }
          });

          // Set Session Status to COMPLETED
          await tx.session.update({
            where: { id: sessionId },
            data: { status: 'COMPLETED' }
          });

          return order;
        });

        // Broadcast order:placed and stock updates
        io.to(sessionId).emit('order:placed', { orderId: orderResult.id });

        const finalStockSnapshot = await getStockSnapshot();
        io.to(sessionId).emit('cart:updated', { cartItems: [], stockSnapshot: finalStockSnapshot });
        
        for (const stock of finalStockSnapshot) {
          io.emit('stock:updated', stock);
        }

        console.log(`Group order placed successfully for session ${sessionId}. Order ID: ${orderResult.id}`);

      } catch (err: any) {
        const errorMsg = err.message || '';
        if (errorMsg === 'SESSION_NOT_FOUND') {
          socket.emit('error', { code: 'SESSION_NOT_FOUND', message: 'Session not found' });
        } else if (errorMsg === 'SESSION_NOT_ACTIVE') {
          socket.emit('error', { code: 'SESSION_NOT_ACTIVE', message: 'Session is no longer active' });
        } else if (errorMsg === 'FORBIDDEN') {
          socket.emit('error', { code: 'FORBIDDEN', message: 'Only the host can place the group order' });
        } else if (errorMsg.startsWith('PARTICIPANTS_NOT_READY:')) {
          socket.emit('error', {
            code: 'PARTICIPANTS_NOT_READY',
            message: `Cannot place order. Waiting for: ${errorMsg.split(':')[1]}`
          });
        } else if (errorMsg === 'EMPTY_CART') {
          socket.emit('error', { code: 'EMPTY_CART', message: 'Cannot place order with an empty cart' });
        } else if (errorMsg.startsWith('OUT_OF_STOCK:')) {
          socket.emit('error', { code: 'OUT_OF_STOCK', message: `Stock constraint failed: ${errorMsg.split(':')[1]}` });
        } else {
          console.error('Error placing group order:', err);
          socket.emit('error', { code: 'SERVER_ERROR', message: 'Failed to place group order' });
        }
      }
    });

    // client -> leave_session (explicit leave)
    socket.on('leave_session', async (payload: { sessionId: string; participantId: string }) => {
      const { sessionId, participantId } = payload;
      if (!sessionId || !participantId) {
        socket.emit('error', { code: 'INVALID_PAYLOAD', message: 'Invalid payload for leave_session' });
        return;
      }

      try {
        // Clear grace timer if it exists
        if (disconnectTimers.has(participantId)) {
          clearTimeout(disconnectTimers.get(participantId));
          disconnectTimers.delete(participantId);
        }

        const participant = await prisma.participant.findUnique({
          where: { id: participantId }
        });
        const isHost = participant ? participant.isHost : false;

        await prisma.$transaction(async (tx) => {
          if (isHost) {
            // Expire the session
            await tx.session.update({
              where: { id: sessionId },
              data: { status: 'EXPIRED' }
            });

            // Delete ALL cart items for the session (releasing reservations)
            await tx.cartItem.deleteMany({
              where: { sessionId }
            });
          } else {
            // Delete participant's cart items
            await tx.cartItem.deleteMany({
              where: { sessionId, participantId }
            });
          }

          // Delete participant record
          await tx.participant.delete({
            where: { id: participantId }
          });
        });

        if (isHost) {
          io.to(sessionId).emit('error', { code: 'SESSION_EXPIRED', message: 'The host has left the session. The session has expired.' });
        }

        // Leave socket room
        socket.leave(sessionId);

        // Broadcast updates
        const participants = await prisma.participant.findMany({
          where: { sessionId },
          orderBy: { joinedAt: 'asc' }
        });
        io.to(sessionId).emit('participants:updated', { participants });

        const cartItems = await prisma.cartItem.findMany({
          where: { sessionId },
          orderBy: { createdAt: 'asc' }
        });
        const stockSnapshot = await getStockSnapshot();
        io.to(sessionId).emit('cart:updated', { cartItems, stockSnapshot });

        // Global stock updates
        for (const stock of stockSnapshot) {
          io.emit('stock:updated', stock);
        }

        console.log(`Participant ${participantId} explicitly left session ${sessionId}`);

      } catch (err) {
        console.error('Error in leave_session:', err);
        socket.emit('error', { code: 'SERVER_ERROR', message: 'Failed to leave session' });
      }
    });

    // client socket disconnect
    socket.on('disconnect', async () => {
      const sessionId = socket.data.sessionId;
      const participantId = socket.data.participantId;

      if (sessionId && participantId) {
        console.log(`Socket disconnected for participant ${participantId} in session ${sessionId}. Starting grace period.`);

        try {
          // Check if participant still exists (they might have left explicitly)
          const participant = await prisma.participant.findUnique({
            where: { id: participantId }
          });

          if (!participant) {
            console.log(`Participant ${participantId} has already left the session. Skipping offline marker.`);
            return;
          }

          // Mark participant isConnected = false
          await prisma.participant.update({
            where: { id: participantId },
            data: { isConnected: false }
          });

          // Broadcast updated participants list
          const participants = await prisma.participant.findMany({
            where: { sessionId },
            orderBy: { joinedAt: 'asc' }
          });
          io.to(sessionId).emit('participants:updated', { participants });

          // Start grace timer of 60 seconds
          const timer = setTimeout(async () => {
            try {
              console.log(`Grace period expired for participant ${participantId} in session ${sessionId}. Releasing resources.`);

              const p = await prisma.participant.findUnique({
                where: { id: participantId }
              });

              if (!p) {
                console.log(`Participant ${participantId} has already been removed.`);
                return;
              }

              const wasHost = p.isHost;

              await prisma.$transaction(async (tx) => {
                if (wasHost) {
                  // Expire session
                  await tx.session.update({
                    where: { id: sessionId },
                    data: { status: 'EXPIRED' }
                  });

                  // Clear all cart items of the session
                  await tx.cartItem.deleteMany({
                    where: { sessionId }
                  });
                } else {
                  // Clear participant's cart items
                  await tx.cartItem.deleteMany({
                    where: { sessionId, participantId }
                  });
                }

                // Delete participant record
                await tx.participant.delete({
                  where: { id: participantId }
                });
              });

              if (wasHost) {
                io.to(sessionId).emit('error', { code: 'SESSION_EXPIRED', message: 'The host has left the session. The session has expired.' });
              }

              // Broadcast updated participants list
              const updatedParticipants = await prisma.participant.findMany({
                where: { sessionId },
                orderBy: { joinedAt: 'asc' }
              });
              io.to(sessionId).emit('participants:updated', { participants: updatedParticipants });

              // Broadcast updated cart and stock snapshots
              const cartItems = await prisma.cartItem.findMany({
                where: { sessionId },
                orderBy: { createdAt: 'asc' }
              });
              const stockSnapshot = await getStockSnapshot();
              io.to(sessionId).emit('cart:updated', { cartItems, stockSnapshot });

              // Global stock updates
              for (const stock of stockSnapshot) {
                io.emit('stock:updated', stock);
              }

              disconnectTimers.delete(participantId);
            } catch (err) {
              console.error('Error in disconnect grace timer callback:', err);
            }
          }, 60000);

          disconnectTimers.set(participantId, timer);

        } catch (err) {
          console.error('Error handling socket disconnect:', err);
        }
      }
    });
  });
}

/**
 * Background task to handle session expirations.
 * Evaluates active/locked sessions and mark them EXPIRED if past expiresAt.
 */
export function startSessionExpirationCheck(io: Server) {
  setInterval(async () => {
    try {
      const now = new Date();
      const expiredSessions = await prisma.session.findMany({
        where: {
          expiresAt: {
            lt: now
          },
          status: {
            in: ['ACTIVE', 'LOCKED']
          }
        }
      });

      for (const session of expiredSessions) {
        console.log(`Session ${session.id} expired. Marking EXPIRED and releasing stock.`);

        await prisma.$transaction(async (tx) => {
          // Mark session EXPIRED
          await tx.session.update({
            where: { id: session.id },
            data: { status: 'EXPIRED' }
          });

          // Delete all cart items
          await tx.cartItem.deleteMany({
            where: { sessionId: session.id }
          });
        });

        // Notify room
        io.to(session.id).emit('error', { code: 'SESSION_EXPIRED', message: 'The collaborative ordering session has expired' });

        // Update room with empty cart & updated stock
        const stockSnapshot = await getStockSnapshot();
        io.to(session.id).emit('cart:updated', { cartItems: [], stockSnapshot });

        // Global stock updates
        for (const stock of stockSnapshot) {
          io.emit('stock:updated', stock);
        }
      }
    } catch (err) {
      console.error('Error in session expiration job:', err);
    }
  }, 60000); // Check every 60 seconds
}
