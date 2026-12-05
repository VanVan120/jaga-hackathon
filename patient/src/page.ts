import { SHOP_PATHS } from '../../shared/src/contracts.ts';
import type { CheckoutResponse, MenuItem } from '../../shared/src/contracts.ts';

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => entities[character]);
}

export function renderShopPage(menu: readonly MenuItem[], orders: CheckoutResponse[]): string {
  const items = menu.map(({ name, price }) =>
    `<li><span>${escapeHtml(name)}</span><strong>RM ${price.toFixed(2)}</strong></li>`).join('');
  const options = menu.map(({ id, name }) =>
    `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join('');
  const recent = orders.map(({ order_id, payment }) =>
    `<li><span>${escapeHtml(order_id)}</span><strong>${payment === 'card' ? 'Card' : 'Pay at pickup'}</strong></li>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Gerai Sambal | Nasi lemak pre-orders</title>
  <style>
    :root { color-scheme: light; font: 100%/1.5 system-ui, sans-serif; color: #213a2e; background: #fbf5e7; }
    * { box-sizing: border-box; }
    body { width: min(62rem, calc(100% - 2rem)); margin: 0 auto; }
    header { padding: 3rem 0 1.5rem; border-bottom: 1px solid #a88b65; }
    h1 { font: 700 clamp(2.6rem, 8vw, 5rem)/1 Georgia, serif; margin: 0; }
    h2 { font: 700 1.55rem/1.15 Georgia, serif; margin: 0 0 .75rem; }
    main { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 23rem), 1fr)); gap: 2rem; padding: 2rem 0; }
    section { min-width: 0; }
    main section:last-child { grid-column: 1/-1; }
    ul { padding: 0; margin: 0; list-style: none; }
    li { display: flex; justify-content: space-between; gap: 1rem; padding: .65rem 0; border-bottom: 1px solid #d7c2a4; }
    li span { overflow-wrap: anywhere; }
    li strong { flex-shrink: 0; }
    form { background: #fffdf7; padding: 1rem; border: 1px solid #d7c2a4; border-radius: .75rem; }
    label { display: block; margin-bottom: .7rem; font-weight: 600; }
    input, select, button { display: block; width: 100%; padding: .55rem .7rem; margin-top: .25rem; border-radius: .35rem; font: inherit; }
    input, select { border: 1px solid #a88b65; background: white; color: inherit; }
    button { border: 0; color: white; background: #843c28; font-weight: 700; cursor: pointer; }
    button:disabled { opacity: .7; }
    [role=status] { margin: .5rem 0 0; }
  </style>
</head>
<body>
  <header><h1>Gerai Sambal</h1><p>Nasi lemak pre-orders</p></header>
  <main>
    <section><h2>Menu</h2><ul>${items}</ul></section>
    <section>
      <h2>Place an order</h2>
      <form id="order">
        <label>Item <select name="item_id">${options}</select></label>
        <label>Quantity <input name="qty" type="number" min="1" step="1" value="1" required></label>
        <label>Your name <input name="customer" autocomplete="name" required></label>
        <label>Promo code <input name="promo_code"></label>
        <button type="submit">Place order</button>
        <p role="status"></p>
      </form>
    </section>
    <section><h2>Recent orders</h2><p id="empty"${orders.length ? ' hidden' : ''}>No orders yet.</p><ul id="recent">${recent}</ul></section>
  </main>
  <script>
    const form = document.querySelector('#order');
    const button = form.querySelector('button');
    const status = form.querySelector('[role="status"]');
    async function post(path, data) {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not place the order.');
      return result;
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      button.disabled = true;
      status.textContent = 'Placing your order…';
      try {
        const cart = await post(${JSON.stringify(SHOP_PATHS.cart)}, { item_id: data.get('item_id'), qty: Number(data.get('qty')) });
        const order = await post(${JSON.stringify(SHOP_PATHS.checkout)}, {
          cart_id: cart.cart_id,
          customer: data.get('customer'),
          promo_code: data.get('promo_code') || undefined,
        });
        const row = document.createElement('li');
        const id = document.createElement('span');
        const payment = document.createElement('strong');
        id.textContent = order.order_id;
        payment.textContent = order.payment === 'card' ? 'Card' : 'Pay at pickup';
        row.append(id, payment);
        document.querySelector('#empty').hidden = true;
        const list = document.querySelector('#recent');
        list.prepend(row);
        if (list.children.length > 5) list.lastElementChild.remove();
        form.reset();
        status.textContent = 'Order placed.';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}
