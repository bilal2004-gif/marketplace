"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID, scryptSync, timingSafeEqual } = require("node:crypto");
const { MongoClient } = require("mongodb");
const express = require("express");

const ROOT = __dirname;
const DEFAULT_DATABASE_NAME = "commonplace_marketplace";
const DEFAULT_MONGODB_URI = "mongodb://127.0.0.1:27017";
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

async function initializeDatabase(db) {
  await Promise.all([
    db.collection("users").createIndex({ email: 1 }, { unique: true }),
    db.collection("sessions").createIndex({ id: 1 }, { unique: true }),
    db.collection("products").createIndex({ id: 1 }, { unique: true }),
    db.collection("orders").createIndex({ id: 1 }, { unique: true }),
    db.collection("orders").createIndex({ buyerUserId: 1, createdAt: -1 }),
    db.collection("orders").createIndex({ "sellers.sellerUserId": 1, createdAt: -1 })
  ]);
  const products = db.collection("products");
  if (await products.countDocuments() === 0) {
    const now = Date.now();
    await products.insertMany(SEED_PRODUCTS.map((product, index) => ({
      id: product[0],
      title: product[1],
      seller: product[2],
      priceCents: product[3],
      currency: "USD",
      category: product[4],
      badge: product[5],
      image: product[6],
      createdAt: new Date(now + index).toISOString(),
      sellerUserId: null
    })));
  }
  return db;
}

function publicProduct(row) {
  return {
    id: row.id,
    title: row.title,
    seller: row.seller,
    price: row.priceCents / currencyFactor(row.currency || "USD"),
    currency: row.currency || "USD",
    category: row.category,
    badge: row.badge,
    image: row.image,
    added: Date.parse(row.createdAt)
  };
}

async function productList(db) {
  const rows = await db.collection("products").find().sort({ createdAt: -1 }).toArray();
  return rows.map(publicProduct);
}

async function sessionFor(db, sessionId) {
  return db.collection("sessions").findOne({ id: sessionId });
}

async function cartFor(db, sessionId) {
  const session = await sessionFor(db, sessionId);
  return session?.cart || {};
}

function publicSellerOrder(sellerOrder) {
  return {
    id: sellerOrder.id,
    seller: sellerOrder.seller,
    total: sellerOrder.totalCents / currencyFactor(sellerOrder.currency),
    currency: sellerOrder.currency,
    status: displaySellerOrderStatus(sellerOrder),
    note: sellerOrder.caseReason || null,
    items: sellerOrder.items.map((item) => ({
      title: item.title,
      price: item.priceCents / currencyFactor(item.currency),
      quantity: item.quantity,
      currency: item.currency
    }))
  };
}

function displaySellerOrderStatus(order) {
  if (order.caseType === "refund") return "Refund requested";
  if (order.caseType === "dispute") return "Dispute open";
  if (order.status === "approved") return "Approved";
  if (order.status === "delivered") return "Delivered";
  return "Order placed";
}

function publicOrder(order) {
  const sellers = order.sellers.map(publicSellerOrder);
  const sellerCount = new Set(order.sellers.map((seller) =>
    seller.sellerUserId || `legacy:${seller.seller}`
  )).size;
  const currencyTotals = order.currencyTotals.map(({ currency, totalCents }) => ({
    currency,
    total: totalCents / currencyFactor(currency)
  }));
  return {
    id: order.id,
    createdAt: order.createdAt,
    total: currencyTotals.length === 1 ? currencyTotals[0].total : null,
    currencyTotals,
    sellerCount,
    buyer: { ...order.buyer },
    sellers
  };
}

async function ordersFor(db, userId) {
  const orders = await db.collection("orders").find({ buyerUserId: userId }).sort({ createdAt: -1 }).toArray();
  return orders.map(publicOrder);
}

async function sellerOrdersFor(db, sellerId) {
  const orders = await db.collection("orders")
    .find({ "sellers.sellerUserId": sellerId })
    .sort({ createdAt: -1 })
    .toArray();
  const result = [];
  for (const order of orders) {
    for (const sellerOrder of order.sellers) {
      if (sellerOrder.sellerUserId !== sellerId) continue;
      result.push({
        ...publicSellerOrder(sellerOrder),
        orderId: order.id,
        createdAt: order.createdAt,
        buyer: { ...order.buyer }
      });
    }
  }
  return result;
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
  return { title, category, priceCents, currency, image: imageUrl(body.image) };
}

