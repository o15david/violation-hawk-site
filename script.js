(function () {
  var form = document.getElementById("signup-form");
  var status = document.getElementById("form-status");
  if (!form) return;

  function setStatus(msg, ok) {
    status.textContent = msg;
    status.className = "form-status " + (ok ? "ok" : "err");
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();

    var data = {};
    var fd = new FormData(form);
    var channels = [];
    fd.forEach(function (value, key) {
      if (key === "channels") {
        channels.push(value);
      } else {
        data[key] = value;
      }
    });
    data.channels = channels;
    data.no_published_map = form.querySelector('[name="no_published_map"]').checked;
    data.terms_accepted = form.querySelector('[name="terms_accepted"]').checked;

    // Client-side checks mirroring the server validation.
    if (!data.contact_name || !data.work_email || !data.brand_name || !data.brand_website) {
      setStatus("Please fill in your name, work email, brand name, and brand website.", false);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.work_email)) {
      setStatus("That work email does not look right. Please check it and try again.", false);
      return;
    }
    if (channels.length === 0) {
      setStatus("Please choose at least one channel to scan.", false);
      return;
    }
    if (!data.catalog_size || !data.brand_role) {
      setStatus("Please choose your approximate catalog size and whether you are the brand owner or a distributor.", false);
      return;
    }
    if (!data.terms_accepted) {
      setStatus("Please agree to the Terms and Conditions and Privacy Policy before submitting.", false);
      return;
    }

    setStatus("Sending your scan request...", true);

    fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    })
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, body: body }; });
      })
      .then(function (result) {
        if (result.ok) {
          form.reset();
          if (window.turnstile) { window.turnstile.reset(); }
          setStatus("Request received. We will email your scan results to your work email. Questions in the meantime: hello@violationhawk.com", true);
        } else {
          setStatus((result.body && result.body.error) || "Something went wrong. Please email hello@violationhawk.com and we will take it from there.", false);
        }
      })
      .catch(function () {
        setStatus("We could not reach the server. Please email hello@violationhawk.com and we will start your scan from there.", false);
      });
  });
})();
