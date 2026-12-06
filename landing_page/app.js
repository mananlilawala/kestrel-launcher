/* Kestrel landing page — motion layer.
   Everything degrades gracefully: if GSAP is missing or the user prefers reduced
   motion, the page stays fully readable (CSS never hides content). */
(() => {
  const gsap = window.gsap;
  const ScrollTrigger = window.ScrollTrigger;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (!gsap) return;

  if (ScrollTrigger) {
    gsap.registerPlugin(ScrollTrigger);
    ScrollTrigger.config({ ignoreMobileResize: true });
  }

  // Reduced motion: show the finished state, skip every animation.
  if (reduceMotion) {
    gsap.set(".mark-fill", { scaleX: 1 });
    gsap.set(".mark-text", { color: "#0d0d12" });
    return;
  }

  /* ---------------------------------------------------------- smooth scroll */
  let lenis = null;
  if (typeof window.Lenis !== "undefined" && ScrollTrigger) {
    lenis = new window.Lenis({ duration: 1.05, smoothWheel: true });
    window.__lenis = lenis;
    lenis.on("scroll", ScrollTrigger.update);
    gsap.ticker.add((time) => lenis.raf(time * 1000));
    gsap.ticker.lagSmoothing(0);

    document.querySelectorAll('a[href^="#"]').forEach((link) => {
      link.addEventListener("click", (event) => {
        const href = link.getAttribute("href");
        if (!href || href.length < 2) return;
        const target = document.querySelector(href);
        if (!target) return;
        event.preventDefault();
        lenis.scrollTo(target, { offset: -72, duration: 1.25 });
      });
    });
  }

  /* --------------------------------------------------------------- intro timeline */
  const intro = gsap.timeline({ defaults: { ease: "power3.out" } });

  intro
    .from(".nav-pills .pill, .nav .btn", {
      y: -14,
      opacity: 0,
      duration: 0.5,
      stagger: 0.06,
    })
    .from(
      ".hero .tile",
      { y: 20, opacity: 0, scale: 0.85, duration: 0.55, stagger: 0.05 },
      "-=0.28"
    )
    .from(
      ".hero-title .line",
      { y: 28, opacity: 0, duration: 0.72, stagger: 0.09 },
      "-=0.34"
    )
    .from(
      ".mascot",
      { scale: 0, rotate: -25, opacity: 0, duration: 0.7, ease: "back.out(2.2)" },
      "-=0.38"
    )
    .from(
      ".lede, .cta-row, .stat-line",
      { y: 18, opacity: 0, duration: 0.6, stagger: 0.08 },
      "-=0.42"
    );

  /* ------------------------------------------- the highlight, arriving late */
  gsap.set(".mark-fill", { scaleX: 0, transformOrigin: "left center" });

  intro
    .to(".mark-fill", {
      scaleX: 1,
      duration: 0.78,
      ease: "power3.inOut",
    }, "+=0.7")
    .to(".mark-text", { color: "#0d0d12", duration: 0.3, ease: "none" }, "-=0.26");

  /* ------------------------------------------------------------- hero parallax */
  if (ScrollTrigger) {
    gsap.to(".hero-glow", {
      yPercent: 22,
      ease: "none",
      scrollTrigger: {
        trigger: ".hero",
        start: "top top",
        end: "bottom top",
        scrub: true,
      },
    });

    gsap.to(".hero-icons", {
      y: -40,
      opacity: 0.35,
      ease: "none",
      scrollTrigger: {
        trigger: ".hero",
        start: "top top",
        end: "bottom top",
        scrub: true,
      },
    });
  }

  /* --------------------------------------------------------- scroll reveals */
  if (ScrollTrigger) {
    // Safety net: if frames are throttled (background tab, reduced rendering),
    // never leave a revealed block stuck at opacity 0.
    const forceVisible = (els) => {
      window.setTimeout(() => {
        els.forEach((el) => {
          if (parseFloat(getComputedStyle(el).opacity) < 0.99) {
            gsap.set(el, { opacity: 1, y: 0 });
          }
        });
      }, 2200);
    };

    const revealOne = (selector, vars) => {
      gsap.utils.toArray(selector).forEach((el) => {
        gsap.from(el, {
          y: 28,
          opacity: 0,
          duration: 0.75,
          ease: "power3.out",
          ...vars,
          scrollTrigger: {
            trigger: el,
            start: "top 90%",
            once: true,
            onEnter: () => forceVisible([el]),
          },
        });
      });
    };

    revealOne(".section-head");
    revealOne(".library-mock");

    ScrollTrigger.batch(".source-card, .module, .feature", {
      start: "top 90%",
      once: true,
      onEnter: (batch) => {
        gsap.from(batch, {
          y: 30,
          opacity: 0,
          duration: 0.7,
          stagger: 0.07,
          ease: "power3.out",
          overwrite: true,
        });
        forceVisible(batch);
      },
    });

    // Session progress bar fills in.
    gsap.from(".mock-track span", {
      width: 0,
      duration: 1.2,
      ease: "power2.out",
      scrollTrigger: { trigger: ".mock-track", start: "top 92%", once: true },
    });

    // Week chart grows from the baseline.
    gsap.from(".bar-col span", {
      scaleY: 0,
      transformOrigin: "bottom center",
      duration: 0.85,
      stagger: 0.06,
      ease: "power3.out",
      scrollTrigger: { trigger: ".bars", start: "top 92%", once: true },
    });

    // Memory bars sweep in.
    gsap.from(".mem-bar span", {
      scaleX: 0,
      transformOrigin: "left center",
      duration: 0.9,
      stagger: 0.12,
      ease: "power2.out",
      scrollTrigger: { trigger: ".mock-mem", start: "top 92%", once: true },
    });

    revealOne(".history-card");
    revealOne(".cta-inner");

    window.addEventListener("load", () => ScrollTrigger.refresh());
    document.fonts?.ready.then(() => ScrollTrigger.refresh());
  }
})();
