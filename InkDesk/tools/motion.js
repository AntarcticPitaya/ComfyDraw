// Shared by the phone, the Studio shell and its embedded tools.
window.StudioMotion = (() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const running = new Map();
  const ease = 'cubic-bezier(.22,.74,.24,1)';
  const enabled = () => document.body.classList.contains('page-motion-enabled') &&
    !reduced.matches && !!Element.prototype.animate;

  function stop(el) {
    const animation = running.get(el);
    if (animation) {
      running.delete(el);
      animation.cancel();
    }
  }

  function play(el, frames, duration) {
    stop(el);
    const anim = el.animate(frames, {duration, easing:ease});
    running.set(el, anim);
    anim.onfinish = () => {
      if (running.get(el) === anim) running.delete(el);
    };
  }

  function setEnabled(on) {
    document.body.classList.toggle('page-motion-enabled', on);
    if (!enabled()) running.forEach((_, el) => stop(el));
  }
  reduced.addEventListener('change', () => setEnabled(document.body.classList.contains('page-motion-enabled')));

  // For controls that switch between two different layouts, commit the new
  // state immediately. A second tap starts from the current rendered height.
  function resize(el, change) {
    if (!enabled() || !el) return change();
    const start = el.getBoundingClientRect().height;
    stop(el);
    change();
    const end = el.getBoundingClientRect().height;
    if (Math.abs(start - end) < 1 || !end) return;
    play(el, [{height:start+'px', overflow:'clip'}, {height:end+'px', overflow:'clip'}],
      end > start ? 230 : 185);
  }

  // Older Android WebViews have no ::details-content transition. Preserve
  // native controls inside summaries and keep the open state synchronous.
  if (!CSS.supports('selector(details::details-content)') || !CSS.supports('interpolate-size:allow-keywords')) {
    document.addEventListener('click', event => {
      const summary = event.target.closest('summary');
      if (!summary || event.defaultPrevented || !enabled() ||
          event.target.closest('a,button,input,select,textarea,label')) return;
      const box = summary.parentElement;
      if (box.tagName !== 'DETAILS') return;
      event.preventDefault();
      resize(box, () => { box.open = !box.open; });
    });
  }

  function section(parent) {
    if (!enabled()) return;
    for (const card of parent.querySelectorAll(':scope > .card')) {
      if (card.getClientRects().length) {
        play(card, [{opacity:.84,transform:'translateY(4px)'}, {opacity:1,transform:'none'}], 180);
      }
    }
  }

  let previous;
  function enter(page, direction, vertical = false) {
    stop(previous);
    if (!enabled()) return;
    previous = page;
    const shift = direction * (vertical ? 7 : 11);
    play(page, [
      {opacity:.79, transform:vertical ? 'translateY('+shift+'px)' : 'translateX('+shift+'px)'},
      {opacity:1, transform:'none'}
    ], 225);
  }

  return {enabled, setEnabled, resize, enter, section};
})();
