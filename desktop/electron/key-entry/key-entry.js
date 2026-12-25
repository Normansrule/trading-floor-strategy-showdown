// FRED key window: posts the key once to the main process's own app://keyentry/save handler. No storage, no other host.
const form = document.getElementById('f');
const msg = document.getElementById('msg');
const nonce = document.querySelector('meta[name="ke-nonce"]').content;

form.addEventListener('submit', async e => {
  e.preventDefault();
  const input = document.getElementById('key');
  const body = new URLSearchParams({ key: input.value.trim(), nonce });
  input.value = '';
  msg.textContent = 'Saving…';
  try {
    const res = await fetch('save', { method: 'POST', body, cache: 'no-store' });
    const out = await res.json();
    msg.textContent = out.ok
      ? (out.where === 'stored' ? 'Saved, encrypted on this computer. You can close this window.' : 'Kept in memory until you quit (no system key store found). You can close this window.')
      : out.error;
  } catch {
    msg.textContent = 'The key could not be saved.';
  }
});
