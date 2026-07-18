import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import prisma from '../db';
import { getStockSnapshot } from '../services/stockService';

const router = Router();

function generateJoinCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// POST /sessions -> Create group session (host)
router.post('/sessions', async (req: Request, res: Response): Promise<void> => {
  const { displayName } = req.body;
  if (!displayName || typeof displayName !== 'string') {
    res.status(400).json({ error: 'Display name is required' });
    return;
  }

  let attempts = 0;
  let sessionCreated = false;
  let session: any = null;
  let participant: any = null;

  while (attempts < 5 && !sessionCreated) {
    try {
      const joinCode = generateJoinCode();
      const result = await prisma.$transaction(async (tx) => {
        // Ensure joinCode is unique manually within transaction
        const existing = await tx.session.findUnique({
          where: { joinCode }
        });
        if (existing) {
          throw new Error('COLLISION');
        }

        const sId = uuidv4();
        const pId = uuidv4();

        // Expire in 2 hours
        const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000);

        const newSession = await tx.session.create({
          data: {
            id: sId,
            joinCode,
            hostId: pId,
            status: 'ACTIVE',
            expiresAt
          }
        });

        const newParticipant = await tx.participant.create({
          data: {
            id: pId,
            sessionId: sId,
            displayName,
            isHost: true,
            isReady: false
          }
        });

        return { newSession, newParticipant };
      });

      session = result.newSession;
      participant = result.newParticipant;
      sessionCreated = true;
    } catch (error: any) {
      if (error.message === 'COLLISION' || error.code === 'P2002') {
        attempts++;
        continue;
      }
      console.error('Error creating session:', error);
      res.status(500).json({ error: 'Failed to create session' });
      return;
    }
  }

  if (!sessionCreated) {
    res.status(500).json({ error: 'Failed to generate unique join code. Please try again.' });
    return;
  }

  res.status(201).json({
    sessionId: session.id,
    joinCode: session.joinCode,
    participantId: participant.id,
    session
  });
});

// POST /sessions/:joinCode/join -> Join with displayName, returns participantId + snapshot
router.post('/sessions/:joinCode/join', async (req: Request, res: Response): Promise<void> => {
  const { joinCode } = req.params;
  const { displayName } = req.body;

  if (!displayName || typeof displayName !== 'string') {
    res.status(400).json({ error: 'Display name is required' });
    return;
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { joinCode }
      });

      if (!session) {
        throw new Error('SESSION_NOT_FOUND');
      }

      if (session.status !== 'ACTIVE') {
        throw new Error('SESSION_NOT_ACTIVE');
      }

      const pId = uuidv4();
      const participant = await tx.participant.create({
        data: {
          id: pId,
          sessionId: session.id,
          displayName,
          isHost: false,
          isReady: false
        }
      });

      return { session, participant };
    });

    // Fetch full snapshot
    const participants = await prisma.participant.findMany({
      where: { sessionId: result.session.id },
      orderBy: { joinedAt: 'asc' }
    });

    const cartItems = await prisma.cartItem.findMany({
      where: { sessionId: result.session.id },
      orderBy: { createdAt: 'asc' }
    });

    const stockSnapshot = await getStockSnapshot();

    res.status(200).json({
      participantId: result.participant.id,
      sessionId: result.session.id,
      snapshot: {
        session: result.session,
        participants,
        cartItems,
        stockSnapshot
      }
    });

  } catch (error: any) {
    if (error.message === 'SESSION_NOT_FOUND') {
      res.status(404).json({ error: 'Session not found' });
    } else if (error.message === 'SESSION_NOT_ACTIVE') {
      res.status(400).json({ error: 'Session is no longer active' });
    } else {
      console.error('Error joining session:', error);
      res.status(500).json({ error: 'Failed to join session' });
    }
  }
});

// GET /sessions/:sessionId/state -> Full state snapshot (reconnect / initial load)
router.get('/sessions/:sessionId/state', async (req: Request, res: Response): Promise<void> => {
  const { sessionId } = req.params;

  try {
    const session = await prisma.session.findUnique({
      where: { id: sessionId }
    });

    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    const participants = await prisma.participant.findMany({
      where: { sessionId },
      orderBy: { joinedAt: 'asc' }
    });

    const cartItems = await prisma.cartItem.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' }
    });

    const stockSnapshot = await getStockSnapshot();

    res.status(200).json({
      session,
      participants,
      cartItems,
      stockSnapshot
    });
  } catch (error) {
    console.error('Error getting session state:', error);
    res.status(500).json({ error: 'Failed to retrieve session state' });
  }
});

// GET /products -> List products with live available stock
router.get('/products', async (req: Request, res: Response): Promise<void> => {
  try {
    const products = await prisma.product.findMany();
    const stockSnapshot = await getStockSnapshot();
    res.status(200).json({
      products,
      stockSnapshot
    });
  } catch (error) {
    console.error('Error fetching products:', error);
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

export default router;
