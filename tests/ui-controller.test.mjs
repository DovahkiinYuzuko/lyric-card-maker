import test from 'node:test';
import assert from 'node:assert/strict';

import { createUiController } from '../src/ui-controller.js';

function createFakeElement(doc, id, { tagName = 'BUTTON', disabled = false, hidden = false } = {}) {
  const el = {
    id,
    tagName,
    disabled,
    hidden,
    inert: false,
    isConnected: true,
    attributes: new Map(),
    focusCalls: 0,
    ownerDocument: doc,
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    },
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    },
    removeAttribute(name) {
      this.attributes.delete(name);
    },
    focus() {
      this.focusCalls += 1;
      doc.activeElement = this;
    },
    contains(target) {
      return target === this || (this._children || []).some((child) => child.contains(target));
    },
    querySelectorAll() {
      return (this._children || []).filter((child) => !child.disabled && !child.hidden);
    },
    _children: []
  };
  return el;
}

function createFakeDocument() {
  const listeners = new Map();
  const bodyClasses = new Set();
  const doc = {
    activeElement: null,
    body: {
      classList: {
        toggle(name, force) {
          if (force) bodyClasses.add(name);
          else bodyClasses.delete(name);
        },
        contains(name) {
          return bodyClasses.has(name);
        }
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchKeydown(key, { shiftKey = false } = {}) {
      const event = {
        key,
        shiftKey,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        }
      };
      const set = listeners.get('keydown');
      if (set) {
        for (const fn of [...set]) {
          fn(event);
        }
      }
      return event;
    }
  };
  return doc;
}

function setupHelpModalFixture({ extraFocusableCount = 0 } = {}) {
  const doc = createFakeDocument();
  const pageShell = createFakeElement(doc, 'pageShell', { tagName: 'DIV' });
  const btnOpenHelpHeader = createFakeElement(doc, 'btnOpenHelpHeader');
  const btnOther = createFakeElement(doc, 'btnOther');
  const btnCloseHelp = createFakeElement(doc, 'btnCloseHelp');
  const helpModalBackdrop = createFakeElement(doc, 'helpModalBackdrop', { tagName: 'DIV', hidden: true });
  const menuRes = createFakeElement(doc, 'menuRes', { tagName: 'UL', hidden: true });
  const triggerRes = createFakeElement(doc, 'triggerRes');
  const menuFont = createFakeElement(doc, 'menuFont', { tagName: 'UL', hidden: true });
  const triggerFont = createFakeElement(doc, 'triggerFont');
  const mobileSheetBackdrop = createFakeElement(doc, 'mobileSheetBackdrop', { tagName: 'DIV', hidden: true });

  const focusables = [btnCloseHelp];
  for (let i = 0; i < extraFocusableCount; i += 1) {
    focusables.push(createFakeElement(doc, `extraControl${i}`));
  }
  helpModalBackdrop._children = focusables;

  const ui = createUiController({
    el: {
      pageShell,
      btnOpenHelpHeader,
      btnCloseHelp,
      helpModalBackdrop,
      menuRes,
      triggerRes,
      menuFont,
      triggerFont,
      mobileSheetBackdrop
    },
    getT: () => (k) => k,
    doc
  });

  return {
    doc,
    ui,
    pageShell,
    btnOpenHelpHeader,
    btnOther,
    btnCloseHelp,
    helpModalBackdrop,
    focusables
  };
}

test('openHelpModal traps Tab/Shift+Tab inside single-control modal, sets pageShell inert, and closeHelpModal restores focus', () => {
  const { doc, ui, pageShell, btnOpenHelpHeader, btnCloseHelp, helpModalBackdrop } = setupHelpModalFixture();

  btnOpenHelpHeader.focus();
  assert.equal(doc.activeElement, btnOpenHelpHeader);

  ui.openHelpModal();
  assert.equal(helpModalBackdrop.hidden, false);
  assert.equal(pageShell.inert, true);
  assert.equal(doc.body.classList.contains('is-modal-open'), true);
  assert.equal(doc.activeElement, btnCloseHelp);

  const tabEvt = doc.dispatchKeydown('Tab');
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, btnCloseHelp);

  const shiftTabEvt = doc.dispatchKeydown('Tab', { shiftKey: true });
  assert.equal(shiftTabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, btnCloseHelp);

  ui.closeHelpModal();
  assert.equal(helpModalBackdrop.hidden, true);
  assert.equal(pageShell.inert, false);
  assert.equal(doc.body.classList.contains('is-modal-open'), false);
  assert.equal(doc.activeElement, btnOpenHelpHeader);

  const afterCloseTab = doc.dispatchKeydown('Tab');
  assert.equal(afterCloseTab.defaultPrevented, false);
});

