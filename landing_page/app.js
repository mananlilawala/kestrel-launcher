(() => {
  // Interactive mockup tabs + sidebar links
  const tabs = document.querySelectorAll(".m-tab");
  const panels = document.querySelectorAll(".mockup-content");
  const sideLinks = document.querySelectorAll(".m-nav-item[data-link]");

  function activateTab(name) {
    tabs.forEach((tab) => {
      const on = tab.getAttribute("data-tab") === name;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
    });
    panels.forEach((panel) => {
      panel.classList.toggle("active", panel.getAttribute("data-panel") === name);
    });
    sideLinks.forEach((item) => {
      item.classList.toggle("active", item.getAttribute("data-link") === name);
    });
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-tab");
      if (target) activateTab(target);
    });
  });

  sideLinks.forEach((item) => {
    item.addEventListener("click", () => {
      const target = item.getAttribute("data-link");
      if (target) activateTab(target);
    });
  });

  // Bento spotlight hover coordinates (greed.best / adoomi.dev style)
  document.querySelectorAll(".bento-card").forEach((card) => {
    card.addEventListener("mousemove", (e) => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
      card.style.setProperty("--my", `${e.clientY - rect.top}px`);
    });
  });

  // Scroll reveal
  const reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.1 }
    );
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add("is-visible"));
  }
})();
