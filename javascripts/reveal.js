// SPDX-License-Identifier: MIT
// Quiet scroll reveal: cards, admonitions and h2 below the fold fade in and
// rise 10 px once. Elements already visible at load are left alone (no flash),
// nothing runs under prefers-reduced-motion, and without JS everything shows.
(function () {
  if (!("IntersectionObserver" in window)) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var sel = ".md-typeset .grid.cards > ul > li, .md-typeset .admonition, .md-typeset h2, .md-typeset ol.flow-steps a";
  var vh = window.innerHeight;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add("rv-in");
      io.unobserve(e.target);
    });
  }, { rootMargin: "0px 0px -8% 0px" });
  document.querySelectorAll(sel).forEach(function (el, i) {
    if (el.getBoundingClientRect().top < vh) return;
    el.classList.add("rv");
    io.observe(el);
  });
})();
