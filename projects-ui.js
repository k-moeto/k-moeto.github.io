const entryForm = document.getElementById('project-entry');
if (entryForm) {
  const openProjects = () => {
    if (document.visibilityState === 'visible') {
      document.removeEventListener('visibilitychange', openProjects);
      entryForm.requestSubmit();
    }
  };
  document.addEventListener('visibilitychange', openProjects);
  openProjects();
}

// Dialogs that have never been opened need no observers or media requests.
function observeMedia(dialog, media) {
  const videos = media.querySelectorAll('video');
  const pending = media.querySelectorAll('[data-src]');
  const playback = videos.length ? new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting && dialog.open) target.play().catch(() => {});
      else target.pause();
    }
  }, {root: dialog, threshold: 0.25}) : null;
  const loader = pending.length ? new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!dialog.open || !isIntersecting || !target.hasAttribute('data-src')) continue;
      const url = target.dataset.src;
      loader.unobserve(target);
      target.removeAttribute('data-src');
      // Retry a failed load on the next open, never in a tight error loop.
      target.addEventListener('error', () => {
        playback?.unobserve(target);
        target.removeAttribute('src');
        target.dataset.src = url;
      }, {once: true});
      target.src = url;
      if (target.matches('video')) playback.observe(target);
    }
  }, {root: dialog, rootMargin: '180px 0px'}) : null;

  videos.forEach(video => {
    video.muted = true;
    if (!video.hasAttribute('data-src')) playback.observe(video);
  });
  pending.forEach(asset => loader.observe(asset));
  dialog.addEventListener('close', () => {
    loader?.disconnect();
    playback?.disconnect();
    videos.forEach(video => video.pause());
  }, {once: true});
}

document.querySelectorAll('.project-thumb').forEach(thumb => {
  const dialog = document.getElementById(thumb.getAttribute('aria-controls'));
  thumb.addEventListener('click', () => {
    const media = dialog.querySelector('.project-media');
    const previous = Array.from(media.children);
    if (previous.length > 1) {
      const order = [...previous];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      if (order.every((item, index) => item === previous[index])) {
        order.push(order.shift());
      }
      media.append(...order);
    }
    const layouts = ['folio', 'standard', 'wide'].filter(layout => layout !== dialog.dataset.layout);
    dialog.dataset.layout = layouts[Math.floor(Math.random() * layouts.length)];
    dialog.showModal();
    dialog.scrollTop = 0;
    observeMedia(dialog, media);
  });
  dialog.querySelector('.project-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => thumb.focus());
});
