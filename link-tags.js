/* Internal links hold clean addresses; what used to follow the "?" (search filters, and which
   link was used) waits in data-vt-q and is added back as the link is pressed. Written by
   clean_internal_links.py in the generator repo. */
(function () {
  function tag(e) {
    var a = e.target && e.target.closest && e.target.closest('a[data-vt-q]');
    if (a) a.search = '?' + a.getAttribute('data-vt-q');
  }
  /* pointerdown covers right-click > open in new tab; click covers the keyboard. */
  ['pointerdown', 'mousedown', 'touchstart', 'click', 'auxclick'].forEach(function (name) {
    document.addEventListener(name, tag, { capture: true, passive: true });
  });
})();