test('help modal focus trap wraps around across multiple focusable controls without blocking middle tabbing', () => {
  const { doc, ui, focusables } = setupHelpModalFixture({ extraFocusableCount: 2 });
  const [first, middle, last] = focusables;

  ui.openHelpModal();
  assert.equal(doc.activeElement, first);

  // Shift+Tab on first wraps to last
  const wrapBack = doc.dispatchKeydown('Tab', { shiftKey: true });
  assert.equal(wrapBack.defaultPrevented, true);
  assert.equal(doc.activeElement, last);

  // Tab on last wraps to first
  const wrapForward = doc.dispatchKeydown('Tab');
  assert.equal(wrapForward.defaultPrevented, true);
  assert.equal(doc.activeElement, first);

  // Tab on middle element should not be intercepted
  middle.focus();
  const middleTab = doc.dispatchKeydown('Tab');
  assert.equal(middleTab.defaultPrevented, false);
  assert.equal(doc.activeElement, middle);
});

test('closeHelpModal is a no-op when already closed and repeated openHelpModal preserves original invoker', () => {
  const { doc, ui, btnOpenHelpHeader, btnOther, btnCloseHelp } = setupHelpModalFixture();

  btnOpenHelpHeader.focus();
  ui.openHelpModal();
  assert.equal(doc.activeElement, btnCloseHelp);

  // Repeated open while already open must not overwrite stored invoker with btnCloseHelp
  ui.openHelpModal();

  ui.closeHelpModal();
  assert.equal(doc.activeElement, btnOpenHelpHeader);

  // Move focus elsewhere and invoke closeHelpModal again (e.g. Escape key when modal is closed)
  btnOther.focus();
  ui.closeHelpModal();
  assert.equal(doc.activeElement, btnOther);
});

test('openLocalFontModal traps focus, sets pageShell inert, and restores focus on close', () => {
  const doc = createFakeDocument();
  const pageShell = createFakeElement(doc, 'pageShell', { tagName: 'DIV' });
  const btnOpenLocalFonts = createFakeElement(doc, 'btnOpenLocalFonts');
  const btnCloseLocalFont = createFakeElement(doc, 'btnCloseLocalFont');
  const inputLocalFontSearch = createFakeElement(doc, 'inputLocalFontSearch', { tagName: 'INPUT' });
  const localFontCount = createFakeElement(doc, 'localFontCount', { tagName: 'SPAN' });
  const localFontList = createFakeElement(doc, 'localFontList', { tagName: 'DIV' });
  const localFontModalBackdrop = createFakeElement(doc, 'localFontModalBackdrop', { tagName: 'DIV', hidden: true });
  const menuRes = createFakeElement(doc, 'menuRes', { tagName: 'UL', hidden: true });
  const triggerRes = createFakeElement(doc, 'triggerRes');
  const menuFont = createFakeElement(doc, 'menuFont', { tagName: 'UL', hidden: true });
  const triggerFont = createFakeElement(doc, 'triggerFont');
  const mobileSheetBackdrop = createFakeElement(doc, 'mobileSheetBackdrop', { tagName: 'DIV', hidden: true });

  localFontModalBackdrop._children = [btnCloseLocalFont, inputLocalFontSearch];

  const ui = createUiController({
    el: {
      pageShell,
      btnOpenLocalFonts,
      btnCloseLocalFont,
      inputLocalFontSearch,
      localFontCount,
      localFontList,
      localFontModalBackdrop,
      menuRes,
      triggerRes,
      menuFont,
      triggerFont,
      mobileSheetBackdrop
    },
    getT: () => (k) => k,
    doc
  });

  btnOpenLocalFonts.focus();
  ui.openLocalFontModal([{ family: 'Noto Sans JP', fullName: 'Noto Sans JP' }]);
  assert.equal(ui.isLocalFontModalOpen(), true);
  assert.equal(localFontModalBackdrop.hidden, false);
  assert.equal(pageShell.inert, true);
  assert.equal(doc.activeElement, inputLocalFontSearch);

  // Tab on last focusable wraps to first
  const wrapForward = doc.dispatchKeydown('Tab');
  assert.equal(wrapForward.defaultPrevented, true);
  assert.equal(doc.activeElement, btnCloseLocalFont);

  // Shift+Tab on first wraps back to last
  const wrapBack = doc.dispatchKeydown('Tab', { shiftKey: true });
  assert.equal(wrapBack.defaultPrevented, true);
  assert.equal(doc.activeElement, inputLocalFontSearch);

  ui.closeLocalFontModal();
  assert.equal(ui.isLocalFontModalOpen(), false);
  assert.equal(localFontModalBackdrop.hidden, true);
  assert.equal(pageShell.inert, false);
  assert.equal(doc.activeElement, btnOpenLocalFonts);
});

