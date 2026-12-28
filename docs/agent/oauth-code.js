'use strict';
(function () {
  const params = new URLSearchParams(location.search);
  const code = params.get('code') || '';
  const error = params.get('error') || '';
  const $ = id => document.getElementById(id);
  if (error) { $('intro').textContent = 'האישור בוטל.'; $('status').textContent = ''; return; }
  if (!/^[0-9a-f]{64}$/.test(code)) { $('intro').textContent = 'לא התקבל קוד מהשרת.'; return; }
  $('intro').textContent = 'הקוד מוכן.';
  $('code').textContent = code;
  $('code-box').hidden = false;
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code); $('status').textContent = 'הקוד הועתק.'; }
    catch { $('status').textContent = 'אפשר לסמן את הקוד ידנית.'; }
  });
})();
