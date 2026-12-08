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

document.querySelectorAll('.project-thumb').forEach(thumb => {
  const dialog = document.getElementById(thumb.getAttribute('aria-controls'));
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting && dialog.open) target.play().catch(() => {});
      else target.pause();
    }
  }, {root: dialog, threshold: 0.25});
  const loader = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!dialog.open || !isIntersecting) continue;
      target.src = target.dataset.src;
      target.removeAttribute('data-src');
      loader.unobserve(target);
      if (target.matches('video')) observer.observe(target);
    }
  }, {root: dialog, rootMargin: '180px 0px'});
  const videos = dialog.querySelectorAll('video');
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
    videos.forEach(video => {
      video.muted = true;
      if (!video.hasAttribute('data-src')) observer.observe(video);
    });
    media.querySelectorAll('[data-src]').forEach(asset => loader.observe(asset));
  });
  dialog.querySelector('.project-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    loader.disconnect();
    observer.disconnect();
    videos.forEach(video => video.pause());
    thumb.focus();
  });
});
