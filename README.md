# Commonplace Marketplace

A locally runnable multi-vendor marketplace demo. The Express server serves the frontend and API, while MongoDB persists accounts, listings, session carts, multi-seller orders, buyer delivery details, refund requests, and disputes.

## Requirements

- Node.js 24 or newer.
- MongoDB 6.0 or newer, running locally or available through a MongoDB connection string.
- npm dependencies, including Express and the MongoDB Node.js driver.

## Run locally

From this directory:

```powershell
npm install
npm start
```

Open <http://localhost:3000>. Stop the server with `Ctrl+C`. By default, the server connects to `mongodb://127.0.0.1:27017` and uses the `commonplace_marketplace` database. Override these defaults with `MONGODB_URI` and `MONGODB_DB_NAME`.

For development with automatic restarts, run `npm run dev`. Run the test suite with `npm test`. Tests connect to the local MongoDB instance by default; set `MONGODB_TEST_URI` to use a separate test server. Each run creates and drops its own test database.

To choose a different port, set `PORT` before starting the server. `HOST` defaults to `127.0.0.1`; set it to `0.0.0.0` only when you intentionally want the app reachable from other devices on your network.

## What is server-backed

- Buyer and seller accounts are stored in MongoDB. Passwords are stored as salted scrypt hashes, not plaintext.
- Seller listings are stored in MongoDB, associated with the seller account, and shared between browser sessions. Sellers can view and edit their own listings, prices, and choose from the runtime's supported global currencies.
- A signed-in seller's account name is shown as the shop name in the page branding; the Commonplace marketplace name returns for buyers and signed-out visitors.
- Basket contents use an HTTP-only browser session cookie; order history is associated with the buyer account.
- Buyer purchase history lists each item, quantity, unit price, and line total for every order.
- Checkout reads product prices and basket contents from MongoDB, then creates one parent order document with embedded seller-specific order groups.
- Totals in different currencies remain separate in the basket and order history; the demo does not perform currency conversion.
- Checkout collects a buyer's name, email, phone number, and shipping address and stores those details with the order.
- Sellers can view orders for their own listings, approve them, and mark approved orders delivered.
- Refund and dispute requests are stored against the selected seller order.

This is a demo application, not a production marketplace. It has no inventory management, payment processing, seller payouts, shipping integration, or operator workflow for resolving cases. A refund request only records a case and does not move money. Add account recovery, stronger production security controls, a payment provider, operational controls, and production hosting before accepting real customers or funds. The demo stores personal delivery details in MongoDB. Existing SQLite data is not automatically imported.

## HTTP API

- `POST /api/auth/register` — create a buyer or seller account
- `POST /api/auth/login` — sign in to a buyer or seller account
- `POST /api/auth/logout` — sign out and clear the current session basket
- `GET /api/bootstrap` — products, supported currencies, signed-in account, and role-appropriate basket and orders
- `GET /api/products` — listings
- `POST /api/products` — publish a listing (seller account required)
- `GET /api/seller/products` — current seller's listings
- `PATCH /api/products/:productId` — edit a listing owned by the signed-in seller
- `GET /api/seller/orders` — orders containing the current seller's products, with buyer delivery details
- `PATCH /api/seller-orders/:id/status` — approve an order or mark an approved order delivered
- `GET /api/cart` — current session basket
- `POST /api/cart/items` — add one unit (buyer account required)
- `PATCH /api/cart/items/:productId` — set quantity (zero removes it)
- `DELETE /api/cart/items/:productId` — remove a basket item
- `GET /api/orders` — current session order history
- `POST /api/orders` — create an order from the server-side basket and save buyer delivery details (buyer account required)
- `POST /api/seller-orders/:id/cases` — open a refund request or dispute for one seller group
- `GET /healthz` — server health check
