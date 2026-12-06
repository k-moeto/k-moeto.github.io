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
  thumb.addEventListener('click', () => dialog.showModal());
  dialog.querySelector('.project-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    dialog.querySelectorAll('video').forEach(video => video.pause());
    thumb.focus();
  });
});
