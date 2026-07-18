# SyncShop Backend: Real-Time Collaborative Ordering Server

SyncShop Backend is a real-time collaborative group ordering server built with **Node.js**, **Express**, **Socket.IO**, **PostgreSQL**, and **Prisma ORM** in **TypeScript**.

It acts as the single source of truth for group ordering lobbies, synchronizing cart states, managing temporary inventory reservations, and coordinating transaction-safe checkouts under heavy concurrent activity.

---

## 1. System Architecture & real-Time Sync

The server operates on a **hybrid state synchronization model** using REST APIs for bootstrap actions and WebSockets (Socket.IO) for high-frequency collaborative interactions:

### Visual Sequence Flow

```
+------------------+                   +--------------------+                  +---------------+
|  Collaborator    |                   |  SyncShop Server   |                  |  PostgreSQL   |
|  Clients (Webs)  |                   | (Express/Socket.io)|                  |   Database    |
+--------+---------+                   +---------+----------+                  +-------+-------+
         |                                       |                                     |
         | ---- [HTTP POST /api/sessions] -----> |                                     |
         |      (Create Session)                 | ---- [Insert Session and Host] ---->|
         |                                       |                                     |
         | <--- [Return Join Code & Token] ----- |                                     |
         |                                       |                                     |
         | ---- [Socket Event: join_session] --> |                                     |
         |                                       |                                     |
         | <--- [Emit full Room Cart & Stock] -- |                                     |
         |                                       |                                     |
         | ---- [Socket: cart:add_item] -------> |                                     |
         |      (Relative increment)             | ---- [Lock Product Row FOR UPDATE] >|
         |                                       |      (Check Stock & mutate cart)    |
         |                                       |                                     |
         | <--- [Broadcast: cart:updated] ------ |                                     |
         |      (Snapshot to entire lobby)       |                                     |
         |                                       |                                     |
         | <--- [Broadcast: stock:updated] ----- |                                     |
         |      (Global live stock snapshot)     |                                     |
         v                                       v                                     v
```

*(If your markdown viewer supports Mermaid, the interactive version renders below)*

```mermaid
sequenceDiagram
    participant Clients as Collaborative Clients (WebSockets)
    participant Server as SyncShop Server (Express/Socket.IO)
    participant DB as Database (PostgreSQL)

    Clients->>Server: "HTTP POST /api/sessions (Create Session)"
    Server->>DB: "Insert Session and Host Records"
    Server-->>Clients: "Session Code and Participant ID"
    
    Clients->>Server: "Socket Event: join_session"
    Server->>Clients: "Emit cart:updated and participants:updated (Room Snapshot)"

    Clients->>Server: "Socket Event: cart:add_item (Increment Quantity)"
    Note over Server,DB: Exclusive Row Lock on Product
    Server->>DB: "verifyAndMutateCart() (Check Stock and Update Cart)"
    Server->>Clients: "Broadcast cart:updated (Snapshot to Lobby)"
    Server->>Clients: "Broadcast stock:updated (Global stock update)"
```

### State Propagation Flow
1. **REST Bootstrap**: Lobbies are created, joined, and products are listed via HTTP REST. Once a client successfully joins a lobby, it receives a full session snapshot (current participants list, cart items, stock snapshot).
2. **WebSocket Room Join**: The client establishes a Socket.IO connection and joins a room uniquely identified by the `sessionId`.
3. **State Broadcasts**: To guarantee synchronization across clients with varying network latencies, any cart modification or ready status toggle results in a **full-state snapshot broadcast** to all sockets in the room, rather than broadcasting delta changes.

---

## 2. Concurrency & Inventory Consistency

To maintain absolute data integrity under race conditions (e.g., multiple participants rapidly adding the last units of stock simultaneously), the backend implements the following concurrency controls:

### Dynamic Stock Allocation
Available stock for any product is calculated on-the-fly:
$$\text{Available Stock} = \text{Product.totalStock} - \sum \text{CartItems in ACTIVE/LOCKED sessions}$$

