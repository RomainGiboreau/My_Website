// SPDX-License-Identifier: MIT
// Tool cards (home and Tools): the measured result is folded under its title, one click away.
// Without JavaScript it stays written out in full.
document.querySelectorAll('.md-typeset .tool-cards .tc-measured').forEach(function (p) {
  var head = p.querySelector('strong'), box = document.createElement('details'), title = document.createElement('summary');
  if (!head) return;
  box.className = 'tc-fold';
  title.textContent = head.textContent.replace(/\.$/, '');
  head.remove();
  p.before(box);
  box.append(title, p);
});