test('issue-10: updateCueHighlight scrolls only cueList.scrollTop and never invokes scrollIntoView', () => {
  const doc = createFakeDocument();
  const makeCueItem = (idx, top, height) => {
    const classes = new Set();
    return {
      dataset: { cueIndex: String(idx) },
      offsetTop: top,
      offsetHeight: height,
      classList: {
        toggle(name, force) {
          if (force) classes.add(name);
          else classes.delete(name);
        },
        contains(name) {
          return classes.has(name);
        }
      },
      scrollIntoView() {
        throw new Error('scrollIntoView must not be called because it scrolls the outer page');
      }
    };
  };

  const items = [
    makeCueItem(0, 0, 40),
    makeCueItem(1, 40, 40),
    makeCueItem(2, 80, 40),
    makeCueItem(3, 120, 40),
    makeCueItem(4, 160, 40)
  ];

  const cueList = {
    scrollTop: 0,
    clientHeight: 100,
    querySelectorAll() {
      return items;
    }
  };

  const ui = createUiController({
    el: { cueList },
    getT: () => (k) => k,
    doc
  });

  // Active item 4 (top=160, bottom=200) is below viewport (0..100) -> scrollTop becomes 100
  ui.updateCueHighlight(4, true);
  assert.equal(items[4].classList.contains('is-active'), true);
  assert.equal(cueList.scrollTop, 100);

  // Active item 0 (top=0, bottom=40) is above viewport (100..200) -> scrollTop becomes 0
  ui.updateCueHighlight(0, true);
  assert.equal(items[0].classList.contains('is-active'), true);
  assert.equal(cueList.scrollTop, 0);

  // When paused (isPlaying=false), scrollTop is untouched
  cueList.scrollTop = 20;
  ui.updateCueHighlight(4, false);
  assert.equal(cueList.scrollTop, 20);
});

test('issue-11: setExportLock locks and unlocks all 3 video export buttons together', () => {
  const doc = createFakeDocument();
  const btnExportMovAlpha = createFakeElement(doc, 'btnExportMovAlpha');
  const btnExportWebmAlpha = createFakeElement(doc, 'btnExportWebmAlpha');
  const btnExportMp4Black = createFakeElement(doc, 'btnExportMp4Black');
  const menuRes = createFakeElement(doc, 'menuRes', { tagName: 'UL', hidden: true });
  const triggerRes = createFakeElement(doc, 'triggerRes');
  const menuFont = createFakeElement(doc, 'menuFont', { tagName: 'UL', hidden: true });
  const triggerFont = createFakeElement(doc, 'triggerFont');
  const mobileSheetBackdrop = createFakeElement(doc, 'mobileSheetBackdrop', { tagName: 'DIV', hidden: true });
  const cueList = { querySelectorAll: () => [] };

  const ui = createUiController({
    el: {
      btnExportMovAlpha,
      btnExportWebmAlpha,
      btnExportMp4Black,
      menuRes,
      triggerRes,
      menuFont,
      triggerFont,
      mobileSheetBackdrop,
      cueList
    },
    getT: () => (k) => k,
    doc
  });

  ui.setExportLock(true);
  assert.equal(btnExportMovAlpha.disabled, true);
  assert.equal(btnExportWebmAlpha.disabled, true);
  assert.equal(btnExportMp4Black.disabled, true);

  ui.setExportLock(false);
  assert.equal(btnExportMovAlpha.disabled, false);
  assert.equal(btnExportWebmAlpha.disabled, false);
  assert.equal(btnExportMp4Black.disabled, false);
});
