// Applies a saved theme choice before first paint (classic script, loaded from 'self' so the CSP allows it).
(function () {
  try {
    var t = localStorage.getItem('ss-theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked: follow the system setting */ }
})();
// Motion: hide intro blocks until motion.js animates them in. Never for reduced motion, and never for more than 1.5 s.
(function () {
  try {
    if (window.matchMedia && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      var root = document.documentElement;
      root.classList.add('motion-pending');
      setTimeout(function () { root.classList.remove('motion-pending'); }, 1500);
    }
  } catch (e) { /* no motion */ }
})();
