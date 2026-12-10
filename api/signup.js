// Vercel serverless function: free violation scan signup for violationhawk.com
//
// Accepts a JSON POST from the signup form in index.html, validates it, and:
//   - If RESEND_API_KEY is set in the environment, emails the submission to
//     hello@violationhawk.com and david.snodgrass@gmail.com via the Resend
//     API (both inboxes are monitored for new signups).
//   - If the key is absent, logs the submission and still returns success,
//     so the form works end to end before the key is configured.
//
// No secrets live in this file. The key comes only from the environment.

const NOTIFY_TO = ["hello@violationhawk.com", "david.snodgrass@gmail.com"];
const FROM = "Violation Hawk <hello@violationhawk.com>";

function isEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isUrl(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function clean(value, max) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max || 500);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json({ error: "Invalid request body." });
      return;
    }
  }
  body = body || {};

  // Cloudflare Turnstile bot check. Active only when TURNSTILE_SECRET_KEY
  // is set in the environment, so the form keeps working before the keys
  // are configured. When active, a submission without a valid token is
  // rejected before anything is emailed.
  const turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
  if (turnstileSecret) {
    const token = typeof body["cf-turnstile-response"] === "string"
      ? body["cf-turnstile-response"]
      : "";
    let verified = false;
    if (token) {
      try {
        const params = new URLSearchParams();
        params.append("secret", turnstileSecret);
        params.append("response", token);
        const remoteIp = req.headers && req.headers["x-forwarded-for"];
        if (remoteIp) params.append("remoteip", String(remoteIp).split(",")[0].trim());
        const verifyResp = await fetch(
          "https://challenges.cloudflare.com/turnstile/v0/siteverify",
          { method: "POST", body: params }
        );
        const outcome = await verifyResp.json();
        verified = outcome && outcome.success === true;
      } catch (err) {
        console.error("Turnstile verify error:", err);
        verified = false;
      }
    }
    if (!verified) {
      res.status(403).json({
        error: "We could not verify that this request came from a person. Please try again, or email hello@violationhawk.com and we will start your scan from there.",
      });
      return;
    }
  }

  const submission = {
    contact_name: clean(body.contact_name, 120),
    work_email: clean(body.work_email, 200),
    brand_name: clean(body.brand_name, 200),
    brand_website: clean(body.brand_website, 300),
    map_policy_url: clean(body.map_policy_url, 300),
    no_published_map: body.no_published_map === true || body.no_published_map === "yes",
    store_url: clean(body.store_url, 300),
    channels: Array.isArray(body.channels)
      ? body.channels.map((c) => clean(c, 60)).filter(Boolean).slice(0, 10)
      : [],
    catalog_size: clean(body.catalog_size, 80),
    brand_role: clean(body.brand_role, 80),
    suspected_retailer: clean(body.suspected_retailer, 200),
    phone: clean(body.phone, 60),
    terms_accepted: body.terms_accepted === true,
    submitted_at: new Date().toISOString(),
  };

  const errors = [];
  if (!submission.contact_name) errors.push("contact name");
  if (!isEmail(submission.work_email)) errors.push("a valid work email");
  if (!submission.brand_name) errors.push("brand name");
  if (!isUrl(submission.brand_website)) errors.push("a valid brand website");
  if (submission.map_policy_url && !isUrl(submission.map_policy_url)) {
    errors.push("a valid MAP policy or price-list link");
  }
  if (submission.store_url && !isUrl(submission.store_url)) {
    errors.push("a valid store URL");
  }
  if (submission.channels.length === 0) errors.push("at least one channel to scan");
  if (!submission.catalog_size) errors.push("approximate catalog size");
  if (!submission.brand_role) errors.push("brand owner or distributor");
  if (!submission.terms_accepted) {
    errors.push("agreement to the Terms and Conditions and Privacy Policy");
  }

  if (errors.length > 0) {
    res.status(400).json({ error: "Please provide: " + errors.join(", ") + "." });
    return;
  }

  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    // Key not configured yet: accept and log so no signup is lost.
    console.log("signup (no RESEND_API_KEY set):", JSON.stringify(submission));
    res.status(200).json({ ok: true, delivered: "logged" });
    return;
  }

  const lines = [
    "New free violation scan request from violationhawk.com",
    "",
    "Contact name: " + submission.contact_name,
    "Work email: " + submission.work_email,
    "Brand name: " + submission.brand_name,
    "Brand website: " + submission.brand_website,
    "MAP policy / price list: " +
      (submission.no_published_map
        ? "not published"
        : submission.map_policy_url || "not provided"),
    "Store URL: " + (submission.store_url || "same as brand website"),
    "Channels to scan: " + submission.channels.join(", "),
    "Catalog size: " + submission.catalog_size,
    "Role: " + submission.brand_role,
    "Most-suspected retailer: " + (submission.suspected_retailer || "not provided"),
    "Phone: " + (submission.phone || "not provided"),
    "Terms and Privacy Policy accepted: " + (submission.terms_accepted ? "yes" : "no"),
    "Submitted at: " + submission.submitted_at,
  ];

  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to: NOTIFY_TO,
        reply_to: submission.work_email,
        subject: "Free violation scan request: " + submission.brand_name,
        text: lines.join("\n"),
      }),
    });

    if (!resp.ok) {
      const detail = await resp.text();
      console.error("Resend send failed:", resp.status, detail);
      // The signup itself is valid; log it so it is not lost, and still succeed.
      console.log("signup (email failed, logged):", JSON.stringify(submission));
      res.status(200).json({ ok: true, delivered: "logged" });
      return;
    }

    res.status(200).json({ ok: true, delivered: "emailed" });
  } catch (err) {
    console.error("Resend request error:", err);
    console.log("signup (email error, logged):", JSON.stringify(submission));
    res.status(200).json({ ok: true, delivered: "logged" });
  }
};
