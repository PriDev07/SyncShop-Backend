import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding products...');
  
  // Clear existing products to prevent duplicates on re-run
  await prisma.product.deleteMany({});
  
  const products = [
    {
      name: 'Double Cheeseburger',
      price: 9.99,
      totalStock: 10,
      imageUrl: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=500&auto=format&fit=crop&q=60'
    },
    {
      name: 'Pepperoni Pizza (Large)',
      price: 14.99,
      totalStock: 5,
      imageUrl: 'https://images.unsplash.com/photo-1628840042765-356cda07504e?w=500&auto=format&fit=crop&q=60'
    },
    {
      name: 'Caesar Salad with Grilled Chicken',
      price: 11.49,
      totalStock: 8,
      imageUrl: 'https://images.unsplash.com/photo-1550304943-4f24f54ddde9?w=500&auto=format&fit=crop&q=60'
    },
    {
      name: 'Crispy French Fries (Large)',
      price: 4.49,
      totalStock: 25,
      imageUrl: 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=500&auto=format&fit=crop&q=60'
    },
    {
      name: 'Vanilla Milkshake with Whipped Cream',
      price: 5.99,
      totalStock: 12,
      imageUrl: 'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=500&auto=format&fit=crop&q=60'
    }
  ];

  for (const product of products) {
    await prisma.product.create({
      data: product
    });
  }

  console.log('Products seeded successfully!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
