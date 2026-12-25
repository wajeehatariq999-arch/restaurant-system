// public/js/auth.js
// Login page and register page logic.
(function () {
  const $ = (id) => document.getElementById(id);

  // Only allow redirects to pages on THIS website
  function safeNext() {
    const n = new URLSearchParams(window.location.search).get('next');
    return n && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') ? n : null;
  }

  function showAlert(box, message, type = 'error') {
    box.className = 'form-alert ' + type;
    box.textContent = message;
  }
  function hideAlert(box) { box.className = 'form-alert hidden'; box.textContent = ''; }

  // "Show / Hide" button next to password fields
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-toggle]');
    if (!t) return;
    const input = $(t.dataset.toggle);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    t.textContent = show ? 'Hide' : 'Show';
  });

  // fill the weekend % text on the register page
  Rms.getInfo().then((info) => {
    document.querySelectorAll('[data-weekend-percent]').forEach((el) => { el.textContent = info.weekend_discount_percent; });
  });

  // ============================================================
  // LOGIN PAGE
  // ============================================================
  const loginForm = $('loginForm');
  if (loginForm) {
    const alertBox = $('formAlert');
    let portal = 'customer';

    function setPortal(name) {
      portal = name;
      document.querySelectorAll('#portalTabs button').forEach((b) => b.classList.toggle('active', b.dataset.portal === name));
      $('registerLine').classList.toggle('hidden', name !== 'customer');   // staff/admin cannot self-register
    }

    $('portalTabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-portal]');
      if (b) setPortal(b.dataset.portal);
    });

    // $('demoChips').addEventListener('click', (e) => {
    //   const b = e.target.closest('[data-email]');
    //   if (!b) return;
    //   setPortal(b.dataset.portal);
    //   $('email').value = b.dataset.email;
    //   $('password').value = 'Demo@1234';
    //   hideAlert(alertBox);
    // });

    // already logged in? show a notice instead of the form being useless
    Rms.getUser().then((u) => {
      if (!u) return;
      const box = $('alreadyBox');
      box.classList.remove('hidden');
      box.innerHTML = `You are already logged in as <b>${Rms.esc(u.name)}</b> (${Rms.esc(u.role)}). ` +
        `<a href="${Rms.esc(u.dashboard)}"><b>Go to my dashboard</b></a> or log in as someone else below ` +
        `(use <b>Log out</b> in the top bar first).`;
    });

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      hideAlert(alertBox);
      const email = $('email').value.trim();
      const password = $('password').value;
      if (!email || !password) return showAlert(alertBox, 'Please enter your email and password.');

      const btn = $('loginBtn');
      btn.disabled = true; btn.textContent = 'Logging in…';
      try {
        const data = await Rms.api('/api/auth/login', { method: 'POST', body: { email, password, portal } });
        const next = safeNext();
        // customers may continue to the page they wanted; staff always go to their own dashboard
        const useNext = next && (next === data.redirect || (data.user.role === 'customer' && !next.startsWith('/dashboard')));
        window.location.href = useNext ? next : data.redirect;
      } catch (err) {
        showAlert(alertBox, err.message);
        btn.disabled = false; btn.textContent = 'Log in';
      }
    });

    // ---- forgot password popup ----
    $('forgotLink').addEventListener('click', (e) => {
      e.preventDefault();
      $('fEmail').value = $('email').value;
      hideAlert($('forgotAlert'));
      $('forgotModal').classList.add('open');
    });

    $('forgotForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const box = $('forgotAlert');
      hideAlert(box);
      try {
        const data = await Rms.api('/api/auth/forgot-password', {
          method: 'POST',
          body: { email: $('fEmail').value.trim(), phone: $('fPhone').value.trim(), new_password: $('fPass').value }
        });
        $('forgotModal').classList.remove('open');
        showAlert(alertBox, data.message, 'success');
      } catch (err) {
        showAlert(box, err.message);
      }
    });
  }

  // ============================================================
  // REGISTER PAGE
  // ============================================================
  const regForm = $('registerForm');
  if (regForm) {
    const alertBox = $('formAlert');

    $('password').addEventListener('input', () => {
      const p = $('password').value;
      let score = 0;
      if (p.length >= 8) score++;
      if (/[A-Za-z]/.test(p) && /\d/.test(p)) score++;
      if (p.length >= 12) score++;
      if (/[^A-Za-z0-9]/.test(p)) score++;
      const bar = $('strengthBar');
      const colors = ['#d94a3d', '#d94a3d', '#e0a100', '#1e9e5a', '#1e9e5a'];
      const labels = ['Too short', 'Weak', 'Okay', 'Strong', 'Very strong'];
      bar.style.width = (p ? score * 25 : 0) + '%';
      bar.style.background = colors[score];
      $('strengthText').textContent = p ? labels[score] : 'At least 8 characters with a letter and a number.';
    });

    regForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      hideAlert(alertBox);

      const body = {
        first_name: $('first_name').value.trim(),
        last_name: $('last_name').value.trim(),
        email: $('email').value.trim(),
        phone: $('phone').value.trim(),
        password: $('password').value,
        accept_terms: $('terms').checked
      };

      // quick checks in the browser (the server checks again)
      if (!/^[A-Za-z\u0600-\u06FF .'-]{2,50}$/.test(body.first_name) || !/^[A-Za-z\u0600-\u06FF .'-]{2,50}$/.test(body.last_name)) {
        return showAlert(alertBox, 'Please enter your first and last name (letters only).');
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email)) return showAlert(alertBox, 'Please enter a valid email address.');
      if (!/^(\+92|0)3\d{9}$/.test(body.phone.replace(/[\s-]/g, ''))) return showAlert(alertBox, 'Please enter a valid mobile number like 03001234567.');
      if (body.password.length < 8 || !/[A-Za-z]/.test(body.password) || !/\d/.test(body.password)) {
        return showAlert(alertBox, 'Password must be at least 8 characters with a letter and a number.');
      }
      if (body.password !== $('confirm').value) return showAlert(alertBox, 'The two passwords do not match.');
      if (!body.accept_terms) return showAlert(alertBox, 'Please accept the policies to continue.');

      const btn = $('registerBtn');
      btn.disabled = true; btn.textContent = 'Creating account…';
      try {
        await Rms.api('/api/auth/register', { method: 'POST', body });
        window.location.href = safeNext() || '/menu.html';
      } catch (err) {
        showAlert(alertBox, err.message);
        btn.disabled = false; btn.textContent = 'Create account';
      }
    });
  }
})();