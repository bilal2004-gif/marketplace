"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID, scryptSync, timingSafeEqual } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const express = require("express");

const ROOT = __dirname;
const DEFAULT_DATABASE = path.join(ROOT, "data", "marketplace.sqlite");
const CATEGORIES = new Set(["Home", "Accessories", "Furniture", "Wellness", "Clothing", "Art & paper"]);
const CURRENCY_DISPLAY_NAMES = new Intl.DisplayNames(["en"], { type: "currency" });
const CURRENCIES = Intl.supportedValuesOf("currency").map((code) => ({
  code,
  label: `${CURRENCY_DISPLAY_NAMES.of(code)} (${code})`,
  fractionDigits: new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits
}));
const CURRENCY_CODES = new Set(CURRENCIES.map((currency) => currency.code));
const CURRENCY_FACTORS = new Map(CURRENCIES.map((currency) => [
  currency.code,
  10 ** currency.fractionDigits
]));
const DEFAULT_IMAGE = "https://images.unsplash.com/photo-1490312278390-ab64016e0aa9?auto=format&fit=crop&w=720&q=82";

function currencyFactor(currency) {
  const factor = CURRENCY_FACTORS.get(currency);
  if (!factor) throw new HttpError(400, "Choose a supported currency.");
  return factor;
}

