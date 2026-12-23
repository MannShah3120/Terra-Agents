// Every call goes to the same origin, so the browser sends the sign-in cookie by itself.
// A 401 from anywhere except the sign-in forms means the login has expired: tell the app so it can show the sign-in page.
export const UNAUTHORIZED = "terra:unauthorized";

async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !res.url.includes("/api/auth/")) window.dispatchEvent(new Event(UNAUTHORIZED));
    throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status, fields: body.fields });
  }
  return body;
}

const send = (method, url, body) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then(json);

export const api = {
  health: () => fetch("/api/health").then(json),

  // accounts
  me: () => fetch("/api/auth/me").then(json),
  signup: (body) => send("POST", "/api/auth/signup", body),
  login: (body) => send("POST", "/api/auth/login", body),
  logout: () => send("POST", "/api/auth/logout"),

  // seller: listings
  categories: () => fetch("/api/categories").then(json),
  listings: () => fetch("/api/listings").then(json),
  listing: (id) => fetch(`/api/listings/${id}`).then(json),
  imageUrl: (id, file) => `/api/listings/${id}/images/${file}`,
  confirmDetails: (id, details) => send("PUT", `/api/listings/${id}/details`, { details }),
  setSalePrice: (id, body) => send("PUT", `/api/listings/${id}/sale-price`, body),
  create: (formData) => fetch("/api/listings", { method: "POST", body: formData }).then(json),

  // seller: buyers
  chats: () => fetch("/api/chats").then(json),
  listingChats: (id) => fetch(`/api/listings/${id}/chats`).then(json),
  buyerChat: (id) => fetch(`/api/chats/${id}`).then(json),
  chatInsight: (id, refresh = false) => send("POST", `/api/chats/${id}/insight`, { refresh }),

  // buyer chat (open: buyers have no account)
  productPacks: () => fetch("/api/product-packs").then(json),
  chatStart: (pack_id, listing_id, source, preview = false) => send("POST", "/api/chat", { pack_id, ...(listing_id ? { listing_id } : {}), ...(source ? { source } : {}), ...(preview ? { preview: true } : {}) }),
  chatGet: (id) => fetch(`/api/chat/${id}`).then(json),
  chatSend: (id, message) => send("POST", `/api/chat/${id}/messages`, { message }),
};
