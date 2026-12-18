// Vercel serverless function: first-party session tracking for
// violationhawk.com.
//
// Accepts event batches from tracker.js (JSON, or text/plain when sent via
// navigator.sendBeacon) and inserts them into the Supabase "web" schema
// (web_sessions and web_events) using the service_role key, which lives
// only in the SUPABASE_SERVICE_ROLE_KEY environment variable and is never
// exposed to the browser. The endpoint is insert-only: it exposes no read
// access to anyone.
//
// If SUPABASE_SERVICE_ROLE_KEY is not set yet, the endpoint accepts and
// logs the batch and still returns success, so the tracker never breaks
// the site before the key is configured.
//
// Privacy rule: the tracker sends page paths, section names, click labels,
// form field NAMES and interaction types, the referrer, and session times.
// It never sends typed field values, and this function additionally strips
// any detail keys outside a small whitelist, so values cannot be stored
// even if a client tried to send them.

const SUPABASE_URL =
  process.env.SUPABASE_URL || "https://wosdfxvdsovlcahcszvv.supabase.co";

const EVENT_TYPES = [
  "session_start",
  "pageview",
  "section_view",
  "click",
  "form_start",
  "form_field_focus",
  "form_abandon",
  "form_submit",
  "session_end"
];

// Detail keys the server will store, per event type. Anything else is
// dropped. Form events may carry a field NAME only, never a value.
const DETAIL_KEYS = {
  session_start: ["referrer", "landing_path", "user_agent", "viewport"],
  pageview: ["hash"],
  section_view: [],
  click: ["tag", "href"],
  form_start: [],
  form_field_focus: ["field"],
  form_abandon: [],
  form_submit: [],
  session_end: []
};

const MAX_EVENTS = 50;
const MAX_BODY_BYTES = 32768;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanStr(value, max) {
  if (typeof value !== "string") return null;
  return value.slice(0, max);
}

function cleanDetail(type, detail) {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
    return null;
  }
  const allowed = DETAIL_KEYS[type] || [];
  const out = {};
  for (const key of allowed) {
    const v = detail[key];
    if (v === undefined || v === null) continue;
    if (key === "viewport") {
      if (typeof v === "object" && !Array.isArray(v)) {
        out.viewport = {
          w: Math.max(0, Math.min(100000, Number(v.w) || 0)),
          h: Math.max(0, Math.min(100000, Number(v.h) || 0))
        };
      }
      continue;
    }
    if (typeof v === "string") out[key] = v.slice(0, key === "user_agent" ? 400 : 300);
  }
  return Object.keys(out).length ? out : null;
}

function cleanEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (EVENT_TYPES.indexOf(raw.type) === -1) return null;
  const ts = typeof raw.ts === "string" ? Date.parse(raw.ts) : NaN;
  return {
    type: raw.type,
    ts: isNaN(ts) ? new Date().toISOString() : new Date(ts).toISOString(),
    path: cleanStr(raw.path, 300),
    section: cleanStr(raw.section, 120),
    target: cleanStr(raw.target, 160),
    detail: cleanDetail(raw.type, raw.detail)
  };
}

async function supabase(path, method, key, body, prefer) {
  const headers = {
    apikey: key,
    Authorization: "Bearer " + key,
    "Content-Type": "application/json",
    "Accept-Profile": "web",
    "Content-Profile": "web"
  };
  if (prefer) headers.Prefer = prefer;
  const resp = await fetch(SUPABASE_URL + path, {
    method: method,
    headers: headers,
    body: body ? JSON.stringify(body) : undefined
  });
  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error("Supabase " + method + " " + path + " -> " + resp.status + " " + detail.slice(0, 300));
  }
  const text = await resp.text();
  return text ? JSON.parse(text) : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed." });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    if (body.length > MAX_BODY_BYTES) {
      res.status(413).json({ error: "Payload too large." });
      return;
    }
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json({ error: "Invalid request body." });
      return;
    }
  }
  body = body || {};

  const sessionId = typeof body.session_id === "string" ? body.session_id : "";
  if (!UUID_RE.test(sessionId)) {
    res.status(400).json({ error: "Invalid session id." });
    return;
  }
  if (!Array.isArray(body.events) || body.events.length === 0) {
    res.status(400).json({ error: "No events." });
    return;
  }
  if (body.events.length > MAX_EVENTS) {
    res.status(413).json({ error: "Too many events." });
    return;
  }

  const events = body.events.map(cleanEvent).filter(Boolean);
  if (!events.length) {
    res.status(400).json({ error: "No valid events." });
    return;
  }

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) {
    console.log("track (no SUPABASE_SERVICE_ROLE_KEY set):", sessionId, events.length, "events logged only");
    res.status(200).json({ ok: true, stored: false });
    return;
  }

  try {
    // Create the session row on session_start (or on any first event for
    // this id, so no event is ever orphaned).
    const startEvent = events.find((e) => e.type === "session_start");
    const first = startEvent || events[0];
    const d = (startEvent && startEvent.detail) || {};
    await supabase(
      "/rest/v1/web_sessions",
      "POST",
      key,
      [
        {
          id: sessionId,
          started_at: first.ts,
          referrer: typeof d.referrer === "string" ? d.referrer : null,
          landing_path: typeof d.landing_path === "string" ? d.landing_path : first.path,
          user_agent: typeof d.user_agent === "string" ? d.user_agent : null,
          viewport: d.viewport || null,
          last_event_at: first.ts
        }
      ],
      "resolution=ignore-duplicates,return=minimal"
    );

    const rows = events.map((e) => ({
      session_id: sessionId,
      ts: e.ts,
      type: e.type,
      path: e.path,
      section: e.section,
      target: e.target,
      detail: e.detail
    }));
    await supabase("/rest/v1/web_events", "POST", key, rows, "return=minimal");

    // Session bookkeeping: last event time, running count, end stamp.
    const lastTs = events[events.length - 1].ts;
    const patch = { last_event_at: lastTs };
    const endEvent = events.find((e) => e.type === "session_end");
    if (endEvent) patch.ended_at = endEvent.ts;
    const current = await supabase(
      "/rest/v1/web_sessions?id=eq." + sessionId + "&select=event_count",
      "GET",
      key,
      null,
      null
    );
    const prevCount = current && current[0] ? Number(current[0].event_count) || 0 : 0;
    patch.event_count = prevCount + events.length;
    await supabase(
      "/rest/v1/web_sessions?id=eq." + sessionId,
      "PATCH",
      key,
      patch,
      "return=minimal"
    );

    res.status(200).json({ ok: true, stored: true });
  } catch (err) {
    console.error("track insert error:", err && err.message ? err.message : err);
    // The visit itself must never fail because tracking did.
    res.status(200).json({ ok: true, stored: false });
  }
};