const SEED_PRODUCTS = [
  ["p1", "Ripple stoneware vase", "Atelier Sunday", 4800, "Home", "MADE BY HAND", "https://images.unsplash.com/photo-1578749556568-bc2c40e68b61?auto=format&fit=crop&w=720&q=82"],
  ["p2", "The everyday market tote", "Morrow Goods", 3600, "Accessories", "SMALL BATCH", "https://images.unsplash.com/photo-1590874103328-eac38a683ce7?auto=format&fit=crop&w=720&q=82"],
  ["p3", "Soft form lounge chair", "Good Form Studio", 32000, "Furniture", "SELLER FAVORITE", "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?auto=format&fit=crop&w=720&q=82"],
  ["p4", "Citrus grove candle", "Kindred Ritual", 2800, "Wellness", "PLANT-BASED", "https://images.unsplash.com/photo-1603006905003-be475563bc59?auto=format&fit=crop&w=720&q=82"],
  ["p5", "Hand-thrown breakfast bowl", "Atelier Sunday", 3400, "Home", "MADE BY HAND", "https://images.unsplash.com/photo-1493106641515-6b5631de4bb9?auto=format&fit=crop&w=720&q=82"],
  ["p6", "Weekend linen shirt", "Morrow Goods", 8400, "Clothing", "NATURAL FIBERS", "https://images.unsplash.com/photo-1598033129183-c4f50c736f10?auto=format&fit=crop&w=720&q=82"],
  ["p7", "Wildflower field print", "June & Paper", 4200, "Art & paper", "PRINTED LOCALLY", "https://images.unsplash.com/photo-1579783902614-a3fb3927b6a5?auto=format&fit=crop&w=720&q=82"],
  ["p8", "Reclaimed oak side table", "Good Form Studio", 19500, "Furniture", "RECYCLED MATERIALS", "https://images.unsplash.com/photo-1499933374294-4584851497cc?auto=format&fit=crop&w=720&q=82"]
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('buyer', 'seller')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      user_id TEXT REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      seller TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents > 0),
      category TEXT NOT NULL,
      badge TEXT NOT NULL,
      image TEXT NOT NULL,
      created_at TEXT NOT NULL,
      seller_user_id TEXT REFERENCES users(id),
      currency TEXT NOT NULL DEFAULT 'USD'
    );
    CREATE TABLE IF NOT EXISTS carts (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      PRIMARY KEY (session_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id),
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      created_at TEXT NOT NULL,
      buyer_user_id TEXT REFERENCES users(id),
      buyer_name TEXT,
      buyer_email TEXT,
      buyer_phone TEXT,
      shipping_address TEXT,
      shipping_city TEXT,
      shipping_region TEXT,
      shipping_postal_code TEXT,
      shipping_country TEXT
    );
    CREATE TABLE IF NOT EXISTS seller_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      seller_user_id TEXT REFERENCES users(id),
      seller TEXT NOT NULL,
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'placed'
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_order_id INTEGER NOT NULL REFERENCES seller_orders(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      title TEXT NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      currency TEXT NOT NULL DEFAULT 'USD'
    );
    CREATE TABLE IF NOT EXISTS order_totals (
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      currency TEXT NOT NULL,
      total_minor_units INTEGER NOT NULL CHECK (total_minor_units >= 0),
      PRIMARY KEY (order_id, currency)
    );
    CREATE TABLE IF NOT EXISTS cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_order_id INTEGER NOT NULL UNIQUE REFERENCES seller_orders(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('refund', 'dispute')),
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_session_created ON orders(session_id, created_at);
    CREATE INDEX IF NOT EXISTS seller_orders_order ON seller_orders(order_id);
    CREATE INDEX IF NOT EXISTS order_items_seller_order ON order_items(seller_order_id);
  `);

  const ensureColumn = (table, column, definition) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((entry) => entry.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  ensureColumn("sessions", "user_id", "TEXT REFERENCES users(id)");
  ensureColumn("products", "seller_user_id", "TEXT REFERENCES users(id)");
  ensureColumn("products", "currency", "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn("seller_orders", "seller_user_id", "TEXT REFERENCES users(id)");
  ensureColumn("seller_orders", "currency", "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn("order_items", "currency", "TEXT NOT NULL DEFAULT 'USD'");
  ensureColumn("orders", "buyer_user_id", "TEXT REFERENCES users(id)");
  for (const column of ["buyer_name", "buyer_email", "buyer_phone", "shipping_address", "shipping_city", "shipping_region", "shipping_postal_code", "shipping_country"]) {
    ensureColumn("orders", column, "TEXT");
  }
  const restrictedCurrencySchema = ["products", "seller_orders", "order_items", "order_totals"].some((table) => {
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    return schema && /CHECK\s*\(\s*currency\s+IN\s*\(\s*'USD'\s*,\s*'INR'\s*\)\s*\)/i.test(schema.sql);
  });
  if (restrictedCurrencySchema) {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE products_currency_migration (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          seller TEXT NOT NULL,
          price_cents INTEGER NOT NULL CHECK (price_cents > 0),
          category TEXT NOT NULL,
          badge TEXT NOT NULL,
          image TEXT NOT NULL,
          created_at TEXT NOT NULL,
          seller_user_id TEXT REFERENCES users(id),
          currency TEXT NOT NULL DEFAULT 'USD'
        );
        CREATE TABLE seller_orders_currency_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          seller_user_id TEXT REFERENCES users(id),
          seller TEXT NOT NULL,
          total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
          currency TEXT NOT NULL DEFAULT 'USD',
          status TEXT NOT NULL DEFAULT 'placed'
        );
        CREATE TABLE order_items_currency_migration (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          seller_order_id INTEGER NOT NULL REFERENCES seller_orders_currency_migration(id) ON DELETE CASCADE,
          product_id TEXT NOT NULL REFERENCES products_currency_migration(id),
          title TEXT NOT NULL,
          unit_price_cents INTEGER NOT NULL,
          quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
          currency TEXT NOT NULL DEFAULT 'USD'
        );
        CREATE TABLE order_totals_currency_migration (
          order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          currency TEXT NOT NULL,
          total_minor_units INTEGER NOT NULL CHECK (total_minor_units >= 0),
          PRIMARY KEY (order_id, currency)
        );
        INSERT INTO products_currency_migration
          SELECT id, title, seller, price_cents, category, badge, image, created_at, seller_user_id, currency
          FROM products;
        INSERT INTO seller_orders_currency_migration
          SELECT id, order_id, seller_user_id, seller, total_cents, currency, status FROM seller_orders;
        INSERT INTO order_items_currency_migration
          SELECT id, seller_order_id, product_id, title, unit_price_cents, quantity, currency FROM order_items;
        INSERT INTO order_totals_currency_migration
          SELECT order_id, currency, total_minor_units FROM order_totals;
        DROP TABLE order_items;
        DROP TABLE seller_orders;
        DROP TABLE products;
        DROP TABLE order_totals;
        ALTER TABLE products_currency_migration RENAME TO products;
        ALTER TABLE seller_orders_currency_migration RENAME TO seller_orders;
        ALTER TABLE order_items_currency_migration RENAME TO order_items;
        ALTER TABLE order_totals_currency_migration RENAME TO order_totals;
      `);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      db.exec("PRAGMA foreign_keys = ON");
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS seller_orders_order ON seller_orders(order_id);
    CREATE INDEX IF NOT EXISTS order_items_seller_order ON order_items(seller_order_id);
  `);
  db.exec("CREATE INDEX IF NOT EXISTS orders_buyer_created ON orders(buyer_user_id, created_at)");
  db.exec("CREATE INDEX IF NOT EXISTS seller_orders_seller ON seller_orders(seller_user_id, order_id)");
  db.exec(`
    UPDATE seller_orders
    SET seller_user_id = (
      SELECT MIN(p.seller_user_id)
      FROM order_items oi
      JOIN products p ON p.id = oi.product_id
      WHERE oi.seller_order_id = seller_orders.id
    )
    WHERE seller_user_id IS NULL
      AND (
        SELECT COUNT(DISTINCT p.seller_user_id)
        FROM order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.seller_order_id = seller_orders.id
      ) = 1
      AND NOT EXISTS (
        SELECT 1
        FROM order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.seller_order_id = seller_orders.id AND p.seller_user_id IS NULL
      )
  `);

  const count = db.prepare("SELECT COUNT(*) AS count FROM products").get().count;
  if (count === 0) {
    const insert = db.prepare(`
      INSERT INTO products (id, title, seller, price_cents, category, badge, image, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const now = Date.now();
    db.exec("BEGIN");
    try {
      SEED_PRODUCTS.forEach((product, index) => {
        insert.run(...product, new Date(now + index).toISOString());
      });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  return db;
}

function publicProduct(row) {
  return {
    id: row.id,
    title: row.title,
    seller: row.seller,
    price: row.price_cents / currencyFactor(row.currency || "USD"),
    currency: row.currency || "USD",
    category: row.category,
    badge: row.badge,
    image: row.image,
    added: Date.parse(row.created_at)
  };
}

function productList(db) {
  return db.prepare("SELECT * FROM products ORDER BY created_at DESC").all().map(publicProduct);
}

function cartFor(db, sessionId) {
  const rows = db.prepare("SELECT product_id, quantity FROM carts WHERE session_id = ?").all(sessionId);
  return Object.fromEntries(rows.map((row) => [row.product_id, row.quantity]));
}

function ordersFor(db, userId) {
  const orders = db.prepare(`
    SELECT id, total_cents, created_at, buyer_name, buyer_email, buyer_phone,
           shipping_address, shipping_city, shipping_region, shipping_postal_code, shipping_country
    FROM orders WHERE buyer_user_id = ? ORDER BY created_at DESC
  `).all(userId);
  const sellerOrders = db.prepare(`
    SELECT so.id, so.order_id, so.seller, so.seller_user_id, so.total_cents, so.currency, so.status,
           c.type AS case_type, c.reason AS case_reason
    FROM seller_orders so
    LEFT JOIN cases c ON c.seller_order_id = so.id
    WHERE so.order_id = ?
    ORDER BY so.id
  `);
  const orderItems = db.prepare(`
    SELECT title, unit_price_cents, quantity, currency
    FROM order_items WHERE seller_order_id = ? ORDER BY id
  `);
  const orderTotals = db.prepare(`
    SELECT currency, total_minor_units
    FROM order_totals WHERE order_id = ? ORDER BY currency
  `);
  return orders.map((order) => {
    const sellerRows = sellerOrders.all(order.id);
    const sellers = sellerRows.map((sellerOrder) => ({
      id: sellerOrder.id,
      seller: sellerOrder.seller,
      total: sellerOrder.total_cents / currencyFactor(sellerOrder.currency),
      currency: sellerOrder.currency,
      status: displaySellerOrderStatus(sellerOrder),
      note: sellerOrder.case_reason,
      items: orderItems.all(sellerOrder.id).map((item) => ({
        title: item.title,
        price: item.unit_price_cents / currencyFactor(item.currency),
        quantity: item.quantity,
        currency: item.currency
      }))
    }));
    const sellerCount = new Set(sellerRows.map((seller) =>
      seller.seller_user_id || `legacy:${seller.seller}`
    )).size;
    const savedTotals = orderTotals.all(order.id);
    const derivedTotals = new Map();
    sellerRows.forEach((seller) => {
      derivedTotals.set(seller.currency,
        (derivedTotals.get(seller.currency) || 0) + seller.total_cents);
    });
    const currencyTotals = savedTotals.length
      ? savedTotals.map((total) => ({
        currency: total.currency,
        total: total.total_minor_units / currencyFactor(total.currency)
      }))
      : derivedTotals.size
        ? Array.from(derivedTotals, ([currency, total]) => ({
          currency, total: total / currencyFactor(currency)
        }))
        : [{ currency: "USD", total: order.total_cents / currencyFactor("USD") }];
    return {
      id: order.id,
      createdAt: order.created_at,
      total: currencyTotals.length === 1 ? currencyTotals[0].total : null,
      currencyTotals,
      sellerCount,
      buyer: {
        name: order.buyer_name,
        email: order.buyer_email,
        phone: order.buyer_phone,
        address: order.shipping_address,
        city: order.shipping_city,
        region: order.shipping_region,
        postalCode: order.shipping_postal_code,
        country: order.shipping_country
      },
      sellers
    };
  });
}

function displaySellerOrderStatus(order) {
  if (order.case_type === "refund") return "Refund requested";
  if (order.case_type === "dispute") return "Dispute open";
  if (order.status === "approved") return "Approved";
  if (order.status === "delivered") return "Delivered";
  return "Order placed";
}

function sellerOrdersFor(db, sellerId) {
  const rows = db.prepare(`
    SELECT so.id, so.order_id, so.seller, so.total_cents, so.currency, so.status,
           o.created_at, o.buyer_name, o.buyer_email, o.buyer_phone,
           o.shipping_address, o.shipping_city, o.shipping_region,
           o.shipping_postal_code, o.shipping_country,
           c.type AS case_type, c.reason AS case_reason
    FROM seller_orders so
    JOIN orders o ON o.id = so.order_id
    LEFT JOIN cases c ON c.seller_order_id = so.id
    WHERE so.seller_user_id = ?
    ORDER BY o.created_at DESC, so.id
  `).all(sellerId);
  const items = db.prepare(`
    SELECT title, unit_price_cents, quantity, currency
    FROM order_items WHERE seller_order_id = ? ORDER BY id
  `);
  return rows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    createdAt: row.created_at,
    total: row.total_cents / currencyFactor(row.currency),
    currency: row.currency,
    status: displaySellerOrderStatus(row),
    note: row.case_reason,
    buyer: {
      name: row.buyer_name,
      email: row.buyer_email,
      phone: row.buyer_phone,
      address: row.shipping_address,
      city: row.shipping_city,
      region: row.shipping_region,
      postalCode: row.shipping_postal_code,
      country: row.shipping_country
    },
    items: items.all(row.id).map((item) => ({
      title: item.title,
      price: item.unit_price_cents / currencyFactor(item.currency),
      quantity: item.quantity,
      currency: item.currency
    }))
  }));
}

