// public/js/account.js
// Fills and handles the "My Account" page of staff dashboards.
(function () {
  const form = document.getElementById('passwordForm');
  if (!form || typeof Dash === 'undefined') return;
  const box = document.getElementById('pwAlert');

  Dash.api('/api/auth/me').then((d) => {
    if (!d.user) return;
    document.getElementById('accountInfo').innerHTML =
      `<b>Name</b><span>${Dash.esc(d.user.name)}</span><b>Email</b><span>${Dash.esc(d.user.email)}</span>` +
      `<b>Phone</b><span>${Dash.esc(d.user.phone)}</span><b>Role</b><span>${Dash.esc(d.user.role)}</span>`;
  }).catch(() => {});

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    box.className = 'form-alert hidden';
    try {
      const r = await Dash.api('/api/auth/change-password', {
        method: 'POST',
        body: {
          current_password: document.getElementById('pwCurrent').value,
          new_password: document.getElementById('pwNew').value
        }
      });
      box.className = 'form-alert success';
      box.textContent = r.message;
      document.getElementById('pwCurrent').value = '';
      document.getElementById('pwNew').value = '';
    } catch (err) {
      box.className = 'form-alert error';
      box.textContent = err.message;
    }
  });
})();