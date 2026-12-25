// Filings lookup window: posts the contact email and the ticker or CIK once to the main process's own
// app://edgarentry/lookup handler. No storage, no other host.
const form = document.getElementById('f');
const msg = document.getElementById('msg');
const button = form.querySelector('button');
const nonce = document.querySelector('meta[name="fe-nonce"]').content;
if (document.getElementById('email').value) document.getElementById('remember').checked = true;

form.addEventListener('submit', async e => {
  e.preventDefault();
  const body = new URLSearchParams(new FormData(form));
  body.set('nonce', nonce);
  msg.textContent = 'Asking SEC EDGAR…';
  button.disabled = true;
  try {
    const res = await fetch('lookup', { method: 'POST', body, cache: 'no-store' });
    const out = await res.json();
    msg.textContent = out.ok ? out.message : out.error;
  } catch {
    msg.textContent = 'The lookup failed.';
  } finally {
    button.disabled = false;
  }
});
