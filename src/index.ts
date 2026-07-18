import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import sessionRoutes from './routes/sessionRoutes';
import orderRoutes from './routes/orderRoutes';
import { registerSocketHandlers, startSessionExpirationCheck } from './sockets/socketHandler';

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(cors());
app.use(express.json());

// REST Routes
app.use('/api', sessionRoutes);
app.use('/api/orders', orderRoutes);

// Register Socket.IO handlers
registerSocketHandlers(io);

// Start background session expiration checker
startSessionExpirationCheck(io);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
