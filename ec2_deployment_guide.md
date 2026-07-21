# AWS EC2 Production Deployment Guide: SyncShop

Deploying the **SyncShop Backend** to an AWS EC2 instance is a highly robust solution for hosting a working prototype. Since this stack uses persistent WebSockets (Socket.IO) and PostgreSQL, we need a persistent environment rather than a serverless one.

Below are the security settings, server configurations, reverse-proxy mappings, and runner parameters required to set this up.

---

## 1. AWS EC2 Security Group Configurations
By default, AWS blocks all incoming traffic to your EC2 instance. You must configure the Security Group associated with your EC2 instance to allow the following inbound traffic:

| Protocol | Port Range | Source | Purpose |
|---|---|---|---|
| **SSH (TCP)** | `22` | My IP (or `0.0.0.0/0`) | Accessing your EC2 terminal |
| **HTTP (TCP)** | `80` | `0.0.0.0/0` | Let's Encrypt SSL validation and redirecting |
| **HTTPS (TCP)** | `443` | `0.0.0.0/0` | Secure incoming client calls (REST + WSS) |
| **Express Port (TCP)** | `3000` | `0.0.0.0/0` | Direct backend port (if Nginx is not proxying yet) |

---

## 2. Server Environment Setup (Ubuntu Server Recommended)

Once you SSH into your EC2 instance, execute the following commands to install Node.js, Git, Nginx, PM2, and PostgreSQL:

### A. Install Node.js & Git
```bash
sudo apt update
sudo apt install -y curl git
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

### B. Install and Configure PostgreSQL (If hosting DB on the same EC2 instance)
*If you are using AWS RDS PostgreSQL instead, skip this step and use the RDS connection string.*
```bash
sudo apt install -y postgresql postgresql-contrib
# Log in as postgres user
sudo -i -u postgres
# Create database and user
psql
CREATE DATABASE syncshop;
CREATE USER syncshop_user WITH PASSWORD 'secure_password_here';
GRANT ALL PRIVILEGES ON DATABASE syncshop TO syncshop_user;
\q
exit
```
Your local connection string will be:
`postgresql://syncshop_user:secure_password_here@localhost:5432/syncshop?schema=public`

### C. Clone and Build Backend Project
```bash
git clone https://github.com/PriDev07/SyncShop-Backend.git
cd SyncShop-Backend
npm install
```
Configure environment variables:
```bash
cp .env.example .env
nano .env
```
Update the `.env` parameters:
```env
DATABASE_URL="postgresql://syncshop_user:secure_password_here@localhost:5432/syncshop?schema=public"
PORT=3000
```
Run Prisma migrations and seeds:
```bash
npx prisma migrate deploy
npx prisma db seed
npm run build
```

### D. Install PM2 (Process Manager)
PM2 keeps your backend server running continuously in the background and restarts it automatically if the server reboots or crashes:
```bash
sudo npm install -g pm2
pm2 start dist/index.js --name syncshop-backend
# Set up startup script so PM2 boots on instance restarts
pm2 startup
pm2 save
```

---

## 3. Reverse Proxy Configuration (Nginx with WebSockets)

It is highly recommended to place Nginx in front of Node.js to handle SSL certificate termination (HTTPS/WSS) and forward traffic to `localhost:3000`.

### A. Install Nginx
```bash
sudo apt install -y nginx
```

### B. Configure Nginx Site Block
Create a site configuration file:
```bash
sudo nano /etc/nginx/sites-available/syncshop
```
Paste the configuration below (replace `your-domain.com` with your EC2 elastic IP or a mapped domain name):
```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;

        # WebSocket support headers for Socket.IO
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Disable buffering for real-time responsiveness
        proxy_buffering off;
    }
}
```
Enable the site block and reload Nginx:
```bash
sudo ln -s /etc/nginx/sites-available/syncshop /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

### C. Add SSL (HTTPS / WSS) via Certbot
To communicate with mobile apps (especially iOS), SSL is mandatory. Use Certbot to acquire a free Let's Encrypt certificate:
```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
```
*Certbot will automatically modify your Nginx file to enable SSL on port 443 and redirect all HTTP traffic to HTTPS.*

---

## 4. Updates Required on the Flutter Client

Once the EC2 backend is fully running on `https://your-domain.com`, you must update the network properties on the Flutter app before building your production/prototype APK:

1. **Open** [lib/core/constants.dart](file:///Users/priyanshulohani/Desktop/Projects/syncshop/syncshop-frontend/lib/core/constants.dart).
2. **Update the endpoint**:
   ```dart
   class AppConstants {
     // Production EC2 URL (Use HTTPS)
     static const String productionServerUrl = "https://your-domain.com";

     static String get baseUrl => productionServerUrl;

     static String get socketUrl => baseUrl;
   }
   ```
3. **Rebuild the Flutter APK**:
   ```bash
   flutter clean
   flutter pub get
   flutter pub run build_runner build --delete-conflicting-outputs
   flutter build apk --release
   ```
