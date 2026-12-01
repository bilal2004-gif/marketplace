(() => {
  const categories = ["Everything", "Home", "Accessories", "Furniture", "Wellness", "Clothing", "Art & paper"];
  const state = {
    products: [], cart: {}, orders: [], account: null,
    sellerProducts: [], sellerOrders: [], currencies: []
  };
  const defaultPageTitle = document.title;
  let activeCategory = "Everything";
  let searchTerm = "";
  let toastTimer;
  let authRequired = false;

  async function api(path, options = {}) {
    const request = { ...options, headers: { ...(options.headers || {}) } };
    if (request.body !== undefined) {
      request.headers["Content-Type"] = "application/json";
      request.body = JSON.stringify(request.body);
    }
    const response = await fetch(path, request);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  function reportError(error) {
    console.error("Marketplace request failed.", error);
    showToast(error instanceof Error ? error.message : "Something went wrong. Please try again.");
  }

  function safe(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function money(value, currency = "USD") {
    const locale = currency === "INR" ? "en-IN" : "en-US";
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency
    }).format(value);
  }

  function currencyOptions(selectedCurrency) {
    return state.currencies.map((currency) =>
      `<option value="${safe(currency.code)}" ${currency.code === selectedCurrency ? "selected" : ""}>${safe(currency.label)}</option>`
    ).join("");
  }

  function configurePriceInput(form) {
    const currencySelect = form.querySelector('[name="currency"]');
    const priceInput = form.querySelector('[name="price"]');
    const currency = state.currencies.find((item) => item.code === currencySelect.value);
    if (!currency) return;
    const factor = 10 ** currency.fractionDigits;
    priceInput.min = String(1 / factor);
    priceInput.step = currency.fractionDigits ? `0.${"0".repeat(currency.fractionDigits - 1)}1` : "1";
  }

  function amountForQuantity(price, quantity, currencyCode) {
    const currency = state.currencies.find((item) => item.code === currencyCode);
    const factor = currency ? 10 ** currency.fractionDigits : 100;
    return Math.round(price * factor) * quantity / factor;
  }

  function getProduct(productId) {
    return state.products.find((product) => product.id === productId);
  }

  function itemCount() {
    return Object.values(state.cart).reduce((sum, quantity) => sum + quantity, 0);
  }

  function cartTotals() {
    const totals = new Map();
    Object.entries(state.cart).forEach(([id, quantity]) => {
      const product = getProduct(id);
      if (!product) return;
      const currency = state.currencies.find((item) => item.code === product.currency);
      const factor = currency ? 10 ** currency.fractionDigits : 100;
      const current = totals.get(product.currency) || { factor, minorUnits: 0 };
      current.minorUnits += Math.round(product.price * factor) * quantity;
      totals.set(product.currency, current);
    });
    return Array.from(totals, ([currency, total]) => ({
      currency,
      total: total.minorUnits / total.factor
    }));
  }

  function currencyTotalsText(totals) {
    return totals.map((entry) => money(entry.total, entry.currency)).join(" + ");
  }

  function renderCategories() {
    document.getElementById("category-list").innerHTML = categories.map((category) =>
      `<button class="category-chip ${category === activeCategory ? "selected" : ""}" data-category="${safe(category)}">${safe(category)}</button>`
    ).join("");
  }

  function renderProducts() {
    const sort = document.getElementById("sort-select").value;
    let products = state.products.filter((product) => {
      const categoryMatch = activeCategory === "Everything" || product.category === activeCategory;
      const query = searchTerm.toLowerCase();
      const searchMatch = !query || `${product.title} ${product.seller} ${product.category}`.toLowerCase().includes(query);
      return categoryMatch && searchMatch;
    });
    if (sort === "price-low") products.sort((a, b) => a.currency.localeCompare(b.currency) || a.price - b.price);
    if (sort === "price-high") products.sort((a, b) => a.currency.localeCompare(b.currency) || b.price - a.price);
    if (sort === "newest") products.sort((a, b) => b.added - a.added);
    document.getElementById("results-count").textContent = `${products.length} ${products.length === 1 ? "find" : "finds"}`;
    document.getElementById("empty-products").hidden = products.length > 0;
    document.getElementById("product-grid").innerHTML = products.map((product) => `
      <article class="product-card">
        <div class="product-image-wrap">
          <img class="product-image" src="${safe(product.image)}" alt="${safe(product.title)}" loading="lazy">
          <span class="product-badge">${safe(product.badge || "INDEPENDENT FIND")}</span>
          ${state.account?.role === "buyer" ? `<button class="add-button" data-add="${safe(product.id)}" aria-label="Add ${safe(product.title)} to basket">+</button>` : ""}
        </div>
        <div class="product-info">
          <div class="product-title-row"><h3 class="product-title">${safe(product.title)}</h3><span class="product-price">${money(product.price, product.currency)}</span></div>
          <p class="product-seller">By ${safe(product.seller)}</p>
        </div>
      </article>`).join("");
  }

  function updateCartCount() {
    document.getElementById("cart-count").textContent = itemCount();
  }

  function showToast(message) {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("visible"), 2600);
  }

  function openDialog(content, title) {
    const overlay = document.getElementById("overlay");
    document.getElementById("dialog-content").innerHTML = content;
    document.getElementById("dialog-close").hidden = false;
    document.getElementById("dialog-title")?.removeAttribute("id");
    const heading = document.querySelector("#dialog-content h2");
    if (heading) heading.id = "dialog-title";
    document.getElementById("dialog").setAttribute("aria-label", title || "Marketplace dialog");
    overlay.hidden = false;
    document.body.style.overflow = "hidden";
    const firstInput = document.querySelector("#dialog-content input, #dialog-content button, #dialog-content select, #dialog-content textarea");
    if (firstInput) firstInput.focus();
  }

  function closeDialog() {
    if (authRequired) return;
    document.getElementById("overlay").hidden = true;
    document.body.style.overflow = "";
  }

  function setAuthGate(required) {
    authRequired = required;
    document.querySelectorAll(".site-header, main, .site-footer").forEach((element) => {
      element.inert = required;
    });
  }

  function showAuth(mode = "register") {
    setAuthGate(true);
    const registering = mode === "register";
    openDialog(`<p class="dialog-eyebrow">A thoughtful marketplace</p><h2>${registering ? "Find your place" : "Welcome"} <em>here.</em></h2>
      <p class="dialog-intro">${registering ? "Create an account to continue. Choose whether you’re here to shop or sell." : "Sign in with your account type to continue."}</p>
      <form id="auth-form" data-mode="${mode}">
        ${registering ? `<div class="field"><label for="auth-name">Your name / shop name</label><input id="auth-name" name="name" maxlength="80" autocomplete="name" required></div>` : ""}
        <div class="field"><label for="auth-email">Email address</label><input id="auth-email" name="email" type="email" maxlength="254" autocomplete="email" required></div>
        <div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" minlength="${registering ? "8" : "1"}" maxlength="128" autocomplete="${registering ? "new-password" : "current-password"}" required></div>
        <div class="field"><label for="auth-role">I want to</label><select id="auth-role" name="role" required><option value="" selected disabled>Choose an account type</option><option value="buyer">Buy from independent sellers</option><option value="seller">Sell my products</option></select></div>
        <button class="button button-dark dialog-submit" type="submit">${registering ? "Create account" : "Sign in"} <span>→</span></button>
      </form>
      <button class="auth-mode-toggle" type="button" data-auth-mode="${registering ? "login" : "register"}">${registering ? "Already have an account? Sign in" : "New to Commonplace? Create an account"}</button>
      <p class="demo-note">Your account and marketplace records are stored on this server.</p>`, registering ? "Create an account" : "Sign in");
    document.getElementById("dialog-close").hidden = true;
  }

  function renderAccount() {
    const signedIn = Boolean(state.account);
    const sellerName = state.account?.role === "seller" ? state.account.name : null;
    document.querySelectorAll(".brand").forEach((element) => {
      element.classList.toggle("seller-brand", Boolean(sellerName));
    });
    document.querySelectorAll(".brand-name").forEach((element) => {
      element.textContent = sellerName || "commonplace";
    });
    document.querySelectorAll(".brand-mark").forEach((element) => {
      element.hidden = Boolean(sellerName);
    });
    document.getElementById("site-brand").setAttribute(
      "aria-label",
      sellerName ? `${sellerName} shop home` : "Commonplace home"
    );
    document.title = sellerName
      ? `${sellerName} — independent shop | Commonplace`
      : defaultPageTitle;
    document.getElementById("open-listing-label").textContent = sellerName
      ? "List a product"
      : "Sell on Commonplace";
    document.getElementById("account-label").hidden = !signedIn;
    document.getElementById("account-label").textContent = signedIn
      ? `${state.account.name} · ${state.account.role}` : "";
    document.getElementById("sign-out").hidden = !signedIn;
    document.getElementById("manage-orders").hidden = !signedIn || state.account.role !== "seller";
    document.getElementById("manage-listings").hidden = !signedIn || state.account.role !== "seller";
    document.getElementById("open-listing").hidden = !signedIn || state.account.role !== "seller";
    document.getElementById("banner-listing").hidden = !signedIn || state.account.role !== "seller";
    document.getElementById("open-cart").hidden = !signedIn || state.account.role !== "buyer";
    document.querySelector('[data-view="orders"]').hidden = !signedIn || state.account.role !== "buyer";
  }

  function showCart() {
    if (state.account?.role !== "buyer") return;
    const entries = Object.entries(state.cart).filter(([id, quantity]) => getProduct(id) && quantity > 0);
    if (!entries.length) {
      openDialog(`<p class="dialog-eyebrow">Your basket</p><h2>Room for a <em>good find.</em></h2><p class="dialog-intro">Your basket is empty. Explore the marketplace and meet our independent sellers.</p><button class="button button-dark" data-close-dialog>Explore the marketplace <span>→</span></button>`, "Your basket");
      return;
    }
    const sellers = new Set(entries.map(([id]) => getProduct(id).seller));
    const lines = entries.map(([id, quantity]) => {
      const product = getProduct(id);
      return `<div class="cart-line">
        <img src="${safe(product.image)}" alt="">
        <div><div class="cart-line-name">${safe(product.title)}</div><div class="cart-line-seller">By ${safe(product.seller)}</div>
          <div class="qty-control"><button data-quantity="${safe(id)}" data-change="-1" aria-label="Remove one">−</button><span>${quantity}</span><button data-quantity="${safe(id)}" data-change="1" aria-label="Add one">+</button></div>
        </div>
        <div class="cart-line-price">${money(amountForQuantity(product.price, quantity, product.currency), product.currency)}<br><button class="remove-item" data-remove="${safe(id)}">Remove</button></div>
      </div>`;
    }).join("");
    const totals = cartTotals();
    const totalMarkup = totals.map((entry) => `<span>${money(entry.total, entry.currency)}</span>`).join("");
    openDialog(`<p class="dialog-eyebrow">Your basket · ${itemCount()} items</p><h2>Good things, <em>together.</em></h2><p class="dialog-intro">One checkout for your finds from ${sellers.size} ${sellers.size === 1 ? "independent seller" : "independent sellers"}.</p>
      <div class="cart-lines">${lines}</div><div class="cart-summary"><span>Subtotal</span><div class="cart-summary-values">${totalMarkup}</div></div>
      <p class="cart-seller-count">Prices stay in each listing’s currency; this demo does not convert currencies. Shipping and payment are not processed.</p>
      <button class="button button-dark dialog-submit" data-checkout>Continue to checkout <span>→</span></button>`, "Your basket");
  }

  function showCheckout() {
    if (!itemCount()) return;
    const account = state.account;
    const totalText = currencyTotalsText(cartTotals());
    openDialog(`<p class="dialog-eyebrow">Delivery details</p><h2>Almost <em>yours.</em></h2><p class="dialog-intro">Add the buyer and delivery details for this order. They’ll be saved with your order. Currency totals are kept separate without conversion.</p>
      <form id="checkout-form">
        <div class="form-grid">
          <div class="field full"><label for="buyer-name">Full name</label><input id="buyer-name" name="name" maxlength="100" autocomplete="name" value="${safe(account.name)}" required></div>
          <div class="field"><label for="buyer-email">Email address</label><input id="buyer-email" name="email" type="email" maxlength="254" autocomplete="email" value="${safe(account.email)}" required></div>
          <div class="field"><label for="buyer-phone">Phone number</label><input id="buyer-phone" name="phone" type="tel" maxlength="30" autocomplete="tel" required></div>
          <div class="field full"><label for="buyer-address">Street address</label><input id="buyer-address" name="address" maxlength="160" autocomplete="street-address" required></div>
          <div class="field"><label for="buyer-city">City</label><input id="buyer-city" name="city" maxlength="80" autocomplete="address-level2" required></div>
          <div class="field"><label for="buyer-region">State / region</label><input id="buyer-region" name="region" maxlength="80" autocomplete="address-level1" required></div>
          <div class="field"><label for="buyer-postal-code">Postal code</label><input id="buyer-postal-code" name="postalCode" maxlength="20" autocomplete="postal-code" required></div>
          <div class="field"><label for="buyer-country">Country</label><input id="buyer-country" name="country" maxlength="80" autocomplete="country-name" required></div>
        </div>
        <button class="button button-dark dialog-submit" type="submit">Place demo order · ${totalText} <span>→</span></button>
      </form><p class="demo-note">Demo only: no payment is taken and no shipment will be created.</p>`, "Checkout");
  }

  async function addToCart(id) {
    const result = await api("/api/cart/items", { method: "POST", body: { productId: id } });
    state.cart = result.cart;
    updateCartCount();
    showToast("Added to your basket.");
  }

  function showListing() {
    if (state.account?.role !== "seller") return;
    const categoryOptions = categories.slice(1).map((category) => `<option value="${safe(category)}">${safe(category)}</option>`).join("");
    openDialog(`<p class="dialog-eyebrow">For independent sellers</p><h2>Put your work <em>out there.</em></h2><p class="dialog-intro">Create a listing and introduce your work to a thoughtful community. Listings are saved on the marketplace server.</p>
      <form id="listing-form">
        <div class="form-grid">
          <div class="field"><label for="listing-title">Product name</label><input id="listing-title" name="title" maxlength="70" required></div>
          <div class="field"><label for="listing-price">Price</label><input id="listing-price" name="price" type="number" min="0.01" max="100000" step="0.01" required></div>
          <div class="field"><label for="listing-currency">Currency</label><select id="listing-currency" name="currency" required>${currencyOptions("USD")}</select></div>
          <div class="field"><label for="listing-category">Category</label><select id="listing-category" name="category" required>${categoryOptions}</select></div>
          <div class="field full"><label for="listing-image">Image URL (optional)</label><input id="listing-image" name="image" type="url" placeholder="https://…"></div>
        </div>
        <button class="button button-dark dialog-submit" type="submit">Publish listing <span>↗</span></button>
      </form><p class="demo-note">This listing will appear under your seller account name.</p>`, "Create a listing");
    configurePriceInput(document.getElementById("listing-form"));
  }

  async function showSellerListings() {
    if (state.account?.role !== "seller") return;
    const result = await api("/api/seller/products");
    state.sellerProducts = result.products;
    const rows = state.sellerProducts.map((product) => `
      <div class="seller-listing-row">
        <div><h3>${safe(product.title)}</h3><span>${safe(product.category)}</span></div>
        <strong>${money(product.price, product.currency)}</strong>
        <button class="button button-light" type="button" data-edit-product="${safe(product.id)}">Edit</button>
      </div>`).join("");
    openDialog(`<p class="dialog-eyebrow">Seller dashboard</p><h2>Your <em>products.</em></h2>
      <p class="dialog-intro">Edit the details or price of products you’ve listed.</p>
      ${rows ? `<div class="seller-listings">${rows}</div>` : `<div class="seller-listings-empty"><p>You haven’t listed any products yet.</p><button class="button button-light" type="button" data-create-listing>List a product</button></div>`}`,
    "Your products");
  }

  async function showSellerOrders() {
    if (state.account?.role !== "seller") return;
    const result = await api("/api/seller/orders");
    state.sellerOrders = result.orders;
    renderSellerOrders();
  }

  function renderSellerOrders() {
    const cards = state.sellerOrders.map((order) => {
      const date = new Date(order.createdAt).toLocaleDateString(undefined, {
        year: "numeric", month: "short", day: "numeric"
      });
      const items = order.items.map((item) =>
        `<li>${item.quantity} × ${safe(item.title)} <span>${money(amountForQuantity(item.price, item.quantity, item.currency), item.currency)}</span></li>`
      ).join("");
      const buyer = order.buyer;
      const nextAction = order.status === "Order placed"
        ? `<button class="button button-dark" data-seller-order-action="approve" data-seller-order="${safe(order.id)}">Approve order</button>`
        : order.status === "Approved"
          ? `<button class="button button-dark" data-seller-order-action="deliver" data-seller-order="${safe(order.id)}">Mark delivered</button>`
          : "";
      return `<article class="seller-fulfillment-card">
        <div class="seller-fulfillment-heading"><div><strong>${safe(order.orderId)}</strong><span>Placed ${safe(date)}</span></div>
          <span class="order-status">${safe(order.status)}</span></div>
        <ul class="seller-fulfillment-items">${items}</ul>
        <div class="seller-fulfillment-total"><span>Your order total</span><strong>${money(order.total, order.currency)}</strong></div>
        <div class="seller-buyer-details"><strong>Buyer delivery details</strong>
          ${buyer.name
            ? `<span>${safe(buyer.name)} · ${safe(buyer.email)} · ${safe(buyer.phone)}</span>
              <span>${safe(buyer.address)}, ${safe(buyer.city)}, ${safe(buyer.region)} ${safe(buyer.postalCode)}, ${safe(buyer.country)}</span>`
            : "<span>Buyer details were not collected for this older order.</span>"}
        </div>
        ${order.note ? `<p class="case-note">${safe(order.note)}</p>` : ""}
        ${nextAction ? `<div class="seller-fulfillment-actions">${nextAction}</div>` : ""}
      </article>`;
    }).join("");
    openDialog(`<p class="dialog-eyebrow">Manage your shop</p><h2>Seller <em>orders.</em></h2>
      <p class="dialog-intro">Review buyer details, approve new orders, and mark them delivered.</p>
      ${cards || `<div class="seller-listings-empty"><p>No orders for your products yet.</p></div>`}`, "Seller orders");
  }

  function showEditListing(product) {
    const categoryOptions = categories.slice(1).map((category) =>
      `<option value="${safe(category)}" ${category === product.category ? "selected" : ""}>${safe(category)}</option>`
    ).join("");
    openDialog(`<p class="dialog-eyebrow">Edit your listing</p><h2>Make it <em>just right.</em></h2>
      <form id="edit-listing-form" data-product-id="${safe(product.id)}">
        <div class="form-grid">
          <div class="field full"><label for="edit-title">Product name</label><input id="edit-title" name="title" maxlength="70" value="${safe(product.title)}" required></div>
          <div class="field"><label for="edit-price">Price</label><input id="edit-price" name="price" type="number" min="0.01" max="100000" step="0.01" value="${safe(product.price)}" required></div>
          <div class="field"><label for="edit-currency">Currency</label><select id="edit-currency" name="currency" required>${currencyOptions(product.currency)}</select></div>
          <div class="field"><label for="edit-category">Category</label><select id="edit-category" name="category" required>${categoryOptions}</select></div>
          <div class="field full"><label for="edit-image">Image URL</label><input id="edit-image" name="image" type="url" value="${safe(product.image)}" required></div>
        </div>
        <button class="button button-dark dialog-submit" type="submit">Save changes <span>→</span></button>
      </form>`, "Edit listing");
    configurePriceInput(document.getElementById("edit-listing-form"));
  }

  function renderOrders() {
    const orders = document.getElementById("orders-list");
    document.getElementById("empty-orders").hidden = state.orders.length > 0;
    orders.innerHTML = state.orders.map((order) => {
      const date = new Date(order.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
      const sellerGroups = order.sellers.map((sellerOrder) => {
        const status = sellerOrder.status || "Order placed";
        const statusClass = status === "Refund requested" ? "refund" : status === "Dispute open" ? "dispute" : "";
        const items = sellerOrder.items.map((item) => `
          <li>
            <div><span>${item.quantity} × ${safe(item.title)}</span><small>${money(item.price, item.currency)} each</small></div>
            <strong>${money(amountForQuantity(item.price, item.quantity, item.currency), item.currency)}</strong>
          </li>`).join("");
        const caseNote = sellerOrder.note ? `<p class="case-note">${safe(sellerOrder.note)}</p>` : "";
        const canRequest = status === "Order placed";
        const canDispute = status === "Order placed";
        return `<div class="seller-order">
          <div class="seller-order-head"><span class="seller-label">From ${safe(sellerOrder.seller)}</span><span class="order-status ${statusClass}">● ${safe(status)}</span></div>
          <ul class="buyer-purchased-items">${items}</ul>
          <div class="buyer-seller-total"><span>Seller subtotal</span><strong>${money(sellerOrder.total, sellerOrder.currency)}</strong></div>
          ${caseNote}
          <div class="order-actions">
            <button data-case="refund" data-order="${safe(order.id)}" data-seller-order="${safe(sellerOrder.id)}" data-seller="${safe(sellerOrder.seller)}" ${canRequest ? "" : "disabled"}>${status === "Refund requested" ? "Refund requested" : "Request a refund"}</button>
            <button data-case="dispute" data-order="${safe(order.id)}" data-seller-order="${safe(sellerOrder.id)}" data-seller="${safe(sellerOrder.seller)}" ${canDispute ? "" : "disabled"}>${status === "Dispute open" ? "Dispute opened" : "Raise a dispute"}</button>
          </div>
        </div>`;
      }).join("");
      const buyer = order.buyer;
      const delivery = buyer ? `<div class="order-buyer"><strong>Buyer details</strong><span>${safe(buyer.name)} · ${safe(buyer.email)} · ${safe(buyer.phone)}</span><span>${safe(buyer.address)}, ${safe(buyer.city)}, ${safe(buyer.region)} ${safe(buyer.postalCode)}, ${safe(buyer.country)}</span></div>` : "";
      const currencyTotals = order.currencyTotals || [{ currency: "USD", total: order.total }];
      const orderTotals = currencyTotals.map((entry) => `<span>${money(entry.total, entry.currency)}</span>`).join("");
      const sellerCount = order.sellerCount || order.sellers.length;
      return `<article class="order-card"><div class="order-topline"><div><div class="order-id">${safe(order.id)}</div><div class="order-date">Placed ${safe(date)}</div></div><div class="order-total">${orderTotals}<small>${sellerCount} ${sellerCount === 1 ? "seller" : "sellers"} · one order</small></div></div>${delivery}${sellerGroups}</article>`;
    }).join("");
  }

  function changeCase(orderId, sellerOrderId, sellerName, action) {
    const order = state.orders.find((item) => item.id === orderId);
    const sellerOrder = order && order.sellers.find((item) => String(item.id) === sellerOrderId);
    if (!sellerOrder || sellerOrder.status !== "Order placed") return;
    const label = action === "refund" ? "Refund requested" : "Dispute open";
    openDialog(`<p class="dialog-eyebrow">${action === "refund" ? "Refund request" : "Order dispute"}</p><h2>${action === "refund" ? "Let’s make it" : "Tell us what"} <em>right.</em></h2><p class="dialog-intro">${action === "refund" ? `Request a refund from ${safe(sellerName)} for this seller’s part of order ${safe(orderId)}.` : `Open a dispute with ${safe(sellerName)} about this seller’s part of order ${safe(orderId)}.`} This demo records your request on the marketplace server; it does not move money or contact a seller.</p>
      <form id="case-form" data-order="${safe(orderId)}" data-seller-order="${safe(sellerOrderId)}" data-action="${action}">
        <div class="field"><label for="case-reason">What happened?</label><textarea id="case-reason" name="reason" minlength="5" maxlength="500" required placeholder="Share a few details so the seller understands…"></textarea></div>
        <button class="button button-dark dialog-submit" type="submit">${action === "refund" ? "Submit refund request" : "Open dispute"} <span>→</span></button>
      </form><p class="demo-note">Demo only: no funds are moved and no case is sent to a support team.</p>`, label);
  }

  function switchView(view) {
    document.getElementById("shop-view").hidden = view !== "shop";
    document.getElementById("orders-view").hidden = view !== "orders";
    document.querySelectorAll(".nav-link").forEach((link) => link.classList.toggle("active", link.dataset.view === view));
    if (view === "orders") {
      renderOrders();
      loadOrders().catch(reportError);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  document.getElementById("category-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-category]");
    if (!button) return;
    activeCategory = button.dataset.category;
    renderCategories();
    renderProducts();
  });
  document.getElementById("product-grid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-add]");
    if (button) addToCart(button.dataset.add).catch(reportError);
  });
  document.getElementById("search-input").addEventListener("input", (event) => {
    searchTerm = event.target.value.trim();
    renderProducts();
  });
  document.getElementById("sort-select").addEventListener("change", renderProducts);
  document.getElementById("clear-filters").addEventListener("click", () => {
    activeCategory = "Everything";
    searchTerm = "";
    document.getElementById("search-input").value = "";
    renderCategories();
    renderProducts();
  });
  document.getElementById("open-cart").addEventListener("click", showCart);
  document.getElementById("open-listing").addEventListener("click", showListing);
  document.getElementById("banner-listing").addEventListener("click", showListing);
  document.getElementById("manage-listings").addEventListener("click", () => showSellerListings().catch(reportError));
  document.getElementById("manage-orders").addEventListener("click", () => showSellerOrders().catch(reportError));
  document.getElementById("dialog-close").addEventListener("click", closeDialog);
  document.getElementById("overlay").addEventListener("click", (event) => {
    if (!authRequired && event.target.id === "overlay") closeDialog();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !authRequired && !document.getElementById("overlay").hidden) closeDialog();
    if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      event.preventDefault();
      document.getElementById("search-input").focus();
    }
  });
  document.querySelectorAll(".nav-link").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
  document.getElementById("go-shopping").addEventListener("click", () => switchView("shop"));
  document.getElementById("sign-out").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method: "POST", body: {} });
      state.account = null;
      state.cart = {};
      state.orders = [];
      state.sellerProducts = [];
      state.sellerOrders = [];
      switchView("shop");
      renderAccount();
      updateCartCount();
      renderProducts();
      showAuth("login");
    } catch (error) {
      reportError(error);
    }
  });
  document.getElementById("orders-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-case]");
    if (button) {
      try {
        changeCase(button.dataset.order, button.dataset.sellerOrder, button.dataset.seller, button.dataset.case);
      } catch (error) {
        reportError(error);
      }
    }
  });

  document.getElementById("dialog-content").addEventListener("click", async (event) => {
    const sellerOrderAction = event.target.closest("[data-seller-order-action]");
    if (sellerOrderAction) {
      const status = sellerOrderAction.dataset.sellerOrderAction === "approve" ? "approved" : "delivered";
      try {
        const result = await api(`/api/seller-orders/${encodeURIComponent(sellerOrderAction.dataset.sellerOrder)}/status`, {
          method: "PATCH",
          body: { status }
        });
        state.sellerOrders = state.sellerOrders.map((order) =>
          order.id === result.sellerOrder.id ? result.sellerOrder : order
        );
        renderSellerOrders();
        showToast(status === "approved" ? "Order approved." : "Order marked delivered.");
      } catch (error) {
        reportError(error);
      }
      return;
    }
    const editProduct = event.target.closest("[data-edit-product]");
    if (editProduct) {
      const product = state.sellerProducts.find((item) => item.id === editProduct.dataset.editProduct);
      if (product) showEditListing(product);
      return;
    }
    if (event.target.closest("[data-create-listing]")) {
      showListing();
      return;
    }
    const authMode = event.target.closest("[data-auth-mode]");
    if (authMode) {
      showAuth(authMode.dataset.authMode);
      return;
    }
    if (event.target.closest("[data-close-dialog]")) {
      closeDialog();
      switchView("shop");
      return;
    }
    const checkout = event.target.closest("[data-checkout]");
    if (checkout) {
      showCheckout();
      return;
    }
    const quantity = event.target.closest("[data-quantity]");
    if (quantity) {
      try {
        const id = quantity.dataset.quantity;
        const next = (state.cart[id] || 0) + Number(quantity.dataset.change);
        const result = await api(`/api/cart/items/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: { quantity: Math.max(0, next) }
        });
        state.cart = result.cart;
        updateCartCount();
        showCart();
      } catch (error) {
        reportError(error);
      }
      return;
    }
    const remove = event.target.closest("[data-remove]");
    if (remove) {
      try {
        const result = await api(`/api/cart/items/${encodeURIComponent(remove.dataset.remove)}`, { method: "DELETE" });
        state.cart = result.cart;
        updateCartCount();
        showCart();
      } catch (error) {
        reportError(error);
      }
    }
  });

  document.getElementById("dialog-content").addEventListener("change", (event) => {
    if (event.target.matches('select[name="currency"]')) {
      configurePriceInput(event.target.closest("form"));
    }
  });

  document.getElementById("dialog-content").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const formData = new FormData(form);
    try {
      if (form.id === "listing-form") {
        const result = await api("/api/products", {
          method: "POST",
          body: {
            title: String(formData.get("title")).trim(),
            price: Number(formData.get("price")),
            currency: String(formData.get("currency")),
            category: String(formData.get("category")),
            image: String(formData.get("image")).trim()
          }
        });
        state.products.unshift(result.product);
        renderProducts();
        closeDialog();
        showToast("Your listing is live on the marketplace server.");
      } else if (form.id === "edit-listing-form") {
        const result = await api(`/api/products/${encodeURIComponent(form.dataset.productId)}`, {
          method: "PATCH",
          body: {
            title: String(formData.get("title")).trim(),
            price: Number(formData.get("price")),
            currency: String(formData.get("currency")),
            category: String(formData.get("category")),
            image: String(formData.get("image")).trim()
          }
        });
        state.products = state.products.map((product) =>
          product.id === result.product.id ? result.product : product
        );
        state.sellerProducts = state.sellerProducts.map((product) =>
          product.id === result.product.id ? result.product : product
        );
        renderProducts();
        closeDialog();
        showToast("Your product details have been updated.");
      } else if (form.id === "checkout-form") {
        const result = await api("/api/orders", {
          method: "POST",
          body: {
            name: String(formData.get("name")).trim(),
            email: String(formData.get("email")).trim(),
            phone: String(formData.get("phone")).trim(),
            address: String(formData.get("address")).trim(),
            city: String(formData.get("city")).trim(),
            region: String(formData.get("region")).trim(),
            postalCode: String(formData.get("postalCode")).trim(),
            country: String(formData.get("country")).trim()
          }
        });
        state.cart = result.cart;
        state.orders = (await api("/api/orders")).orders;
        updateCartCount();
        closeDialog();
        switchView("orders");
        showToast("Your demo order has been placed.");
      } else if (form.id === "case-form") {
        await api(`/api/seller-orders/${encodeURIComponent(form.dataset.sellerOrder)}/cases`, {
          method: "POST",
          body: {
            type: form.dataset.action,
            reason: String(formData.get("reason")).trim()
          }
        });
        state.orders = (await api("/api/orders")).orders;
        closeDialog();
        renderOrders();
        showToast(form.dataset.action === "refund" ? "Refund request recorded on the server." : "Dispute opened on the server.");
      } else if (form.id === "auth-form") {
        const mode = form.dataset.mode;
        const account = await api(`/api/auth/${mode}`, {
          method: "POST",
          body: {
            name: String(formData.get("name") || "").trim(),
            email: String(formData.get("email")).trim(),
            password: String(formData.get("password")),
            role: String(formData.get("role"))
          }
        });
        const result = await api("/api/bootstrap");
        state.account = account.account;
        state.products = result.products;
        state.currencies = result.currencies;
        state.cart = result.cart;
        state.orders = result.orders;
        setAuthGate(false);
        closeDialog();
        renderAccount();
        renderCategories();
        renderProducts();
        updateCartCount();
        renderOrders();
        showToast(mode === "register" ? "Your account is ready." : "You’re signed in.");
      }
    } catch (error) {
      reportError(error);
    }
  });

  async function loadProducts() {
    const result = await api("/api/products");
    state.products = result.products;
    renderProducts();
  }

  async function loadOrders() {
    if (state.account?.role !== "buyer") return;
    const result = await api("/api/orders");
    state.orders = result.orders;
    renderOrders();
  }

  async function start() {
    try {
      const result = await api("/api/bootstrap");
      state.account = result.account;
      state.products = result.products;
      state.currencies = result.currencies;
      state.cart = result.cart;
      state.orders = result.orders;
      renderAccount();
      renderCategories();
      renderProducts();
      updateCartCount();
      renderOrders();
      if (!state.account) showAuth("register");
    } catch (error) {
      reportError(error);
    }
  }

  window.addEventListener("focus", () => loadProducts().catch(reportError));
  window.setInterval(() => {
    if (document.visibilityState === "visible") loadProducts().catch(reportError);
  }, 30000);
  start();
})();
