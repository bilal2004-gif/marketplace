"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const test = require("node:test");
const { MongoClient } = require("mongodb");
const { createMarketplaceServer } = require("./server");

test("persists isolated multi-seller orders and seller-specific cases", async (t) => {
  const client = new MongoClient(process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017");
  await client.connect();
  const database = client.db(`commonplace_test_${randomUUID().replace(/-/g, "")}`);
  const server = createMarketplaceServer({ db: database });
  await server.ready;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await database.dropDatabase();
    await client.close();
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const cookies = {};

  async function request(url, options = {}, identity = "buyer") {
    const headers = { ...(options.headers || {}) };
    const cookie = cookies[identity];
    if (cookie) headers.Cookie = cookie;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${baseUrl}${url}`, {
      ...options,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookies[identity] = setCookie.split(";")[0];
    return { status: response.status, body: await response.json() };
  }

  const initial = await request("/api/bootstrap");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.products.length, 8);
  assert.equal(initial.body.account, null);
  const currencyCodes = initial.body.currencies.map((currency) => currency.code);
  assert.ok(currencyCodes.includes("USD"));
  assert.ok(currencyCodes.includes("INR"));
  assert.ok(currencyCodes.includes("JPY"));
  assert.equal((await request("/api/cart/items", {
    method: "POST", body: { productId: "p1" }
  })).status, 401);

  const buyerAccount = await request("/api/auth/register", {
    method: "POST",
    body: { name: "Buyer Person", email: "buyer@example.com", password: "buyer-password-1", role: "buyer" }
  });
  assert.equal(buyerAccount.status, 201);
  assert.equal(buyerAccount.body.account.role, "buyer");
  assert.equal((await request("/api/seller/orders")).status, 403);
  const sellerAccount = await request("/api/auth/register", {
    method: "POST",
    body: { name: "Second Seller", email: "seller@example.com", password: "seller-password-1", role: "seller" }
  }, "seller");
  assert.equal(sellerAccount.status, 201);

  const buyerCannotList = await request("/api/products", {
    method: "POST",
    body: { title: "Not allowed", price: 22.5, category: "Home" }
  });
  assert.equal(buyerCannotList.status, 403);

  const listing = await request("/api/products", {
    method: "POST",
    body: { title: "Test mug", price: 22.5, category: "Home" }
  }, "seller");
  assert.equal(listing.status, 201);
  assert.equal(listing.body.product.seller, "Second Seller");
  const sellerListings = await request("/api/seller/products", {}, "seller");
  assert.equal(sellerListings.body.products.length, 1);
  assert.equal(sellerListings.body.products[0].id, listing.body.product.id);

  const updatedListing = await request(`/api/products/${listing.body.product.id}`, {
    method: "PATCH",
    body: { title: "Test mug, revised", price: 25, category: "Home", currency: "USD" }
  }, "seller");
  assert.equal(updatedListing.status, 200);
  assert.equal(updatedListing.body.product.title, "Test mug, revised");
  assert.equal(updatedListing.body.product.price, 25);
  assert.equal(updatedListing.body.product.currency, "USD");
  assert.equal((await request(`/api/products/${listing.body.product.id}`, {
    method: "PATCH",
    body: { title: "Buyer edit", price: 1, category: "Home" }
  })).status, 403);

  const otherSellerAccount = await request("/api/auth/register", {
    method: "POST",
    body: { name: "Another Seller", email: "seller-two@example.com", password: "seller-password-2", role: "seller" }
  }, "seller-two");
  assert.equal(otherSellerAccount.status, 201);
  assert.equal((await request("/api/seller/products", {}, "seller-two")).body.products.length, 0);
  assert.equal((await request(`/api/products/${listing.body.product.id}`, {
    method: "PATCH",
    body: { title: "Wrong seller edit", price: 1, category: "Home" }
  }, "seller-two")).status, 404);
  const rupeeListing = await request("/api/products", {
    method: "POST",
    body: { title: "Handwoven scarf", price: 1250, category: "Accessories" }
  }, "seller");
  assert.equal(rupeeListing.status, 201);
  const updatedRupeeListing = await request(`/api/products/${rupeeListing.body.product.id}`, {
    method: "PATCH",
    body: { title: "Handwoven scarf", price: 1250, category: "Accessories", currency: "INR" }
  }, "seller");
  assert.equal(updatedRupeeListing.status, 200);
  assert.equal(updatedRupeeListing.body.product.price, 1250);
  assert.equal(updatedRupeeListing.body.product.currency, "INR");

  assert.equal((await request("/api/cart/items", { method: "POST", body: { productId: "p1" } })).status, 200);
  assert.equal((await request("/api/cart/items", {
    method: "POST", body: { productId: listing.body.product.id }
  })).status, 200);
  const buyerDetails = {
    name: "Buyer Person", email: "buyer@example.com", phone: "+1 555 0100",
    address: "10 Market Street", city: "Portland", region: "Oregon",
    postalCode: "97201", country: "United States"
  };
  const missingBuyerDetails = await request("/api/orders", { method: "POST", body: {} });
  assert.equal(missingBuyerDetails.status, 400);
  const placed = await request("/api/orders", { method: "POST", body: buyerDetails });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.order.total, 73);
  assert.equal(placed.body.order.sellers.length, 2);
  assert.deepEqual(placed.body.order.sellers.map((seller) => seller.items[0]), [
    { title: "Ripple stoneware vase", price: 48, quantity: 1, currency: "USD" },
    { title: "Test mug, revised", price: 25, quantity: 1, currency: "USD" }
  ]);
  assert.deepEqual(placed.body.order.buyer, {
    name: buyerDetails.name, email: buyerDetails.email, phone: buyerDetails.phone,
    address: buyerDetails.address, city: buyerDetails.city, region: buyerDetails.region,
    postalCode: buyerDetails.postalCode, country: buyerDetails.country
  });
  assert.deepEqual(placed.body.cart, {});

  const [firstSeller, secondSeller] = placed.body.order.sellers;
  const refund = await request(`/api/seller-orders/${firstSeller.id}/cases`, {
    method: "POST", body: { type: "refund", reason: "Item arrived damaged" }
  });
  assert.equal(refund.status, 201);
  assert.equal(refund.body.sellerOrder.status, "Refund requested");
  const dispute = await request(`/api/seller-orders/${secondSeller.id}/cases`, {
    method: "POST", body: { type: "dispute", reason: "Parcel did not arrive" }
  });
  assert.equal(dispute.status, 201);
  assert.equal(dispute.body.sellerOrder.status, "Dispute open");

  const history = await request("/api/orders");
  assert.deepEqual(history.body.orders[0].sellers.map((seller) => seller.status), ["Refund requested", "Dispute open"]);
  assert.equal(history.body.orders[0].buyer.address, buyerDetails.address);
  const duplicateCase = await request(`/api/seller-orders/${firstSeller.id}/cases`, {
    method: "POST", body: { type: "dispute", reason: "Trying a second case" }
  });
  assert.equal(duplicateCase.status, 409);

  const disputedSellerOrder = (await request("/api/seller/orders", {}, "seller")).body.orders[0];
  assert.equal(disputedSellerOrder.status, "Dispute open");
  assert.equal((await request(`/api/seller-orders/${disputedSellerOrder.id}/status`, {
    method: "PATCH", body: { status: "approved" }
  }, "seller")).status, 409);
  assert.equal((await request("/api/seller/orders", {}, "seller-two")).body.orders.length, 0);
  assert.equal((await request("/api/cart/items", {
    method: "POST", body: { productId: listing.body.product.id }
  })).status, 200);
  assert.equal((await request("/api/cart/items", {
    method: "POST", body: { productId: rupeeListing.body.product.id }
  })).status, 200);
  const deliveryOrder = await request("/api/orders", { method: "POST", body: buyerDetails });
  assert.equal(deliveryOrder.status, 201);
  assert.equal(deliveryOrder.body.order.total, null);
  assert.deepEqual(Object.fromEntries(deliveryOrder.body.order.currencyTotals.map(({ currency, total }) => [currency, total])), {
    INR: 1250, USD: 25
  });
  const sellerOrderHistory = await request("/api/seller/orders", {}, "seller");
  const pendingSellerOrder = sellerOrderHistory.body.orders.find((order) =>
    order.orderId === deliveryOrder.body.order.id && order.currency === "USD");
  assert.equal(pendingSellerOrder.status, "Order placed");
  assert.equal(pendingSellerOrder.buyer.address, buyerDetails.address);
  assert.equal((await request(`/api/seller-orders/${pendingSellerOrder.id}/status`, {
    method: "PATCH", body: { status: "delivered" }
  }, "seller")).status, 409);
  assert.equal((await request(`/api/seller-orders/${pendingSellerOrder.id}/status`, {
    method: "PATCH", body: { status: "approved" }
  }, "seller-two")).status, 404);
  const approvedOrder = await request(`/api/seller-orders/${pendingSellerOrder.id}/status`, {
    method: "PATCH", body: { status: "approved" }
  }, "seller");
  assert.equal(approvedOrder.body.sellerOrder.status, "Approved");
  const deliveredOrder = await request(`/api/seller-orders/${pendingSellerOrder.id}/status`, {
    method: "PATCH", body: { status: "delivered" }
  }, "seller");
  assert.equal(deliveredOrder.body.sellerOrder.status, "Delivered");

  const otherAccount = await request("/api/auth/register", {
    method: "POST",
    body: { name: "Other Buyer", email: "other@example.com", password: "other-password-1", role: "buyer" }
  }, "other");
  assert.equal(otherAccount.status, 201);
  const otherSession = await request("/api/bootstrap", {}, "other");
  assert.equal(otherSession.status, 200);
  assert.deepEqual(otherSession.body.orders, []);
  assert.deepEqual(otherSession.body.cart, {});
  const crossSessionCase = await request(`/api/seller-orders/${firstSeller.id}/cases`, {
    method: "POST", body: { type: "refund", reason: "Should not access order" }
  }, "other");
  assert.equal(crossSessionCase.status, 404);

  const returningBuyer = await request("/api/auth/login", {
    method: "POST",
    body: { email: "BUYER@example.com", password: "buyer-password-1", role: "buyer" }
  }, "returning");
  assert.equal(returningBuyer.status, 200);
  assert.equal((await request("/api/orders", {}, "returning")).body.orders.length, 2);
  const invalidPassword = await request("/api/auth/login", {
    method: "POST",
    body: { email: "buyer@example.com", password: "wrong-password", role: "buyer" }
  }, "invalid");
  assert.equal(invalidPassword.status, 401);
});
