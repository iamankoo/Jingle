/* Sets the theme before the first paint so the page never flashes the wrong one.
 * A separate same-origin file because the Content Security Policy forbids inline scripts.
 * Dark is the default; 'light' is used only after the person chose it (key jm-theme). */
(function () {
  var theme = 'dark';
  try {
    var saved = window.localStorage.getItem('jm-theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch {
    /* storage blocked: stay on the default */
  }
  document.documentElement.setAttribute('data-theme', theme);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#fbf4f6' : '#180f1b');
})();
