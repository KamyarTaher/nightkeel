// Links into the repository, room under the line at the top, and the stamp on invented data. Every text is already in the
// page.
(() => {
  // On GitHub Pages the address of the page names the repository. Anywhere else there is nothing to link to.
  const [owner, repository] = [location.hostname.split(".")[0], location.pathname.split("/")[1]];
  if (location.hostname.endsWith(".github.io") && repository) {
    const code = `https://github.com/${owner}/${repository}`;
    for (const node of document.querySelectorAll("[data-repo]")) {
      node.href = node.dataset.repo ? `${code}/blob/main/${node.dataset.repo}` : code;
      node.hidden = false;
    }
    for (const node of document.querySelectorAll("[data-clone]")) node.textContent = code;
  }

  // The line at the top stays in view as long as nothing is live. What a link leads to must not hide under it.
  const line = document.querySelector(".disclosure");
  new ResizeObserver(() => {
    const height = getComputedStyle(line).position === "sticky" ? line.offsetHeight : 0;
    document.documentElement.style.scrollPaddingTop = height + 16 + "px";
  }).observe(line);

  // Invented rescues are for our own tests. If one is ever shown, the page says so across the whole screen.
  const records = globalThis.NightkeelRescues;
  if (Array.isArray(records) && records.some((r) => /test data/i.test(r?.note))) {
    const stamp = document.createElement("aside");
    stamp.className = "test-data";
    stamp.ariaLabel = "Test data";
    stamp.textContent = "Test data. None of these rescues happened.";
    document.body.prepend(stamp);
  }
})();
