// Violation Hawk first-party session tracker.
//
// Records the path of a visit to violationhawk.com: session start (with the
// external referrer), page views, section views, clicks, and the steps of
// the signup form (start, field focus by field NAME, submit, abandon), then
// session end. Events go to the first-party /api/track endpoint, which
// stores them in the site's own database.
//
// Privacy rule: this script never reads or sends typed field values. Form
// tracking sends field names and interaction types only.

(function () {
  var ENDPOINT = "/api/track";
  var SID_KEY = "vh_session_id";
  var STARTED_KEY = "vh_session_started";

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  var sessionId = null;
  try {
    sessionId = window.sessionStorage.getItem(SID_KEY);
    if (!sessionId) {
      sessionId = uuid();
      window.sessionStorage.setItem(SID_KEY, sessionId);
    }
  } catch (err) {
    sessionId = uuid();
  }

  var queue = [];
  var flushTimer = null;

  function nowIso() {
    return new Date().toISOString();
  }

  function currentPath() {
    return window.location.pathname || "/";
  }

  function push(type, fields) {
    var ev = { type: type, ts: nowIso(), path: currentPath() };
    if (fields) {
      for (var k in fields) {
        if (Object.prototype.hasOwnProperty.call(fields, k)) ev[k] = fields[k];
      }
    }
    queue.push(ev);
    scheduleFlush();
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = window.setTimeout(function () {
      flushTimer = null;
      flush(false);
    }, 1500);
  }

  function flush(useBeacon) {
    if (!queue.length) return;
    var payload = JSON.stringify({ session_id: sessionId, events: queue });
    queue = [];
    if (useBeacon && navigator.sendBeacon) {
      var blob = new Blob([payload], { type: "text/plain" });
      if (navigator.sendBeacon(ENDPOINT, blob)) return;
    }
    try {
      fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true
      }).catch(function () {});
    } catch (err) {
      // Tracking must never break the page.
    }
  }

  // ---- Session start (once per tab session) ----
  var alreadyStarted = false;
  try {
    alreadyStarted = window.sessionStorage.getItem(STARTED_KEY) === "1";
    if (!alreadyStarted) window.sessionStorage.setItem(STARTED_KEY, "1");
  } catch (err) {}

  if (!alreadyStarted) {
    push("session_start", {
      detail: {
        referrer: document.referrer || "",
        landing_path: currentPath(),
        user_agent: navigator.userAgent || "",
        viewport: {
          w: window.innerWidth || 0,
          h: window.innerHeight || 0
        }
      }
    });
  }

  // ---- Page views ----
  var seenSections = {};
  var sectionObserver = null;

  function armSectionObserver() {
    seenSections = {};
    if (sectionObserver) sectionObserver.disconnect();
    if (!("IntersectionObserver" in window)) return;
    sectionObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var el = entry.target;
          var name = el.getAttribute("data-track-section") || el.id || "";
          if (!name || seenSections[name]) return;
          seenSections[name] = true;
          push("section_view", { section: name });
          sectionObserver.unobserve(el);
        });
      },
      { threshold: 0.25 }
    );
    var els = document.querySelectorAll("[data-track-section], section[id]");
    for (var i = 0; i < els.length; i++) sectionObserver.observe(els[i]);
  }

  function pageview() {
    var detail = {};
    if (window.location.hash) detail.hash = window.location.hash.slice(0, 80);
    push("pageview", { detail: detail });
    armSectionObserver();
  }

  // ---- Clicks ----
  document.addEventListener(
    "click",
    function (e) {
      var el = e.target;
      while (el && el !== document) {
        if (el.tagName === "A" || el.tagName === "BUTTON") break;
        el = el.parentNode;
      }
      if (!el || el === document) return;
      var label =
        el.getAttribute("data-track") ||
        el.getAttribute("aria-label") ||
        (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
      var detail = { tag: el.tagName.toLowerCase() };
      if (el.tagName === "A") {
        detail.href = (el.getAttribute("href") || "").slice(0, 300);
      }
      push("click", { target: label || detail.tag, detail: detail });
    },
    true
  );

  // ---- Signup form steps (field names only, never values) ----
  var form = document.getElementById("signup-form");
  var formStarted = false;
  var formSubmitted = false;
  var formAbandoned = false;

  if (form) {
    form.addEventListener("focusin", function (e) {
      var field = e.target;
      if (!field || !field.name) return;
      formAbandoned = false;
      if (!formStarted) {
        formStarted = true;
        push("form_start", { target: "signup-form" });
      }
      push("form_field_focus", {
        target: "signup-form",
        detail: { field: field.name }
      });
    });
    form.addEventListener(
      "submit",
      function () {
        formSubmitted = true;
        push("form_submit", { target: "signup-form" });
        flush(false);
      },
      true
    );
  }

  var sessionEndSent = false;

  function endSession() {
    if (sessionEndSent) return;
    sessionEndSent = true;
    if (formStarted && !formSubmitted && !formAbandoned) {
      formAbandoned = true;
      push("form_abandon", { target: "signup-form" });
    }
    push("session_end", {});
    flush(true);
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      endSession();
    } else {
      // The visitor came back to the tab: the session is still alive, so a
      // later leave should record its own session_end.
      sessionEndSent = false;
    }
  });
  window.addEventListener("pagehide", endSession);
  window.addEventListener("hashchange", pageview);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", pageview);
  } else {
    pageview();
  }
})();