function sendJson(response, status, value, headers = {}) {
  response.status(status).set({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers
  }).json(value);
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const separator = part.indexOf("=");
    if (separator < 0) return ["", ""];
    return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
  }).filter(([key]) => key));
}

async function readJson(request) {
  if (!String(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "Send request data as JSON.");
  }
  if (request.body === undefined) throw new HttpError(400, "Request body must be valid JSON.");
  return request.body;
}

function requiredText(value, label, maxLength) {
  if (typeof value !== "string") throw new HttpError(400, `${label} is required.`);
  const text = value.trim();
  if (!text || text.length > maxLength) throw new HttpError(400, `${label} must be 1–${maxLength} characters.`);
  return text;
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function imageUrl(value) {
  if (value === undefined || value === null || value === "") return DEFAULT_IMAGE;
  if (typeof value !== "string" || value.length > 1000) throw new HttpError(400, "Image URL is invalid.");
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") throw new Error("Unsupported protocol");
    return url.href;
  } catch {
    throw new HttpError(400, "Image URL must be a valid HTTPS URL.");
  }
}

function productDetails(body) {
  const title = requiredText(body.title, "Product name", 70);
  const category = requiredText(body.category, "Category", 40);
  if (!CATEGORIES.has(category)) throw new HttpError(400, "Choose a supported product category.");
  const price = Number(body.price);
  if (!Number.isFinite(price) || price <= 0 || price > 100000) {
    throw new HttpError(400, "Price must be greater than zero and at most 100,000 in the selected currency.");
  }
  const currency = body.currency === undefined ? "USD" : body.currency;
  if (!CURRENCY_CODES.has(currency)) throw new HttpError(400, "Choose a supported currency.");
  const priceCents = Math.round(price * currencyFactor(currency));
  if (priceCents < 1) throw new HttpError(400, "Price is below the minimum for this currency.");
  return {
    title,
    category,
    priceCents,
    currency,
    image: imageUrl(body.image)
  };
}

