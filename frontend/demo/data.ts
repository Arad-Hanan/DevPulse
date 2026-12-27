/** The made-up errors of the demo. */
export interface ErrorTemplate {
  type: string;
  message: string;
  /** Roughly how many events it had in the last 30 days. */
  events: number;
  /** When it started and ended, in days ago. */
  from: number;
  to?: number;
  status?: "RESOLVED" | "IGNORED";
  environments?: string[];
  path: string;
  /** The stack as a browser reports it, from minified code. Equal to `original` when nothing was minified. */
  reported: string[];
  original: string[];
  payload: Record<string, unknown>;
}

export interface ProjectTemplate {
  name: string;
  website: string;
  release: string;
  /** A server has no browser. */
  isServer?: boolean;
  errors: ErrorTemplate[];
  /** Appear one after the other when a visitor asks for a new kind of error. */
  newErrors: ErrorTemplate[];
}

export const BROWSERS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0",
];

const shopFile = "https://shop.example.com/assets/index-C4kT91xe.js";

export const PROJECTS: ProjectTemplate[] = [
  {
    name: "Web shop",
    website: "https://shop.example.com",
    release: "shop-2.14.0",
    errors: [
      {
        type: "TypeError", message: "Cannot read properties of undefined (reading 'price')", events: 1_840, from: 12,
        path: "/cart", environments: ["production", "staging"],
        reported: [`Ke (${shopFile}:12:48213)`, `Array.reduce (<anonymous>)`, `Xn (${shopFile}:12:48377)`, `HTMLButtonElement.<anonymous> (${shopFile}:12:51902)`],
        original: ["itemTotal (src/cart/totals.ts:18:27)", "Array.reduce (<anonymous>)", "cartTotal (src/cart/totals.ts:24:16)", "HTMLButtonElement.<anonymous> (src/cart/CartPage.tsx:61:20)"],
        payload: { cartItems: 3, coupon: "WINTER10" },
      },
      {
        type: "Error", message: "Payment was declined: card_expired", events: 620, from: 29, status: "IGNORED", path: "/checkout",
        reported: [`lt (${shopFile}:14:9021)`, `async pt (${shopFile}:14:9460)`],
        original: ["readPaymentAnswer (src/checkout/payment.ts:44:11)", "async pay (src/checkout/payment.ts:71:20)"],
        payload: { provider: "example-pay", attempt: 1 },
      },
      {
        type: "NetworkError", message: "Failed to load products: 504", events: 910, from: 21, path: "/category/shoes",
        reported: [`Vr (${shopFile}:9:20177)`, `async Hr (${shopFile}:9:20410)`],
        original: ["checkAnswer (src/api/client.ts:32:9)", "async loadProducts (src/catalog/products.ts:15:18)"],
        payload: { status: 504, durationMs: 30_012 },
      },
      {
        type: "RangeError", message: "Invalid time value", events: 144, from: 6, path: "/orders", environments: ["production"],
        reported: [`Date.toISOString (<anonymous>)`, `Qs (${shopFile}:16:7788)`],
        original: ["Date.toISOString (<anonymous>)", "deliveryDate (src/orders/OrderRow.tsx:22:38)"],
        payload: { deliveryDate: null },
      },
      {
        type: "SyntaxError", message: "Unexpected token '<', \"<!doctype \"... is not valid JSON", events: 75, from: 26, to: 9,
        status: "RESOLVED", path: "/search",
        reported: [`JSON.parse (<anonymous>)`, `Rr (${shopFile}:9:18820)`],
        original: ["JSON.parse (<anonymous>)", "readAnswer (src/api/client.ts:47:17)"],
        payload: { query: "boots" },
      },
      {
        type: "ChunkLoadError", message: "Loading chunk checkout failed", events: 58, from: 17, to: 4, status: "RESOLVED", path: "/checkout",
        reported: [`Pa (${shopFile}:3:1204)`], original: ["loadPage (src/router/lazy.ts:12:13)"],
        payload: { online: true },
      },
      {
        type: "TypeError", message: "map.flyTo is not a function", events: 12, from: 2, path: "/stores", environments: ["staging"],
        reported: [`Mb (${shopFile}:21:3390)`], original: ["showStore (src/stores/StoreMap.tsx:39:9)"],
        payload: { storeId: 17 },
      },
    ],
    newErrors: [
      {
        type: "TypeError", message: "Cannot destructure property 'address' of 'customer' as it is undefined.", events: 0, from: 0, path: "/checkout/address",
        reported: [`jd (${shopFile}:18:22051)`, `Fd (${shopFile}:18:23310)`],
        original: ["AddressForm (src/checkout/AddressForm.tsx:14:11)", "CheckoutPage (src/checkout/CheckoutPage.tsx:52:8)"],
        payload: { step: 2, guest: true },
      },
      {
        type: "QuotaExceededError", message: "Setting the value of 'cart' exceeded the quota.", events: 0, from: 0, path: "/cart",
        reported: [`Storage.setItem (<anonymous>)`, `Gc (${shopFile}:11:640)`],
        original: ["Storage.setItem (<anonymous>)", "saveCart (src/cart/storage.ts:9:16)"],
        payload: { cartItems: 212 },
      },
      {
        type: "ReferenceError", message: "analytics is not defined", events: 0, from: 0, path: "/",
        reported: [`aa (${shopFile}:2:310)`], original: ["trackVisit (src/analytics.ts:6:3)"],
        payload: { blocked: true },
      },
    ],
  },
  {
    name: "Orders service",
    website: "/api",
    release: "orders-5.3.1",
    isServer: true,
    errors: [
      {
        type: "Error", message: "connect ECONNREFUSED 10.0.4.12:5432", events: 430, from: 15, path: "/orders", environments: ["production"],
        reported: ["TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16)"],
        original: ["TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16)"],
        payload: { pool: "orders", waiting: 14 },
      },
      {
        type: "TimeoutError", message: "The warehouse did not answer within 5000 ms", events: 265, from: 23, path: "/orders/ship", environments: ["production", "staging"],
        reported: ["Timeout._onTimeout (/app/dist/warehouse/client.js:58:15)", "async shipOrder (/app/dist/orders/ship.js:31:22)"],
        original: ["Timeout._onTimeout (/app/dist/warehouse/client.js:58:15)", "async shipOrder (/app/dist/orders/ship.js:31:22)"],
        payload: { orderId: 48_213, retries: 2 },
      },
      {
        type: "ValidationError", message: "Quantity must be at least 1", events: 38, from: 28, to: 11, status: "RESOLVED", path: "/orders", environments: ["production"],
        reported: ["parseOrder (/app/dist/orders/parse.js:19:11)"], original: ["parseOrder (/app/dist/orders/parse.js:19:11)"],
        payload: { quantity: 0 },
      },
    ],
    newErrors: [
      {
        type: "Error", message: "ENOSPC: no space left on device, write", events: 0, from: 0, path: "/invoices", environments: ["production"],
        reported: ["async writeInvoice (/app/dist/invoices/write.js:27:5)"], original: ["async writeInvoice (/app/dist/invoices/write.js:27:5)"],
        payload: { folder: "/var/invoices" },
      },
    ],
  },
];
