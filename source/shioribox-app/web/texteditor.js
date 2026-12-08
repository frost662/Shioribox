/* A small text editor for guide walkthroughs: undo/redo, find & replace, go to line, line numbers, word wrap,
   zoom, save (to a separate edited copy), save as a new guide, download, revert to the original.
   GuideEditor.mount(host, options) fills `host` and returns { destroy, isDirty, isEditing }.
   options: name, text, edited, draft, fontSize, onFont(px), onSave(text), onSaveCopy(text), onRevert(),
            loadOriginal(), onDraft(text|null), confirm(title, msg, okLabel), prompt(title, label, value), toast(msg, kind) */
(function () {
  'use strict';
  const MAX_HISTORY = 3000, MAX_HISTORY_CHARS = 20e6, MERGE_MS = 1000;

  function patchOf(a, b) { // the smallest edit that turns a into b: replace `del` at `at` with `ins`
    const m = Math.min(a.length, b.length);
    let p = 0; while (p < m && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    let s = 0; while (s < m - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
    return { at: p, del: a.slice(p, a.length - s), ins: b.slice(p, b.length - s) };
  }
  const countLines = v => { let n = 1, i = -1; while ((i = v.indexOf('\n', i + 1)) !== -1) n++; return n; };
  const num = n => n.toLocaleString();
  const TPL = `
<div class="ge">
  <div class="ge-bar">
    <b class="ge-name"></b><span class="ge-dirty" hidden title="Unsaved changes">●</span><span class="ge-badge" hidden>edited</span>
    <span class="ge-grow"></span>
    <span class="ge-zoom"><button class="btn sm" data-ge="font" data-d="-1" aria-label="Zoom out">A−</button><span class="zpct" id="zpct">100%</span><button class="btn sm" data-ge="font" data-d="1" aria-label="Zoom in">A+</button><button class="btn sm" data-ge="font" data-d="0">Reset</button></span>
  </div>
  <div class="ge-bar ge-tools">
    <button class="btn sm ge-edit-only" data-ge="undo" title="Undo (Ctrl+Z)">↶ Undo</button>
    <button class="btn sm ge-edit-only" data-ge="redo" title="Redo (Ctrl+Y)">↷ Redo</button>
    <button class="btn sm" data-ge="find" title="Find (Ctrl+F) · Replace (Ctrl+H)">🔍 Find</button>
    <button class="btn sm" data-ge="goto" title="Go to line (Ctrl+G)">Go to line</button>
    <label class="ge-chk" title="Wrap long lines"><input type="checkbox" data-ge="wrap" checked> Wrap</label>
    <label class="ge-chk" title="Show line numbers (turns wrapping off)"><input type="checkbox" data-ge="lines"> Line numbers</label>
    <span class="ge-grow"></span>
    <label class="ge-chk ge-edit-only" title="Save automatically a moment after you stop typing"><input type="checkbox" data-ge="auto" checked> Autosave</label>
    <button class="btn sm primary ge-edit-only" data-ge="save" title="Save (Ctrl+S). Your original file is kept.">💾 Save</button>
    <button class="btn sm ge-edit-only" data-ge="copy" title="Keep this as a separate new guide">Save as copy</button>
    <button class="btn sm" data-ge="dl" title="Download the text as a .txt file">Download</button>
    <button class="btn sm ge-has-orig" data-ge="orig" title="Look at the original imported file">View original</button>
    <button class="btn sm ge-has-orig ge-edit-only" data-ge="revert" title="Throw away your edits and go back to the original">Revert to original</button>
  </div>
  <div class="ge-note" hidden></div>
  <div class="ge-find" hidden>
    <div class="ge-frow">
      <input class="ge-fi" placeholder="Find" aria-label="Find" spellcheck="false">
      <button class="btn sm" data-ge="prev" title="Previous (Shift+F3)">↑</button><button class="btn sm" data-ge="next" title="Next (F3)">↓</button>
      <label class="ge-chk" title="Match case"><input type="checkbox" data-opt="case"> Aa</label>
      <label class="ge-chk" title="Whole word"><input type="checkbox" data-opt="word"> Word</label>
      <label class="ge-chk" title="Regular expression"><input type="checkbox" data-opt="regex"> .*</label>
      <span class="ge-count tiny muted"></span><span class="ge-grow"></span>
      <button class="btn sm" data-ge="fclose" aria-label="Close find">✕</button>
    </div>
    <div class="ge-frow ge-edit-only"><input class="ge-ri" placeholder="Replace with" aria-label="Replace with" spellcheck="false"><button class="btn sm" data-ge="repl">Replace</button><button class="btn sm" data-ge="replall">Replace all</button></div>
  </div>
  <div class="ge-goto" hidden>Line <input type="number" min="1" class="ge-gi" aria-label="Line number" style="width:100px"> <button class="btn sm" data-ge="gogo">Go</button> <button class="btn sm" data-ge="gclose" aria-label="Close">✕</button> <span class="tiny muted ge-gmax"></span></div>
  <div class="ge-body"><div class="ge-gut" hidden aria-hidden="true"></div><textarea class="gtext ge-ta" id="gtext" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea></div>
  <div class="ge-status tiny muted"></div>
  <div class="tiny muted ge-help">Ctrl+S save · Ctrl+Z / Ctrl+Y undo / redo · Ctrl+F find · Ctrl+H replace · Ctrl+G go to line · Ctrl + mouse wheel zoom</div>
</div>`;

  function mount(host, o) {
    host.innerHTML = TPL;
    const $ = s => host.querySelector(s);
    const root = $('.ge'), ta = $('.ge-ta'), gut = $('.ge-gut'), statusEl = $('.ge-status'), note = $('.ge-note');
    const findBox = $('.ge-find'), fi = $('.ge-fi'), ri = $('.ge-ri'), countEl = $('.ge-count'), gotoBox = $('.ge-goto'), gi = $('.ge-gi');
    const st = { saved: o.text, edited: !!o.edited, editing: true, showOrig: false, work: '', origText: null, undo: [], redo: [], chars: 0, prev: o.text, draftTimer: 0, statTimer: 0, dead: false, fs: o.fontSize || 14 };
    const opt = { case: false, word: false, regex: false };

    $('.ge-name').textContent = o.name;
    ta.value = o.text;
    ta.style.fontSize = gut.style.fontSize = st.fs + 'px';
    $('#zpct').textContent = Math.round(st.fs / 14 * 100) + '%';

    const dirty = () => !st.showOrig && ta.value !== st.saved;
    const msg = (t, kind) => o.toast && o.toast(t, kind);

    /* ---------- mode / buttons ---------- */
    function sync() {
      root.classList.toggle('ge-editing', st.editing && !st.showOrig);
      root.classList.toggle('ge-orig', st.showOrig);
      root.classList.toggle('ge-hasorig', st.edited);
      $('.ge-badge').hidden = !st.edited;
      $('.ge-dirty').hidden = !dirty();
      const ub = host.querySelector('[data-ge=undo]'), rb = host.querySelector('[data-ge=redo]');
      ub.disabled = !st.undo.length; rb.disabled = !st.redo.length;
      host.querySelector('[data-ge=orig]').textContent = st.showOrig ? 'Back to my text' : 'View original';
      ta.readOnly = !(st.editing && !st.showOrig);
      stats();
    }
    function setNote(t) { note.hidden = !t; note.textContent = t || ''; }

    /* ---------- history (undo / redo) ---------- */
    function pushPatch(p, coalesce) {
      if (!p.del && !p.ins) return;
      const now = Date.now(), last = st.undo[st.undo.length - 1];
      st.redo.length = 0;
      if (coalesce && last && now - last.t < MERGE_MS) {
        if (!last.del && !p.del && p.at === last.at + last.ins.length && !/\n/.test(p.ins)) { last.ins += p.ins; last.t = now; st.chars += p.ins.length; return; } // typing
        if (!last.ins && !p.ins && p.at + p.del.length === last.at) { last.at = p.at; last.del = p.del + last.del; last.t = now; st.chars += p.del.length; return; } // backspace
        if (!last.ins && !p.ins && p.at === last.at) { last.del += p.del; last.t = now; st.chars += p.del.length; return; } // delete key
      }
      st.undo.push({ at: p.at, del: p.del, ins: p.ins, t: now });
      st.chars += p.del.length + p.ins.length;
      while (st.undo.length > MAX_HISTORY || st.chars > MAX_HISTORY_CHARS) { const d = st.undo.shift(); st.chars -= d.del.length + d.ins.length; }
    }
    // called after the text changed in any way: remembers the change so it can be undone
    function record(coalesce) {
      const cur = ta.value;
      if (cur === st.prev) return;
      pushPatch(patchOf(st.prev, cur), coalesce);
      st.prev = cur;
      changed();
    }
    function changed() { sync(); draftSoon(); lineNumbers(); if (findBox.hidden === false) countSoon(); }
    function applyUndoRedo(from, to, undo) {
      const e = from.pop(); if (!e) return;
      const top = ta.scrollTop, v = ta.value;
      const nv = undo ? v.slice(0, e.at) + e.del + v.slice(e.at + e.ins.length) : v.slice(0, e.at) + e.ins + v.slice(e.at + e.del.length);
      ta.value = nv; st.prev = nv; to.push(e);
      const caret = e.at + (undo ? e.del.length : e.ins.length);
      ta.setSelectionRange(caret, caret); ta.scrollTop = top; reveal(caret, caret, true);
      changed();
    }
    const undo = () => { if (st.editing && !st.showOrig) applyUndoRedo(st.undo, st.redo, true); };
    const redo = () => { if (st.editing && !st.showOrig) applyUndoRedo(st.redo, st.undo, false); };
    // replaces text programmatically (still undoable)
    function edit(at, delLen, ins, selA, selB) {
      ta.setRangeText(ins, at, at + delLen, 'end');
      if (selA != null) ta.setSelectionRange(selA, selB);
      record(false);
    }
    ta.addEventListener('beforeinput', e => {
      if (e.inputType === 'historyUndo') { e.preventDefault(); undo(); }
      else if (e.inputType === 'historyRedo') { e.preventDefault(); redo(); }
    });
    ta.addEventListener('input', () => record(true));

    /* ---------- line numbers, wrap, zoom ---------- */
    let lnRaf = 0;
    function lineNumbers() {
      if (gut.hidden) return;
      cancelAnimationFrame(lnRaf);
      lnRaf = requestAnimationFrame(() => {
        const n = countLines(ta.value);
        if (gut._n !== n) { gut._n = n; let s = ''; for (let i = 1; i <= n; i++) s += (i > 1 ? '\n' : '') + i; gut.textContent = s; gut.style.minWidth = (String(n).length + 2) + 'ch'; }
        const sb = ta.offsetHeight - ta.clientHeight;
        gut.style.maxHeight = Math.max(0, ta.clientHeight - 28) + 'px'; gut.style.paddingBottom = (14 + sb) + 'px';
        gut.scrollTop = ta.scrollTop;
      });
    }
    ta.addEventListener('scroll', () => { gut.scrollTop = ta.scrollTop; });
    function applyWrap() {
      const showNums = host.querySelector('[data-ge=lines]').checked, wrap = host.querySelector('[data-ge=wrap]').checked && !showNums;
      ta.setAttribute('wrap', wrap ? 'soft' : 'off'); ta.style.whiteSpace = wrap ? 'pre-wrap' : 'pre';
      gut.hidden = !showNums; gut._n = 0; lineNumbers();
    }
    function setFont(px) {
      st.fs = Math.min(48, Math.max(9, Math.round(px)));
      ta.style.fontSize = gut.style.fontSize = st.fs + 'px';
      $('#zpct').textContent = Math.round(st.fs / 14 * 100) + '%';
      o.onFont && o.onFont(st.fs); lineNumbers();
    }
    const zoom = d => setFont(d === 0 ? 14 : st.fs * (d > 0 ? 1.15 : 1 / 1.15));
    ta.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1); }, { passive: false });

    /* ---------- cursor / status ---------- */
    function stats() {
      clearTimeout(st.statTimer);
      st.statTimer = setTimeout(() => {
        if (st.dead) return;
        const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
        const line = countLines(v.slice(0, a)), col = a - v.lastIndexOf('\n', a - 1);
        const words = (v.match(/\S+/g) || []).length;
        statusEl.textContent = `Ln ${num(line)}, Col ${num(col)}${b > a ? ` (${num(b - a)} selected)` : ''} · ${num(countLines(v))} lines · ${num(words)} words · ${num(v.length)} characters · ` +
          (st.showOrig ? 'Original file (read-only)' : dirty() ? 'Unsaved changes' : st.edited ? 'Saved — your original is kept' : 'No changes yet');
      }, 90);
    }
    ['keyup', 'mouseup', 'focus'].forEach(ev => ta.addEventListener(ev, stats));
    const onSel = () => { if (st.dead) return document.removeEventListener('selectionchange', onSel); if (document.activeElement === ta) stats(); };
    document.addEventListener('selectionchange', onSel);

    // brings a range into view and selects it (the text box has to be focused for the selection to show)
    function reveal(a, b, quiet) {
      if (!quiet) { ta.blur(); }
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(a, b);
      const v = ta.value, lh = parseFloat(getComputedStyle(ta).lineHeight) || st.fs * 1.55, pad = parseFloat(getComputedStyle(ta).paddingTop) || 0;
      let line;
      if (ta.getAttribute('wrap') === 'off') line = countLines(v.slice(0, a)) - 1;
      else { // wrapped text: measure the text before the match in a hidden copy of the box
        const m = document.createElement('div'), cs = getComputedStyle(ta);
        m.style.cssText = `position:absolute;visibility:hidden;left:-9999px;top:0;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;box-sizing:border-box;width:${ta.clientWidth}px;padding:${cs.padding};font:${cs.font};line-height:${cs.lineHeight};tab-size:${cs.tabSize}`;
        m.textContent = v.slice(0, a) + '​'; document.body.appendChild(m);
        line = Math.max(0, Math.round((m.offsetHeight - 2 * pad) / lh) - 1); m.remove();
      }
      const y = pad + line * lh, h = ta.clientHeight;
      if (y < ta.scrollTop + lh || y > ta.scrollTop + h - 2 * lh) ta.scrollTop = Math.max(0, y - h / 2);
      stats();
    }

    /* ---------- find & replace ---------- */
    function build() {
      const q = fi.value; if (!q) return null;
      let src = opt.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (opt.word) src = '\\b(?:' + src + ')\\b';
      try { return new RegExp(src, 'gm' + (opt.case ? '' : 'i')); } catch { return 'bad'; }
    }
    function matchAt(re, from) {
      re.lastIndex = from; let m = re.exec(ta.value);
      while (m && m[0] === '' && re.lastIndex < ta.value.length) { re.lastIndex++; m = re.exec(ta.value); }
      return m && m[0] !== '' ? m : null;
    }
    function find(back) {
      const re = build();
      if (re === 'bad') { countEl.textContent = 'Invalid pattern'; return false; }
      if (!re) { countEl.textContent = ''; return false; }
      const v = ta.value; let hit = null;
      if (!back) hit = matchAt(re, ta.selectionEnd) || matchAt(re, 0);
      else {
        const limit = ta.selectionStart; let m, last = null, any = null; re.lastIndex = 0;
        while ((m = re.exec(v))) { if (m[0] === '') { re.lastIndex++; continue; } any = m; if (m.index < limit) last = m; else break; }
        hit = last || any;
      }
      if (!hit) { countEl.textContent = 'No matches'; return false; }
      reveal(hit.index, hit.index + hit[0].length);
      countSoon(hit.index);
      return true;
    }
    let cTimer = 0;
    function countSoon(at) {
      clearTimeout(cTimer);
      cTimer = setTimeout(() => {
        const re = build();
        if (re === 'bad') { countEl.textContent = 'Invalid pattern'; return; }
        if (!re) { countEl.textContent = ''; return; }
        let n = 0, cur = 0, m; const v = ta.value, sel = at != null ? at : ta.selectionStart; re.lastIndex = 0;
        while ((m = re.exec(v)) && n < 100000) { if (m[0] === '') { re.lastIndex++; continue; } n++; if (m.index <= sel) cur = n; }
        countEl.textContent = n ? `${cur && at != null ? cur + ' of ' : ''}${num(n)}${n >= 100000 ? '+' : ''} match${n === 1 ? '' : 'es'}` : 'No matches';
      }, 120);
    }
    function replaceOne() {
      if (!st.editing || st.showOrig) return;
      const re = build(); if (!re || re === 'bad') return;
      const a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
      const m = sel ? matchAt(new RegExp(re.source, re.flags.replace('g', '')), 0) : null; // is the selection a match?
      if (m && m.index === 0 && m[0].length === sel.length) {
        const rep = opt.regex ? sel.replace(new RegExp(re.source, re.flags.replace('g', '')), ri.value) : ri.value;
        edit(a, sel.length, rep, a + rep.length, a + rep.length);
      }
      find(false);
    }
    function replaceAll() {
      if (!st.editing || st.showOrig) return;
      const re = build(); if (!re || re === 'bad') return;
      const v = ta.value; let n = 0;
      const nv = v.replace(re, (...a) => { if (a[0] === '') return a[0]; n++; return opt.regex ? a[0].replace(new RegExp(re.source, re.flags.replace('g', '')), ri.value) : ri.value; });
      if (!n) { countEl.textContent = 'No matches'; return; }
      const top = ta.scrollTop; ta.value = nv; ta.scrollTop = top; record(false);
      countEl.textContent = `Replaced ${num(n)}`; msg(`Replaced ${num(n)} match${n === 1 ? '' : 'es'}`, 'ok');
    }
    function openFind(withReplace) {
      goBox(false); findBox.hidden = false;
      const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      if (sel && !/\n/.test(sel) && sel.length < 200) fi.value = sel;
      (withReplace && st.editing ? ri : fi).focus(); fi.select && !withReplace && fi.select();
      countSoon();
    }
    const closeFind = () => { findBox.hidden = true; ta.focus({ preventScroll: true }); };
    function goBox(show) {
      gotoBox.hidden = !show;
      if (show) { findBox.hidden = true; const n = countLines(ta.value); $('.ge-gmax').textContent = `(1–${num(n)})`; gi.max = n; gi.value = countLines(ta.value.slice(0, ta.selectionStart)); gi.focus(); gi.select(); }
    }
    function goLine() {
      const n = Math.max(1, Math.min(countLines(ta.value), parseInt(gi.value, 10) || 1)), v = ta.value;
      let pos = 0; for (let i = 1; i < n; i++) pos = v.indexOf('\n', pos) + 1;
      gotoBox.hidden = true; reveal(pos, pos);
    }
    fi.addEventListener('input', () => { countSoon(); });
    fi.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); } });
    ri.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); replaceOne(); } });
    gi.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); goLine(); } });
    host.querySelectorAll('[data-opt]').forEach(c => c.addEventListener('change', () => { opt[c.dataset.opt] = c.checked; countSoon(); }));

    /* ---------- save / revert / download ---------- */
    let draftKeep = null;
    function draftSoon() {
      clearTimeout(st.draftTimer);
      st.draftTimer = setTimeout(flushDraft, 900);
      clearTimeout(st.autoTimer);
      if (host.querySelector('[data-ge=auto]').checked && dirty()) st.autoTimer = setTimeout(() => save(true), 1500);
    }
    function flushDraft() {
      clearTimeout(st.draftTimer);
      if (!o.onDraft || st.showOrig) return;
      const d = dirty() ? ta.value : null;
      if (d !== draftKeep) { draftKeep = d; try { o.onDraft(d); } catch { } }
    }
    let busy = false;
    const run = async f => { if (busy) return; busy = true; try { await f(); } catch (e) { msg(e.message || String(e), 'err'); } finally { busy = false; } };
    const save = quiet => run(async () => {
      if (!st.editing || st.showOrig || !dirty()) return;
      const v = ta.value;
      await o.onSave(v);
      st.saved = v; st.edited = true; setNote(''); flushDraft(); sync(); if (quiet !== true) msg('Saved. Your original file is unchanged.', 'ok');
      if (dirty()) draftSoon();
    });
    const saveCopy = () => run(async () => {
      const name = o.prompt ? await o.prompt('Save as a new guide', 'File name', o.copyName || 'guide (edited).txt') : o.copyName;
      if (!name) return;
      await o.onSaveCopy(ta.value, name);
      msg('Saved as a new guide', 'ok');
    });
    function download() {
      const blob = new Blob([ta.value], { type: 'text/plain;charset=utf-8' }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = (o.downloadName || 'guide.txt'); document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    const revert = () => run(async () => {
      if (!st.edited) return;
      if (o.confirm && !(await o.confirm('Revert to the original?', 'Your edited version is discarded and the original text comes back. You can still undo this with Ctrl+Z until you save.', 'Revert'))) return;
      const orig = await getOriginal();
      await o.onRevert();
      ta.value = orig; record(false); st.saved = orig; st.edited = false; setNote(''); flushDraft(); sync();
      msg('Back to the original text', 'ok');
    });
    async function getOriginal() { if (st.origText == null) st.origText = await o.loadOriginal(); return st.origText; }
    const toggleOrig = () => run(async () => {
      if (!st.edited && !st.showOrig) return;
      if (!st.showOrig) {
        const orig = await getOriginal();
        st.work = ta.value; st.workSel = [ta.selectionStart, ta.selectionEnd, ta.scrollTop]; st.showOrig = true; ta.value = orig; ta.scrollTop = 0;
        setNote('You are looking at the original imported file. It can’t be changed here — your edited version is kept.');
      } else {
        st.showOrig = false; ta.value = st.work; ta.setSelectionRange(st.workSel[0], st.workSel[1]); ta.scrollTop = st.workSel[2]; setNote('');
      }
      gut._n = 0; sync(); lineNumbers();
    });
    function startEditing() { st.editing = true; sync(); ta.focus(); }

    /* ---------- keyboard ---------- */
    function indent(outdent) {
      const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
      const ls = v.lastIndexOf('\n', a - 1) + 1; let le = v.indexOf('\n', b > a && v[b - 1] === '\n' ? b - 1 : b); if (le === -1) le = v.length;
      const block = v.slice(ls, le), lines = block.split('\n');
      const out = lines.map(l => outdent ? l.replace(/^(\t| {1,4})/, '') : '\t' + l).join('\n');
      if (out === block) return;
      ta.setRangeText(out, ls, le, 'select'); ta.setSelectionRange(ls, ls + out.length); record(false);
    }
    host.addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), inTa = e.target === ta;
      if (mod && !e.altKey) {
        if (k === 's') { e.preventDefault(); save(false); return; }
        if (k === 'f') { e.preventDefault(); openFind(false); return; }
        if (k === 'h') { e.preventDefault(); openFind(true); return; }
        if (k === 'g') { e.preventDefault(); goBox(true); return; }
        if (inTa && st.editing && !st.showOrig) {
          if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
          if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return; }
        }
        if (inTa && !mod) return;
        if (k === '=' || k === '+') { e.preventDefault(); zoom(1); } else if (k === '-') { e.preventDefault(); zoom(-1); } else if (k === '0') { e.preventDefault(); zoom(0); }
        return;
      }
      if (e.key === 'F3') { e.preventDefault(); find(e.shiftKey); return; }
      if (e.key === 'Escape') {
        if (!findBox.hidden) { e.preventDefault(); e.stopPropagation(); closeFind(); return; }
        if (!gotoBox.hidden) { e.preventDefault(); e.stopPropagation(); gotoBox.hidden = true; ta.focus({ preventScroll: true }); return; }
        if (inTa && !ta.readOnly) { e.preventDefault(); e.stopPropagation(); ta.blur(); (host.querySelector('[data-ge=save]') || ta).focus(); return; }
        return;
      }
      if (inTa && !ta.readOnly && e.key === 'Tab') {
        e.preventDefault();
        const a = ta.selectionStart, b = ta.selectionEnd, multi = ta.value.slice(a, b).includes('\n');
        if (multi || e.shiftKey) indent(e.shiftKey); else edit(a, b - a, '\t', a + 1, a + 1);
      }
    });
    // plain keys typed in the text box (not shortcuts) must not trigger the dialog's own zoom keys
    host.addEventListener('keydown', e => { if (e.target === ta && !ta.readOnly && !e.ctrlKey && !e.metaKey) e.stopPropagation(); });

    /* ---------- toolbar clicks ---------- */
    host.addEventListener('click', e => {
      const b = e.target.closest('[data-ge]'); if (!b || b.tagName === 'INPUT') return;
      const k = b.dataset.ge;
      if (k === 'edit') startEditing();
      else if (k === 'done') { st.editing = false; sync(); }
      else if (k === 'undo') { undo(); ta.focus({ preventScroll: true }); }
      else if (k === 'redo') { redo(); ta.focus({ preventScroll: true }); }
      else if (k === 'find') openFind(false);
      else if (k === 'goto') goBox(true);
      else if (k === 'gogo') goLine();
      else if (k === 'gclose') { gotoBox.hidden = true; }
      else if (k === 'next') find(false);
      else if (k === 'prev') find(true);
      else if (k === 'fclose') closeFind();
      else if (k === 'repl') replaceOne();
      else if (k === 'replall') replaceAll();
      else if (k === 'save') save(false);
      else if (k === 'copy') saveCopy();
      else if (k === 'dl') download();
      else if (k === 'revert') revert();
      else if (k === 'orig') toggleOrig();
      else if (k === 'font') zoom(+b.dataset.d);
    });
    host.addEventListener('change', e => { if (e.target.matches('[data-ge=wrap],[data-ge=lines]')) applyWrap(); });

    /* ---------- start ---------- */
    if (o.draft != null && o.draft !== o.text) {
      ta.value = o.draft; st.prev = o.text; st.editing = true;
      record(false); // the draft becomes one undo step, so Ctrl+Z goes back to the saved text
      setNote('Your unsaved changes from last time were restored. Save them, or Revert to start over.');
    }
    sync(); lineNumbers();
    const dlgEl = host.closest('dialog');
    const onClose = () => flushDraft();
    dlgEl && dlgEl.addEventListener('close', onClose, { once: true });

    return {
      isDirty: dirty,
      isEditing: () => st.editing && !st.dead,
      destroy() { clearTimeout(st.autoTimer); if (dirty() && host.querySelector('[data-ge=auto]').checked) save(true); flushDraft(); st.dead = true; clearTimeout(st.statTimer); clearTimeout(cTimer); cancelAnimationFrame(lnRaf); document.removeEventListener('selectionchange', onSel); dlgEl && dlgEl.removeEventListener('close', onClose); },
    };
  }
  window.GuideEditor = { mount };
})();
