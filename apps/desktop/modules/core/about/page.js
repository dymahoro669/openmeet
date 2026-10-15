document.getElementById('back').addEventListener('click', () => {
  window.native.openPage('openmeet://page/welcome');
});

// Phase 5: this module's own i18n bundle (zh-CN / en / tc).
async function renderI18n() {
  try {
    document.title = await window.native.formatString('about', 'page.title');
    document.getElementById('title').textContent = 'About';
    document.getElementById('subtitle').textContent = await window.native.formatString(
      'about',
      'about.subtitle',
    );
    document.getElementById('internal').textContent = await window.native.formatString(
      'about',
      'about.internalRoute',
    );
  } catch (e) {
    document.getElementById('subtitle').textContent = `i18n error: ${e.message}`;
  }
}

renderI18n();
window.native.onSystemThemeChanged(renderI18n);
