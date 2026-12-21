async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export const api = {
  health: () => fetch("/api/health").then(json),
  categories: () => fetch("/api/categories").then(json),
  listings: () => fetch("/api/listings").then(json),
  listing: (id) => fetch(`/api/listings/${id}`).then(json),
  imageUrl: (id, file) => `/api/listings/${id}/images/${file}`,
  confirmDetails: (id, details) =>
    fetch(`/api/listings/${id}/details`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ details }) }).then(json),
  setSalePrice: (id, body) =>
    fetch(`/api/listings/${id}/sale-price`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(json),
  productPacks: () => fetch("/api/product-packs").then(json),
  chats: () => fetch("/api/chats").then(json),
  listingChats: (id) => fetch(`/api/listings/${id}/chats`).then(json),
  chatStart: (pack_id, listing_id, source) => fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pack_id, ...(listing_id ? { listing_id } : {}), ...(source ? { source } : {}) }) }).then(json),
  chatGet: (id) => fetch(`/api/chat/${id}`).then(json),
  chatSend: (id, message) => fetch(`/api/chat/${id}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) }).then(json),
  create: (formData) => fetch("/api/listings", { method: "POST", body: formData }).then(json),
};
