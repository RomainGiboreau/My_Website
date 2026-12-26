// SPDX-License-Identifier: MIT
/* "File" and "Send to" menus in the header of the tool pages. Style: docs/stylesheets/tool.css.
   The menus are plain <details class="rgm-menu"> in the page, so they open without this script. It adds:
   - the exchange buttons that RGMX.mount() writes in #rgmx-host (Export JSON, Import JSON, then one per target page) get a line of explanation, and the "Send to" ones move to #rgmx-send;
   - a menu that would pass the right edge of the window is shifted back inside;
   - a menu closes after a choice, on a click elsewhere, with Escape, and when the other one opens. */
(function () {
  const HELP = { 'Export JSON': 'Results with their units, for the other tools of the site', 'Import JSON': 'A file exported by another tool of the site' };
  const explain = (b, t) => { if (b.querySelector('small')) return; const s = document.createElement('small'); s.textContent = t; b.appendChild(s); };
  function setup() {
    const send = document.getElementById('rgmx-send');
    document.querySelectorAll('#rgmx-host>.rgmx-b').forEach(b => {
      const h = HELP[b.textContent];
      if (h) { explain(b, h); b.removeAttribute('title'); } else if (send) { explain(b, (/^Opens .+? with/.exec(b.title) || ['Opens the tool with'])[0] + ' the values of this page'); b.removeAttribute('title'); send.appendChild(b); }
    });
    const menus = Array.from(document.querySelectorAll('details.rgm-menu'));
    const close = except => menus.forEach(m => { if (m !== except) m.open = false; });
    menus.forEach(m => {
      m.addEventListener('toggle', () => { if (!m.open) return; close(m);
        const p = m.querySelector('.rgm-pop'); p.style.left = ''; p.style.left = Math.min(0, document.documentElement.clientWidth - 8 - p.getBoundingClientRect().right) + 'px'; });
      m.addEventListener('click', e => { if (e.target.closest('.rgm-pop button')) m.open = false; });
      m.addEventListener('keydown', e => { if (e.key === 'Escape' && m.open) { m.open = false; m.querySelector('summary').focus(); } });
    });
    document.addEventListener('click', e => close(e.target.closest('details.rgm-menu')));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup); else setup();
})();