function createMarketplaceServer(options = {}) {
  const publicDirectory = path.resolve(options.publicDirectory || ROOT);
  const client = options.db ? null : new MongoClient(
    options.mongoUri || process.env.MONGODB_URI || DEFAULT_MONGODB_URI
  );
  const databasePromise = (async () => {
    const db = options.db || (await client.connect()).db(
      options.databaseName || process.env.MONGODB_DB_NAME || DEFAULT_DATABASE_NAME
    );
    return initializeDatabase(db);
  })();
  databasePromise.catch(() => {});

  function setSessionCookie(request, response, sessionId) {
    const secure = request.socket.encrypted ? "; Secure" : "";
    response.setHeader("Set-Cookie", `marketplace_session=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
  }

  async function getSession(db, request, response) {
    const sessions = db.collection("sessions");
    const existing = parseCookies(request.headers.cookie).marketplace_session;
    if (existing && /^[0-9a-f-]{36}$/i.test(existing) && await sessions.findOne({ id: existing })) {
      return existing;
    }
    const id = randomUUID();
    await sessions.insertOne({ id, createdAt: new Date().toISOString(), userId: null, cart: {} });
    setSessionCookie(request, response, id);
    return id;
  }

  async function establishSession(db, request, response, userId) {
    const id = randomUUID();
    await db.collection("sessions").insertOne({
      id,
      createdAt: new Date().toISOString(),
      userId,
      cart: {}
    });
    setSessionCookie(request, response, id);
  }

  async function accountFor(db, sessionId) {
    const session = await sessionFor(db, sessionId);
    if (!session?.userId) return null;
    const user = await db.collection("users").findOne(
      { id: session.userId },
      { projection: { id: 1, name: 1, email: 1, role: 1, _id: 0 } }
    );
    return user || null;
  }

  async function requireRole(db, sessionId, role) {
    const account = await accountFor(db, sessionId);
    if (!account) throw new HttpError(401, "Please sign in to continue.");
    if (account.role !== role) throw new HttpError(403, `This action is only available to ${role}s.`);
    return account;
  }

  async function handleApi(request, response, url, db) {
    const method = request.method || "GET";
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && request.headers.origin) {
      const requestOrigin = new URL(url, `http://${request.headers.host || "localhost"}`).origin;
      if (request.headers.origin !== requestOrigin) throw new HttpError(403, "Cross-origin requests are not allowed.");
    }
    const sessionId = await getSession(db, request, response);
    const route = url.pathname;
    const users = db.collection("users");
    const products = db.collection("products");
    const sessions = db.collection("sessions");
    const orders = db.collection("orders");

    if (method === "POST" && route === "/api/auth/register") {
      const body = await readJson(request);
      if (await accountFor(db, sessionId)) throw new HttpError(409, "Sign out before creating another account.");
      const name = requiredText(body.name, "Name", 80);
      if (!validEmail(body.email)) throw new HttpError(400, "Enter a valid email address.");
      const email = body.email.trim().toLowerCase();
      if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) {
        throw new HttpError(400, "Password must be between 8 and 128 characters.");
      }
      if (!["buyer", "seller"].includes(body.role)) throw new HttpError(400, "Choose buyer or seller.");
      const id = randomUUID();
      const salt = randomBytes(16).toString("hex");
      const passwordHash = scryptSync(body.password, salt, 64).toString("hex");
      try {
        await users.insertOne({
          id, name, email, passwordSalt: salt, passwordHash,
          role: body.role, createdAt: new Date().toISOString()
        });
      } catch (error) {
        if (error.code === 11000) throw new HttpError(409, "An account with that email already exists.");
        throw error;
      }
      await establishSession(db, request, response, id);
      return sendJson(response, 201, { account: { id, name, email, role: body.role } });
    }
    if (method === "POST" && route === "/api/auth/login") {
      const body = await readJson(request);
      if (await accountFor(db, sessionId)) throw new HttpError(409, "You are already signed in.");
      if (!validEmail(body.email) || typeof body.password !== "string" || body.password.length > 128 ||
          !["buyer", "seller"].includes(body.role)) {
        throw new HttpError(400, "Enter your email, password, and account type.");
      }
      const user = await users.findOne({ email: body.email.trim().toLowerCase() });
      const attemptedHash = scryptSync(body.password, user ? user.passwordSalt : "commonplace-invalid-login", 64);
      const validPassword = user && timingSafeEqual(attemptedHash, Buffer.from(user.passwordHash, "hex"));
      if (!validPassword || user.role !== body.role) throw new HttpError(401, "Email, password, or account type is incorrect.");
      await establishSession(db, request, response, user.id);
      return sendJson(response, 200, { account: { id: user.id, name: user.name, email: user.email, role: user.role } });
    }
    if (method === "POST" && route === "/api/auth/logout") {
      await sessions.updateOne({ id: sessionId }, { $set: { userId: null, cart: {} } });
      return sendJson(response, 200, { account: null });
    }

    if (method === "GET" && route === "/api/bootstrap") {
      const account = await accountFor(db, sessionId);
      return sendJson(response, 200, {
        products: await productList(db),
        currencies: CURRENCIES,
        account,
        cart: account?.role === "buyer" ? await cartFor(db, sessionId) : {},
        orders: account?.role === "buyer" ? await ordersFor(db, account.id) : []
      });
    }
    if (method === "GET" && route === "/api/products") {
      return sendJson(response, 200, { products: await productList(db) });
    }
    if (method === "GET" && route === "/api/seller/products") {
      const seller = await requireRole(db, sessionId, "seller");
      const rows = await products.find({ sellerUserId: seller.id }).sort({ createdAt: -1 }).toArray();
      return sendJson(response, 200, { products: rows.map(publicProduct) });
    }
    if (method === "GET" && route === "/api/seller/orders") {
      const seller = await requireRole(db, sessionId, "seller");
      return sendJson(response, 200, { orders: await sellerOrdersFor(db, seller.id) });
    }
    if (method === "GET" && route === "/api/cart") {
      await requireRole(db, sessionId, "buyer");
      return sendJson(response, 200, { cart: await cartFor(db, sessionId) });
    }
    if (method === "GET" && route === "/api/orders") {
      const buyer = await requireRole(db, sessionId, "buyer");
      return sendJson(response, 200, { orders: await ordersFor(db, buyer.id) });
    }
    if (method === "POST" && route === "/api/products") {
      const sellerAccount = await requireRole(db, sessionId, "seller");
      const details = productDetails(await readJson(request));
      const product = {
        id: randomUUID(),
        ...details,
        seller: sellerAccount.name,
        badge: "NEW FROM A SELLER",
        createdAt: new Date().toISOString(),
        sellerUserId: sellerAccount.id
      };
      await products.insertOne(product);
      return sendJson(response, 201, { product: publicProduct(product) });
    }
    const productMatch = route.match(/^\/api\/products\/([^/]+)$/);
    if (method === "PATCH" && productMatch) {
      const seller = await requireRole(db, sessionId, "seller");
      const productId = decodeURIComponent(productMatch[1]);
      const details = productDetails(await readJson(request));
      const result = await products.updateOne(
        { id: productId, sellerUserId: seller.id },
        { $set: details }
      );
      if (!result.matchedCount) throw new HttpError(404, "That listing was not found in your shop.");
      const row = await products.findOne({ id: productId });
      return sendJson(response, 200, { product: publicProduct(row) });
    }
    if (method === "POST" && route === "/api/cart/items") {
      await requireRole(db, sessionId, "buyer");
      const body = await readJson(request);
      const productId = requiredText(body.productId, "Product", 100);
      if (!await products.findOne({ id: productId }, { projection: { _id: 1 } })) {
        throw new HttpError(404, "That listing is no longer available.");
      }
      const session = await sessionFor(db, sessionId);
      const quantity = session.cart?.[productId] || 0;
      if (quantity >= 99) throw new HttpError(400, "You can add up to 99 of an item.");
      await sessions.updateOne({ id: sessionId }, { $set: { [`cart.${productId}`]: quantity + 1 } });
      return sendJson(response, 200, { cart: await cartFor(db, sessionId) });
    }
    const cartItemMatch = route.match(/^\/api\/cart\/items\/([^/]+)$/);
    if (cartItemMatch && method === "PATCH") {
      await requireRole(db, sessionId, "buyer");
      const productId = decodeURIComponent(cartItemMatch[1]);
      const body = await readJson(request);
      if (!Number.isInteger(body.quantity) || body.quantity < 0 || body.quantity > 99) {
        throw new HttpError(400, "Quantity must be a whole number between 0 and 99.");
      }
      const session = await sessionFor(db, sessionId);
      if (!Object.hasOwn(session.cart || {}, productId)) throw new HttpError(404, "That item is not in your basket.");
      if (body.quantity === 0) {
        await sessions.updateOne({ id: sessionId }, { $unset: { [`cart.${productId}`]: "" } });
      } else {
        await sessions.updateOne({ id: sessionId }, { $set: { [`cart.${productId}`]: body.quantity } });
      }
      return sendJson(response, 200, { cart: await cartFor(db, sessionId) });
    }
    if (cartItemMatch && method === "DELETE") {
      await requireRole(db, sessionId, "buyer");
      const productId = decodeURIComponent(cartItemMatch[1]);
      await sessions.updateOne({ id: sessionId }, { $unset: { [`cart.${productId}`]: "" } });
      return sendJson(response, 200, { cart: await cartFor(db, sessionId) });
    }
    if (method === "POST" && route === "/api/orders") {
      const buyer = await requireRole(db, sessionId, "buyer");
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
      const session = await sessionFor(db, sessionId);
      const cart = session.cart || {};
      const productIds = Object.keys(cart);
      if (!productIds.length) throw new HttpError(400, "Your basket is empty.");
      const foundProducts = await products.find({ id: { $in: productIds } }).sort({ seller: 1, id: 1 }).toArray();
      const items = foundProducts.map((product) => ({
        productId: product.id,
        quantity: cart[product.id],
        title: product.title,
        seller: product.seller,
        sellerUserId: product.sellerUserId || null,
        priceCents: product.priceCents,
        currency: product.currency || "USD"
      }));
      if (!items.length || items.length !== productIds.length) throw new HttpError(400, "A listing in your basket is no longer available.");

      const grouped = new Map();
      const totalsByCurrency = new Map();
      for (const item of items) {
        const groupKey = JSON.stringify([item.sellerUserId || `legacy:${item.seller}`, item.currency]);
        if (!grouped.has(groupKey)) grouped.set(groupKey, {
          seller: item.seller, sellerUserId: item.sellerUserId, currency: item.currency, items: []
        });
        grouped.get(groupKey).items.push(item);
        totalsByCurrency.set(item.currency,
          (totalsByCurrency.get(item.currency) || 0) + item.priceCents * item.quantity);
      }
      const sellerOrders = [];
      for (const group of grouped.values()) {
        const sellerTotalCents = group.items.reduce((sum, item) => sum + item.priceCents * item.quantity, 0);
        const counterResult = await db.collection("counters").findOneAndUpdate(
          { _id: "sellerOrderId" },
          { $inc: { value: 1 } },
          { upsert: true, returnDocument: "after", includeResultMetadata: false }
        );
        const counter = counterResult.value && typeof counterResult.value === "object"
          ? counterResult.value
          : counterResult;
        sellerOrders.push({
          id: counter.value,
          seller: group.seller,
          sellerUserId: group.sellerUserId,
          totalCents: sellerTotalCents,
          currency: group.currency,
          status: "placed",
          items: group.items.map((item) => ({
            productId: item.productId,
            title: item.title,
            priceCents: item.priceCents,
            quantity: item.quantity,
            currency: item.currency
          }))
        });
      }
      const order = {
        id: `CP-${randomUUID().slice(0, 8).toUpperCase()}`,
        buyerUserId: buyer.id,
        createdAt: new Date().toISOString(),
        totalCents: totalsByCurrency.size === 1 ? Array.from(totalsByCurrency.values())[0] : 0,
        currencyTotals: Array.from(totalsByCurrency, ([currency, totalCents]) => ({ currency, totalCents })),
        buyer: {
          name: buyerName, email: buyerEmail, phone: buyerPhone,
          address: shippingAddress, city: shippingCity, region: shippingRegion,
          postalCode: shippingPostalCode, country: shippingCountry
        },
        sellers: sellerOrders
      };
      await orders.insertOne(order);
      await sessions.updateOne({ id: sessionId }, { $set: { cart: {} } });
      return sendJson(response, 201, { order: publicOrder(order), cart: {} });
    }
    const caseMatch = route.match(/^\/api\/seller-orders\/(\d+)\/cases$/);
    const sellerOrderStatusMatch = route.match(/^\/api\/seller-orders\/(\d+)\/status$/);
    if (method === "PATCH" && sellerOrderStatusMatch) {
      const seller = await requireRole(db, sessionId, "seller");
      const body = await readJson(request);
      if (!["approved", "delivered"].includes(body.status)) throw new HttpError(400, "Choose approved or delivered.");
      const sellerOrderId = Number(sellerOrderStatusMatch[1]);
      const existing = await orders.findOne({
        sellers: { $elemMatch: { id: sellerOrderId, sellerUserId: seller.id } }
      });
      const sellerOrder = existing?.sellers.find((entry) => entry.id === sellerOrderId);
      if (!sellerOrder) throw new HttpError(404, "That seller order was not found.");
      const expectedStatus = body.status === "approved" ? "placed" : "approved";
      if (sellerOrder.status !== expectedStatus) {
        throw new HttpError(409, body.status === "approved"
          ? "Only a newly placed order can be approved."
          : "Approve the order before marking it delivered.");
      }
      const update = await orders.updateOne({
        id: existing.id,
        sellers: { $elemMatch: { id: sellerOrderId, sellerUserId: seller.id, status: expectedStatus } }
      }, { $set: { "sellers.$.status": body.status } });
      if (!update.modifiedCount) {
        throw new HttpError(409, body.status === "approved"
          ? "Only a newly placed order can be approved."
          : "Approve the order before marking it delivered.");
      }
      const updated = await orders.findOne({ id: existing.id });
      return sendJson(response, 200, {
        sellerOrder: {
          ...publicSellerOrder(updated.sellers.find((entry) => entry.id === sellerOrderId)),
          orderId: updated.id,
          createdAt: updated.createdAt,
          buyer: { ...updated.buyer }
        }
      });
    }
    if (method === "POST" && caseMatch) {
      const buyer = await requireRole(db, sessionId, "buyer");
      const body = await readJson(request);
      if (!["refund", "dispute"].includes(body.type)) throw new HttpError(400, "Choose refund or dispute.");
      const reason = requiredText(body.reason, "Reason", 500);
      if (reason.length < 5) throw new HttpError(400, "Please provide at least 5 characters.");
      const sellerOrderId = Number(caseMatch[1]);
      const order = await orders.findOne({
        buyerUserId: buyer.id,
        sellers: { $elemMatch: { id: sellerOrderId } }
      });
      const sellerOrder = order?.sellers.find((entry) => entry.id === sellerOrderId);
      if (!sellerOrder) throw new HttpError(404, "That seller order was not found.");
      if (sellerOrder.status !== "placed" || sellerOrder.caseType) {
        throw new HttpError(409, "This order is no longer eligible for a refund or dispute request.");
      }
      const result = await orders.updateOne({
        id: order.id,
        buyerUserId: buyer.id,
        sellers: { $elemMatch: { id: sellerOrderId, status: "placed", caseType: { $exists: false } } }
      }, {
        $set: {
          "sellers.$.status": body.type,
          "sellers.$.caseType": body.type,
          "sellers.$.caseReason": reason,
          "sellers.$.caseCreatedAt": new Date().toISOString()
        }
      });
      if (!result.modifiedCount) {
        throw new HttpError(409, "This order is no longer eligible for a refund or dispute request.");
      }
      const updated = await orders.findOne({ id: order.id });
      return sendJson(response, 201, {
        sellerOrder: publicSellerOrder(updated.sellers.find((entry) => entry.id === sellerOrderId))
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
    databasePromise.then((db) => handleApi(request, response, url, db)).catch(next);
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
  server.ready = databasePromise;
  server.shutdown = () => client ? client.close() : Promise.resolve();
  server.on("close", () => {
    if (client) client.close().catch((error) => console.error(error));
  });
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "127.0.0.1";
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port.");
  const server = createMarketplaceServer();
  server.ready.then(() => {
    const allowPortFallback = process.env.PORT === undefined;
    const listen = (candidatePort, attemptsRemaining) => {
      server.once("error", (error) => {
        if (error.code === "EADDRINUSE" && allowPortFallback && attemptsRemaining > 0) {
          const nextPort = candidatePort + 1;
          console.warn(`Port ${candidatePort} is already in use; trying port ${nextPort}.`);
          listen(nextPort, attemptsRemaining - 1);
          return;
        }
        console.error(`Could not listen on ${host}:${candidatePort}.`, error);
        server.shutdown().then(() => {
          process.exitCode = 1;
        }).catch((shutdownError) => {
          console.error("Could not close the MongoDB connection.", shutdownError);
          process.exitCode = 1;
        });
      });
      server.listen(candidatePort, host, () => {
        console.log(`Commonplace is running at http://${host}:${candidatePort}`);
        console.log(`MongoDB database: ${process.env.MONGODB_DB_NAME || DEFAULT_DATABASE_NAME}`);
      });
    };
    listen(port, 9);
  }).catch((error) => {
    console.error("Could not connect to MongoDB.", error);
    process.exitCode = 1;
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

module.exports = { createMarketplaceServer };