This ensures that adding an item to a collaborative cart reserves the stock immediately, showing the item as "Out of Stock" to other sessions before checkout is complete.

### Exclusive Database Row-Level Locking
During cart edits (`verifyAndMutateCart`) and order placement (`order:place`), the server executes a row-level lock on the product table:
```sql
SELECT id FROM "Product" WHERE id = $1 FOR UPDATE;
```
* Any concurrent database transactions attempting to read or modify this product's stock are blocked until the lock is committed or rolled back.
* The stock validation is evaluated *within* this transaction scope, guaranteeing that two parallel checkout requests cannot cause overallocated sales.

### Transactional Checkout Gates
When the host submits a group order:
1. The server locks the `Session` row `FOR UPDATE` to serialize concurrent requests.
2. It verifies inside the transaction that the session is still `ACTIVE`, the requester is indeed the host, all participants are marked `Ready`, and the cart is not empty.
3. Once validated, it creates the order records, decrements the product `totalStock`, clears the cart, and marks the session as `COMPLETED`.

---

## 3. Expiry and Grace Periods

* **Disconnect Grace Period**: When a user's WebSocket disconnects, their participant status changes to offline (`isConnected = false`). A 60-second grace timer is initiated. If they reconnect within 60 seconds, the timer is cleared. If the timer expires, they are deleted from the participant list, their cart items are deleted (releasing reserved stock), and lobby updates are broadcast.
* **Host Abandonment**: If the session host disconnects and their grace period expires (or they explicitly choose to leave), the session status changes to `EXPIRED`, all active cart items are cleared, and remaining participants are notified to return to the home screen.
* **Session Lifetime Expiry**: A background interval job runs every 60 seconds to find active sessions past their 2-hour expiration mark and transition them to `EXPIRED`, releasing reservations.

---

## 4. Key Packages & Modules Used

* **`@prisma/client` & `prisma`**: A typesafe ORM. Used to define the Postgres schema, generate tables, and perform raw SQL database transactions.
* **`socket.io`**: Implements the WebSocket connection protocol, namespaces, and room broadcasts.
* **`express`**: Minimalist web framework for routing REST API calls.
* **`uuid`**: Generates unique session keys, participant IDs, and order IDs.
* **`cors`**: Middleware to configure cross-origin resource sharing, enabling communication with Flutter web clients and local emulators.
* **`ts-node` & `typescript`**: Provides execution and compile-time type-safety over JavaScript.

---

## 5. Development Assumptions

* **Authentication**: The application assumes zero authentication. Users are identified solely by their generated UUIDs associated with their display name.
* **Network Binding**: The server binds to all local network interfaces (`0.0.0.0`) so that physical Android/iOS test devices on the same Wi-Fi can resolve connections.
* **Temporary Stock Allocation**: Stock is reserved immediately upon adding it to a cart rather than at checkout. This matches ticket-booking behaviors (e.g. Ticketmaster).

---

## 6. Setup & Execution

### Prerequisites
* **Node.js**: `v18.x.x` or newer (`v24.2.0` recommended)
* **PostgreSQL**: `v15.x.x` or newer

### Setup Steps
1. **Navigate to Directory**:
   ```bash
   cd syncshop-backend
   ```
2. **Install dependencies**:
   ```bash
   npm install
   ```
3. **Configure Environment Variables**:
   Create a `.env` file based on `.env.example`:
   ```bash
   cp .env.example .env
   ```
   Provide your local PostgreSQL database URL:
   ```env
   DATABASE_URL="postgresql://user:pass@localhost:5432/syncshop?schema=public"
   PORT=3000
   ```
4. **Deploy Migrations & Database Seeds**:
   ```bash
   npx prisma migrate dev --name init
   npx prisma db seed
   ```
5. **Run Development Server**:
   ```bash
   npm run dev
   ```
6. **Execute Concurrency Race Tests**:
   Verify transactional stock locking consistency:
   ```bash
   npx ts-node src/test_concurrency.ts
   ```
