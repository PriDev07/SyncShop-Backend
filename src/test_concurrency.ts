import prisma from './db';
import { verifyAndMutateCart, getAvailableStock } from './services/stockService';
import { v4 as uuidv4 } from 'uuid';

async function runConcurrencyTest() {
  console.log('--- STARTING CONCURRENCY RACE TEST ---');

  // 1. Set up test data
  // Create a product with totalStock = 1
  const testProduct = await prisma.product.create({
    data: {
      name: 'RACING_BURGER_TEST',
      price: 10.99,
      totalStock: 1,
      imageUrl: null
    }
  });
  console.log(`Created test product with 1 stock. ID: ${testProduct.id}`);

  // Create a test session
  const sessionId = uuidv4();
  await prisma.session.create({
    data: {
      id: sessionId,
      joinCode: 'RACE99',
      hostId: 'host-id',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000)
    }
  });

  // Create two participants
  const hostId = 'host-id';
  const participantBId = 'participant-b-id';

  await prisma.participant.createMany({
    data: [
      { id: hostId, sessionId, displayName: 'Alice', isHost: true },
      { id: participantBId, sessionId, displayName: 'Bob', isHost: false }
    ]
  });
  console.log('Created test session and two racing participants (Alice and Bob).');

  // 2. Perform concurrent mutations racing for the last 1 stock unit
  console.log('Triggering concurrent verifyAndMutateCart calls simultaneously...');

  const promiseAlice = verifyAndMutateCart(sessionId, hostId, testProduct.id, 1, 'Alice');
  const promiseBob = verifyAndMutateCart(sessionId, participantBId, testProduct.id, 1, 'Bob');

  const results = await Promise.allSettled([promiseAlice, promiseBob]);

  let successCount = 0;
  let oosCount = 0;
  let otherErrorCount = 0;

  results.forEach((res, index) => {
    const name = index === 0 ? 'Alice' : 'Bob';
    if (res.status === 'fulfilled') {
      console.log(`[SUCCESS] Participant ${name} successfully reserved the product.`);
      successCount++;
    } else {
      const errMsg = res.reason?.message || '';
      console.log(`[FAILURE] Participant ${name} failed. Reason: ${errMsg}`);
      if (errMsg.includes('OUT_OF_STOCK')) {
        oosCount++;
      } else {
        otherErrorCount++;
      }
    }
  });

  // 3. Assertions
  console.log('\n--- VERIFYING RESULTS ---');
  console.log(`Successes: ${successCount} (Expected: 1)`);
  console.log(`Out Of Stock errors: ${oosCount} (Expected: 1)`);

  const finalCartItems = await prisma.cartItem.findMany({
    where: { sessionId, productId: testProduct.id }
  });

  const totalReservedQty = finalCartItems.reduce((acc, item) => acc + item.quantity, 0);
  console.log(`Total items reserved in cart: ${totalReservedQty} (Expected: 1)`);

  const finalAvailableStock = await getAvailableStock(testProduct.id);
  console.log(`Final calculated available stock: ${finalAvailableStock} (Expected: 0)`);

  // Cleanup test product and session records to keep DB clean
  await prisma.cartItem.deleteMany({ where: { sessionId } });
  await prisma.participant.deleteMany({ where: { sessionId } });
  await prisma.session.delete({ where: { id: sessionId } });
  await prisma.product.delete({ where: { id: testProduct.id } });
  console.log('Cleaned up test database records.');

  if (successCount === 1 && oosCount === 1 && totalReservedQty === 1 && finalAvailableStock === 0) {
    console.log('✅ CONCURRENCY TEST PASSED PERFECTLY!');
    process.exit(0);
  } else {
    console.log('❌ CONCURRENCY TEST FAILED!');
    process.exit(1);
  }
}

runConcurrencyTest().catch((err) => {
  console.error('Test errored out:', err);
  process.exit(1);
});