function createMarketplaceServer(options = {}) {
  const databasePath = options.databasePath || DEFAULT_DATABASE;
  const publicDirectory = path.resolve(options.publicDirectory || ROOT);
  const db = createDatabase(databasePath);

  function setSessionCookie(request, response, sessionId) {
    const secure = request.socket.encrypted ? "; Secure" : "";
    response.setHeader("Set-Cookie", `marketplace_session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
  }

  function getSession(request, response) {
    const cookies = parseCookies(request.headers.cookie);
    const existing = cookies.marketplace_session;
    if (existing && /^[0-9a-f-]{36}$/i.test(existing) &&
        db.prepare("SELECT id FROM sessions WHERE id = ?").get(existing)) {
      return existing;
    }
    const id = randomUUID();
    db.prepare("INSERT INTO sessions (id, created_at) VALUES (?, ?)").run(id, new Date().toISOString());
    setSessionCookie(request, response, id);
    return id;
  }

  function establishSession(request, response, userId) {
    const id = randomUUID();
    db.prepare("INSERT INTO sessions (id, created_at, user_id) VALUES (?, ?, ?)")
      .run(id, new Date().toISOString(), userId);
    setSessionCookie(request, response, id);
  }

  function accountFor(sessionId) {
    const row = db.prepare(`
      SELECT u.id, u.name, u.email, u.role
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?
    `).get(sessionId);
    return row || null;
  }

  function requireRole(sessionId, role) {
    const account = accountFor(sessionId);
    if (!account) throw new HttpError(401, "Please sign in to continue.");
    if (account.role !== role) throw new HttpError(403, `This action is only available to ${role}s.`);
    return account;
  }

  async function handleApi(request, response, url) {
    const method = request.method || "GET";
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && request.headers.origin) {
      const requestOrigin = new URL(url, `http://${request.headers.host || "localhost"}`).origin;
      if (request.headers.origin !== requestOrigin) throw new HttpError(403, "Cross-origin requests are not allowed.");
    }
    const sessionId = getSession(request, response);
    const route = url.pathname;

    if (method === "POST" && route === "/api/auth/register") {
      const body = await readJson(request);
      if (accountFor(sessionId)) throw new HttpError(409, "Sign out before creating another account.");
      const name = requiredText(body.name, "Name", 80);
      if (!validEmail(body.email)) throw new HttpError(400, "Enter a valid email address.");
      const email = body.email.trim().toLowerCase();
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) {
        throw new HttpError(400, "Password must be between 8 and 128 characters.");
      }
      if (!["buyer", "seller"].includes(body.role)) throw new HttpError(400, "Choose buyer or seller.");
      if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
        throw new HttpError(409, "An account with that email already exists.");
      }
      const id = randomUUID();
      const salt = randomBytes(16).toString("hex");
      const passwordHash = scryptSync(body.password, salt, 64).toString("hex");
      db.prepare(`
        INSERT INTO users (id, name, email, password_salt, password_hash, role, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, name, email, salt, passwordHash, body.role, new Date().toISOString());
      establishSession(request, response, id);
      return sendJson(response, 201, { account: { id, name, email, role: body.role } });
    }
    if (method === "POST" && route === "/api/auth/login") {
      const body = await readJson(request);
      if (accountFor(sessionId)) throw new HttpError(409, "You are already signed in.");
      if (!validEmail(body.email) || typeof body.password !== "string" || body.password.length > 128 ||
          !["buyer", "seller"].includes(body.role)) {
        throw new HttpError(400, "Enter your email, password, and account type.");
      }
      const user = db.prepare("SELECT * FROM users WHERE email = ?").get(body.email.trim().toLowerCase());
      const attemptedHash = scryptSync(body.password, user ? user.password_salt : "commonplace-invalid-login", 64);
      const validPassword = user && timingSafeEqual(attemptedHash, Buffer.from(user.password_hash, "hex"));
      if (!validPassword || user.role !== body.role) throw new HttpError(401, "Email, password, or account type is incorrect.");
      establishSession(request, response, user.id);
      return sendJson(response, 200, { account: { id: user.id, name: user.name, email: user.email, role: user.role } });
    }
    if (method === "POST" && route === "/api/auth/logout") {
      db.prepare("UPDATE sessions SET user_id = NULL WHERE id = ?").run(sessionId);
      db.prepare("DELETE FROM carts WHERE session_id = ?").run(sessionId);
      return sendJson(response, 200, { account: null });
    }

    if (method === "GET" && route === "/api/bootstrap") {
      const account = accountFor(sessionId);
      return sendJson(response, 200, {
        products: productList(db),
        currencies: CURRENCIES,
        account,
        cart: account && account.role === "buyer" ? cartFor(db, sessionId) : {},
        orders: account && account.role === "buyer" ? ordersFor(db, account.id) : []
      });
    }
    if (method === "GET" && route === "/api/products") {
      return sendJson(response, 200, { products: productList(db) });
    }
    if (method === "GET" && route === "/api/seller/products") {
      const seller = requireRole(sessionId, "seller");
      const products = db.prepare(`
        SELECT * FROM products WHERE seller_user_id = ? ORDER BY created_at DESC
      `).all(seller.id).map(publicProduct);
      return sendJson(response, 200, { products });
    }
    if (method === "GET" && route === "/api/seller/orders") {
      const seller = requireRole(sessionId, "seller");
      return sendJson(response, 200, { orders: sellerOrdersFor(db, seller.id) });
    }
    if (method === "GET" && route === "/api/cart") {
      requireRole(sessionId, "buyer");
      return sendJson(response, 200, { cart: cartFor(db, sessionId) });
    }
    if (method === "GET" && route === "/api/orders") {
      const buyer = requireRole(sessionId, "buyer");
      return sendJson(response, 200, { orders: ordersFor(db, buyer.id) });
    }
    if (method === "POST" && route === "/api/products") {
      const sellerAccount = requireRole(sessionId, "seller");
      const body = await readJson(request);
      const details = productDetails(body);
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      db.prepare(`
        INSERT INTO products (id, title, seller, price_cents, category, badge, image, created_at, seller_user_id, currency)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, details.title, sellerAccount.name, details.priceCents, details.category, "NEW FROM A SELLER",
        details.image, createdAt, sellerAccount.id, details.currency);
      const row = db.prepare("SELECT * FROM products WHERE id = ?").get(id);
      return sendJson(response, 201, { product: publicProduct(row) });
    }
    const productMatch = route.match(/^\/api\/products\/([^/]+)$/);
    if (method === "PATCH" && productMatch) {
      const seller = requireRole(sessionId, "seller");
      const productId = decodeURIComponent(productMatch[1]);
      if (!db.prepare("SELECT id FROM products WHERE id = ? AND seller_user_id = ?").get(productId, seller.id)) {
        throw new HttpError(404, "That listing was not found in your shop.");
      }
      const details = productDetails(await readJson(request));
      db.prepare(`
        UPDATE products
        SET title = ?, price_cents = ?, category = ?, image = ?, currency = ?
        WHERE id = ? AND seller_user_id = ?
      `).run(details.title, details.priceCents, details.category, details.image, details.currency, productId, seller.id);
      const row = db.prepare("SELECT * FROM products WHERE id = ?").get(productId);
      return sendJson(response, 200, { product: publicProduct(row) });
    }
    if (method === "POST" && route === "/api/cart/items") {
      requireRole(sessionId, "buyer");
      const body = await readJson(request);
      const productId = requiredText(body.productId, "Product", 100);
      if (!db.prepare("SELECT id FROM products WHERE id = ?").get(productId)) throw new HttpError(404, "That listing is no longer available.");
      const existing = db.prepare("SELECT quantity FROM carts WHERE session_id = ? AND product_id = ?").get(sessionId, productId);
      if (existing && existing.quantity >= 99) throw new HttpError(400, "You can add up to 99 of an item.");
      db.prepare(`
        INSERT INTO carts (session_id, product_id, quantity) VALUES (?, ?, 1)
        ON CONFLICT (session_id, product_id) DO UPDATE SET quantity = quantity + 1
      `).run(sessionId, productId);
      return sendJson(response, 200, { cart: cartFor(db, sessionId) });
    }
    const cartItemMatch = route.match(/^\/api\/cart\/items\/([^/]+)$/);
    if (cartItemMatch && method === "PATCH") {
      requireRole(sessionId, "buyer");
      const productId = decodeURIComponent(cartItemMatch[1]);
      const body = await readJson(request);
      if (!Number.isInteger(body.quantity) || body.quantity < 0 || body.quantity > 99) {
        throw new HttpError(400, "Quantity must be a whole number between 0 and 99.");
      }
      if (!db.prepare("SELECT product_id FROM carts WHERE session_id = ? AND product_id = ?").get(sessionId, productId)) {
        throw new HttpError(404, "That item is not in your basket.");
      }
      if (body.quantity === 0) {
        db.prepare("DELETE FROM carts WHERE session_id = ? AND product_id = ?").run(sessionId, productId);
      } else {
        db.prepare("UPDATE carts SET quantity = ? WHERE session_id = ? AND product_id = ?").run(body.quantity, sessionId, productId);
      }
      return sendJson(response, 200, { cart: cartFor(db, sessionId) });
    }
    if (cartItemMatch && method === "DELETE") {
      requireRole(sessionId, "buyer");
      const productId = decodeURIComponent(cartItemMatch[1]);
      db.prepare("DELETE FROM carts WHERE session_id = ? AND product_id = ?").run(sessionId, productId);
      return sendJson(response, 200, { cart: cartFor(db, sessionId) });
    }
    if (method === "POST" && route === "/api/orders") {
      const buyer = requireRole(sessionId, "buyer");
      const body = await readJson(request);
      const buyerName = requiredText(body.name, "Full name", 100);
      if (!validEmail(body.email)) throw new HttpError(400, "Enter a valid email address.");
      const buyerEmail = body.email.trim().toLowerCase();
      const buyerPhone = requiredText(body.phone, "Phone number", 30);
      const shippingAddress = requiredText(body.address, "Street address", 160);
      const shippingCity = requiredText(body.city, "City", 80);
      const shippingRegion = requiredText(body.region, "State / region", 80);
      const shippingPostalCode = requiredText(body.postalCode, "Postal code", 20);
      const shippingCountry = requiredText(body.country, "Country", 80);
      const items = db.prepare(`
        SELECT c.product_id, c.quantity, p.title, p.seller, p.seller_user_id, p.price_cents, p.currency
        FROM carts c JOIN products p ON p.id = c.product_id
        WHERE c.session_id = ? ORDER BY p.seller, p.id
      `).all(sessionId);
      if (!items.length) throw new HttpError(400, "Your basket is empty.");
      const grouped = new Map();
      const totalsByCurrency = new Map();
      for (const item of items) {
        const groupKey = JSON.stringify([item.seller_user_id || `legacy:${item.seller}`, item.currency]);
        if (!grouped.has(groupKey)) {
          grouped.set(groupKey, {
            seller: item.seller,
            sellerUserId: item.seller_user_id,
            currency: item.currency,
            items: []
          });
        }
        grouped.get(groupKey).items.push(item);
        totalsByCurrency.set(item.currency,
          (totalsByCurrency.get(item.currency) || 0) + item.price_cents * item.quantity);
      }
      const totalCents = totalsByCurrency.size === 1 ? Array.from(totalsByCurrency.values())[0] : 0;
      const orderId = `CP-${randomUUID().slice(0, 8).toUpperCase()}`;
      const createdAt = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(`INSERT INTO orders (
          id, session_id, total_cents, created_at, buyer_user_id, buyer_name, buyer_email, buyer_phone,
          shipping_address, shipping_city, shipping_region, shipping_postal_code, shipping_country
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(orderId, sessionId, totalCents, createdAt, buyer.id, buyerName, buyerEmail, buyerPhone,
            shippingAddress, shippingCity, shippingRegion, shippingPostalCode, shippingCountry);
        const insertOrderTotal = db.prepare(`
          INSERT INTO order_totals (order_id, currency, total_minor_units) VALUES (?, ?, ?)
        `);
        for (const [currency, total] of totalsByCurrency) {
          insertOrderTotal.run(orderId, currency, total);
        }
        const insertSeller = db.prepare(`
          INSERT INTO seller_orders (order_id, seller_user_id, seller, total_cents, currency)
          VALUES (?, ?, ?, ?, ?)
        `);
        const insertItem = db.prepare(`
          INSERT INTO order_items (seller_order_id, product_id, title, unit_price_cents, quantity, currency)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const { seller, sellerUserId, currency, items: sellerItems } of grouped.values()) {
          const sellerTotal = sellerItems.reduce((sum, item) => sum + item.price_cents * item.quantity, 0);
          const sellerResult = insertSeller.run(orderId, sellerUserId, seller, sellerTotal, currency);
          for (const item of sellerItems) {
            insertItem.run(sellerResult.lastInsertRowid, item.product_id, item.title, item.price_cents, item.quantity, item.currency);
          }
        }
        db.prepare("DELETE FROM carts WHERE session_id = ?").run(sessionId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      const order = ordersFor(db, buyer.id).find((item) => item.id === orderId);
      return sendJson(response, 201, { order, cart: {} });
    }
    const caseMatch = route.match(/^\/api\/seller-orders\/(\d+)\/cases$/);
    const sellerOrderStatusMatch = route.match(/^\/api\/seller-orders\/(\d+)\/status$/);
    if (method === "PATCH" && sellerOrderStatusMatch) {
      const seller = requireRole(sessionId, "seller");
      const body = await readJson(request);
      if (!["approved", "delivered"].includes(body.status)) {
        throw new HttpError(400, "Choose approved or delivered.");
      }
      const sellerOrderId = Number(sellerOrderStatusMatch[1]);
      const sellerOrder = db.prepare(`
        SELECT id, status FROM seller_orders WHERE id = ? AND seller_user_id = ?
      `).get(sellerOrderId, seller.id);
      if (!sellerOrder) throw new HttpError(404, "That seller order was not found.");
      const expectedStatus = body.status === "approved" ? "placed" : "approved";
      if (sellerOrder.status !== expectedStatus) {
        throw new HttpError(409, body.status === "approved"
          ? "Only a newly placed order can be approved."
          : "Approve the order before marking it delivered.");
      }
      db.prepare("UPDATE seller_orders SET status = ? WHERE id = ?").run(body.status, sellerOrderId);
      const updatedSellerOrder = sellerOrdersFor(db, seller.id).find((order) => order.id === sellerOrderId);
      return sendJson(response, 200, { sellerOrder: updatedSellerOrder });
    }
    if (method === "POST" && caseMatch) {
      const buyer = requireRole(sessionId, "buyer");
      const body = await readJson(request);
      if (!["refund", "dispute"].includes(body.type)) throw new HttpError(400, "Choose refund or dispute.");
      const reason = requiredText(body.reason, "Reason", 500);
      if (reason.length < 5) throw new HttpError(400, "Please provide at least 5 characters.");
      const sellerOrderId = Number(caseMatch[1]);
      const sellerOrder = db.prepare(`
        SELECT so.id, so.status FROM seller_orders so
        JOIN orders o ON o.id = so.order_id
        WHERE so.id = ? AND o.buyer_user_id = ?
      `).get(sellerOrderId, buyer.id);
      if (!sellerOrder) throw new HttpError(404, "That seller order was not found.");
      if (sellerOrder.status !== "placed") throw new HttpError(409, "This order is no longer eligible for a refund or dispute request.");
      const createdAt = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("INSERT INTO cases (seller_order_id, type, reason, created_at) VALUES (?, ?, ?, ?)")
          .run(sellerOrderId, body.type, reason, createdAt);
        db.prepare("UPDATE seller_orders SET status = ? WHERE id = ?").run(body.type, sellerOrderId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      const order = ordersFor(db, buyer.id).find((item) =>
        item.sellers.some((seller) => seller.id === sellerOrderId));
      return sendJson(response, 201, {
        sellerOrder: order.sellers.find((seller) => seller.id === sellerOrderId)
      });
    }
    throw new HttpError(404, "API route not found.");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use((request, response, next) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    response.setHeader("X-Frame-Options", "DENY");
    next();
  });
  app.use(express.json({ limit: 32 * 1024 }));
  app.use("/api/", (request, response, next) => {
    const url = new URL(request.originalUrl, `http://${request.headers.host || "localhost"}`);
    handleApi(request, response, url).catch(next);
  });

  app.get("/healthz", (request, response) => {
    response.status(200).set({
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store"
    }).send("ok");
  });
  const knownFiles = new Map([
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/index.html", ["index.html", "text/html; charset=utf-8"]],
    ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
    ["/styles.css", ["styles.css", "text/css; charset=utf-8"]]
  ]);
  for (const [route, [fileName, contentType]] of knownFiles) {
    app.get(route, (request, response, next) => {
      fs.promises.readFile(path.join(publicDirectory, fileName)).then((body) => {
        response.status(200).set({
          "Content-Type": contentType,
          "Cache-Control": fileName === "index.html" ? "no-cache" : "public, max-age=300"
        }).send(body);
      }).catch(next);
    });
  }
  app.use((request, response, next) => {
    if (request.path.startsWith("/api/")) return next(new HttpError(404, "API route not found."));
    if (request.method !== "GET" && request.method !== "HEAD") {
      return next(new HttpError(405, "Method not allowed."));
    }
    return next(new HttpError(404, "Page not found."));
  });
  app.use((error, request, response, next) => {
    if (response.headersSent) return next(error);
    let status = 500;
    let message = "An unexpected server error occurred.";
    if (error instanceof HttpError) {
      status = error.status;
      message = error.message;
    } else if (error.type === "entity.too.large") {
      status = 413;
      message = "Request body is too large.";
    } else if (error.type === "entity.parse.failed") {
      status = 400;
      message = "Request body must be valid JSON.";
    } else {
      console.error(error);
    }
    return response.status(status).set("Cache-Control", "no-store").json({ error: message });
  });

  const server = http.createServer(app);
  server.on("close", () => db.close());
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port.");
  const server = createMarketplaceServer();
  server.listen(port, host, () => {
    console.log(`Commonplace is running at http://${host}:${port}`);
    console.log(`SQLite database: ${DEFAULT_DATABASE}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = { createMarketplaceServer };
