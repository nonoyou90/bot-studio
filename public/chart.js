/* The line chart's tooltip: a dark pill that follows the pointer along the
   line, showing the day and the number for the point under it. */
(function () {
  function bind(root) {
    var tip = root.querySelector('.chart-tip');
    if (!tip) return;
    var points;
    try { points = JSON.parse(root.getAttribute('data-points') || '[]'); } catch (err) { points = []; }
    root.querySelectorAll('.chart-hit').forEach(function (hit) {
      hit.addEventListener('mouseenter', function () {
        var index = Number(hit.getAttribute('data-i'));
        var point = points[index];
        if (!point) return;
        var box = root.getBoundingClientRect();
        var rect = hit.getBoundingClientRect();
        tip.textContent = point.label + ' · ' + point.value;
        tip.hidden = false;
        var x = rect.left + rect.width / 2 - box.left;
        tip.style.left = Math.round(Math.min(Math.max(x, 30), box.width - 30)) + 'px';
        tip.style.top = Math.round(rect.top + rect.height / 2 - box.top) + 'px';
      });
    });
    root.addEventListener('mouseleave', function () { tip.hidden = true; });
  }
  document.querySelectorAll('[data-chart]').forEach(bind);
})();
