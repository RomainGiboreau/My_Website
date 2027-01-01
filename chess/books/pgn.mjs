// SPDX-License-Identifier: MIT
// PGN reader that keeps the whole tree (variations and comments), which chess.js loadPgn() does not.
// chess.js is only used to play the moves. No DOM: used by index.html and by scripts/chess_books_test.mjs.

export function splitGames(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n(?=\[Event )/).filter(s => s.trim());
}

export function headers(game) {
  const h = {};
  for (const m of game.matchAll(/^\[(\w+) "((?:\\.|[^"\\])*)"\]\s*$/gm)) h[m[1]] = m[2].replace(/\\(.)/g, '$1');
  return h;
}

const NAG = { 1: '!', 2: '?', 3: '!!', 4: '??', 5: '!?', 6: '?!', 7: '□', 10: '=', 13: '∞', 14: '⩲', 15: '⩱', 16: '±', 17: '∓', 18: '+−', 19: '−+',
  22: '⨀', 32: '⟳', 36: '→', 40: '↑', 132: '⇆', 140: '△', 142: '⌓', 146: 'N' };
const TOKEN = /\{([^}]*)\}|;[^\n]*|(\()|(\))|\$(\d+)|(?:1-0|0-1|1\/2-1\/2|\*)(?=\s|$)|\d+\s*\.+|([^\s(){};$]+)/g;

// Returns { root, errors }. A node is { san, fen, from, to, before: [comments], after: [comments], nags, children: [] };
// children[0] is the main continuation, the others are variations.
export function parseTree(game, Chess) {
  const h = headers(game);
  const chess = new Chess();
  if (h.FEN) chess.load(h.FEN, { skipValidation: true });   // study positions may have no king, or a check that "cannot happen"
  const root = { fen: chess.fen(), san: null, before: [], after: [], nags: '', children: [], parent: null };
  const body = game.replace(/^\[.*\]\s*$/gm, '');
  let node = root, fresh = true, pending = [], errors = 0;
  const stack = [];
  for (const [, comment, open, close, nag, word] of body.matchAll(TOKEN)) {
    if (open) {
      stack.push(node); node = node.parent || node; fresh = true;   // a variation replaces the last move
    } else if (close) {
      node = stack.pop() || root; fresh = false;
    } else if (comment !== undefined) {
      const text = comment.replace(/\[%[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      if (text) (fresh ? pending : node.after).push(text);
    } else if (nag) {
      if (node !== root) node.nags += NAG[nag] ? (+nag > 9 ? ' ' : '') + NAG[nag] : '';
    } else if (word) {
      let san = word.replace(/[\u2060\u200B]/g, '').replace(/^0-0-0/, 'O-O-O').replace(/^0-0/, 'O-O').replace(/^Z0$/, '--');
      const suffix = (san.match(/[!?\u2212\u2013*]+$/) || [''])[0];
      san = san.slice(0, san.length - suffix.length);
      if (!/^(--|O-O|[KQRBNa-h])/.test(san)) continue;   // stray punctuation
      let move = null, from = node;
      // Book converters often give several alternatives in one line ("1.Rxf7 and 1.Ra8+"): a move that cannot be
      // played here is tried at the earlier positions, and becomes a variation of the one that accepts it.
      // Tried in turn: here, after the move this variation comments ("( After 1...Ng8 ...)"), then further back.
      const places = [node, stack[stack.length - 1]];
      for (let at = node.parent; at; at = at.parent) places.push(at);
      for (const at of places) {
        if (!at || at.bad) continue;
        try { chess.load(at.fen, { skipValidation: true }); move = chess.move(san, { strict: false }); from = at; break; } catch { /* illegal */ }
      }
      if (!move) {   // no position accepts it (source typo): keep it as text, nothing of the book is dropped
        errors++; (fresh ? pending : node.after).push(san + suffix); continue;
      }
      node = from;
      const child = { san: move.san, fen: chess.fen(), from: move.from, to: move.to, before: pending, after: [], nags: suffix, children: [], parent: node };
      pending = []; node.children.push(child); node = child; fresh = false;
    }
  }
  root.after.push(...pending);
  return { root, errors };
}
