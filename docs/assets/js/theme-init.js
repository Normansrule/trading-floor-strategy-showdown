// Applies the theme before first paint (classic script, loaded from 'self' so the CSP allows it).
// Dark Luxe is the default; a saved choice of the light "Ivory" theme wins.
(function () {
  var t = 'dark';
  try {
    var saved = localStorage.getItem('ss-theme');
    if (saved === 'light' || saved === 'dark') t = saved;
  } catch (e) { /* storage blocked: use the default */ }
  document.documentElement.setAttribute('data-theme', t);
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
