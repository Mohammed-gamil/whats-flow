function safeJsonForScript(obj) {
  return JSON.stringify(obj == null ? {} : obj).replace(/</g, '\\u003c');
}

const CALM_STYLE = `
  :root {
    --bg: #f7f6f2;
    --panel: #ffffff;
    --panel-2: #f2f0ea;
    --border: #e5e3dc;
    --border-strong: #d4d1c7;
    --text: #141413;
    --muted: #66645e;
    --cta-bg: #141413;
    --cta-ink: #ffffff;
    --accent: #1d63ff;
    --accent-soft: rgba(29, 99, 255, 0.08);
    --accent-bd: rgba(29, 99, 255, 0.28);
    --ok-bg: #e7ffdb;
    --ok-ink: #143322;
    --ok-bd: #b7e4b0;
    --warn-bg: #fffbeb;
    --warn-ink: #92400e;
    --warn-bd: #fcd34d;
    --bad-bg: #fef2f2;
    --bad-ink: #991b1b;
    --bad-bd: #fca5a5;
    --shadow-card: 0 18px 48px rgba(20, 20, 19, 0.06), 0 1px 3px rgba(20, 20, 19, 0.04);
    --shadow-sm: 0 1px 2px rgba(20, 20, 19, 0.04);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    font-family: "Inter", "Segoe UI", "Tahoma", system-ui, -apple-system, sans-serif;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    padding: 20px 14px 48px;
  }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; direction: ltr; unicode-bidi: embed; }
  .num { font-variant-numeric: tabular-nums; }
  .hidden { display: none !important; }

  .container {
    width: 100%;
    max-width: 500px;
    margin: 0 auto;
  }

  /* Calm Header */
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 18px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
  }
  .mark {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: var(--cta-bg);
    display: grid;
    grid-template-columns: repeat(3, 4px);
    gap: 2.5px;
    place-content: center;
    flex-shrink: 0;
  }
  .mark span { width: 4px; height: 4px; border-radius: 1px; background: var(--cta-ink); }
  .mark span.b { background: var(--accent); }
  .mark span.d { opacity: 0.25; }
  .brand-name { font-size: 14px; font-weight: 700; letter-spacing: -0.02em; }

  .lang-toggle {
    display: inline-flex;
    align-items: center;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 2px;
    gap: 2px;
  }
  .lang-btn {
    border: 0;
    background: transparent;
    color: var(--muted);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 999px;
    cursor: pointer;
    transition: background 140ms ease, color 140ms ease;
  }
  .lang-btn.active {
    background: var(--panel);
    color: var(--text);
    box-shadow: var(--shadow-sm);
  }

  /* Minimal Progress Rail */
  .progress-wrap {
    margin-bottom: 14px;
  }
  .progress-bars {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
    margin-bottom: 8px;
  }
  .p-seg {
    height: 3px;
    border-radius: 999px;
    background: var(--border-strong);
    transition: background 220ms ease;
  }
  .p-seg.done { background: var(--text); }
  .p-seg.current { background: var(--accent); }
  .progress-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--muted);
    gap: 8px;
  }
  .sla-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--border);
    color: var(--text);
    font-size: 11px;
    font-weight: 500;
  }
  .sla-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--ok-ink);
    flex-shrink: 0;
  }

  /* Main Calm Card */
  .card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 20px;
    padding: 24px 22px;
    box-shadow: var(--shadow-card);
  }

  .step-title {
    margin: 0 0 4px;
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.02em;
  }
  .step-sub {
    margin: 0 0 18px;
    font-size: 13px;
    color: var(--muted);
  }

  .notice {
    border-radius: 12px;
    padding: 11px 13px;
    font-size: 12.5px;
    margin-bottom: 14px;
    border: 1px solid transparent;
  }
  .n-warn { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .n-ok { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .n-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }

  /* Origin-Relative Tier Delta Rail */
  .tier-rail {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 14px;
  }
  .tier-chip {
    border: 1.5px solid var(--border);
    background: var(--bg);
    border-radius: 12px;
    padding: 10px 11px;
    cursor: pointer;
    text-align: start;
    font-family: inherit;
    color: var(--text);
    transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .tier-chip:hover { border-color: var(--border-strong); }
  .tier-chip.active {
    border-color: var(--text);
    background: var(--panel);
    box-shadow: 0 0 0 2px rgba(20, 20, 19, 0.08);
  }
  .tc-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .tc-name {
    font-size: 13px;
    font-weight: 650;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tc-tag {
    font-size: 9.5px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .tc-tag.ok {
    background: var(--ok-bg);
    color: var(--ok-ink);
  }
  .tc-delta {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tier-chip.active .tc-delta {
    color: var(--accent);
    font-weight: 600;
  }

  /* Focal Specification Card (single plan only — zero repeated lists) */
  .focal-card {
    border: 1px solid var(--border);
    background: var(--panel-2);
    border-radius: 14px;
    padding: 18px;
    margin-bottom: 18px;
  }
  .focal-price-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .focal-price {
    font-size: 32px;
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .focal-period {
    font-size: 12.5px;
    color: var(--muted);
    font-weight: 500;
  }
  .focal-save {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--ok-bg);
    color: var(--ok-ink);
    border: 1px solid var(--ok-bd);
    font-size: 11px;
    font-weight: 600;
  }
  .focal-tagline {
    font-size: 12.5px;
    color: var(--muted);
    margin: 6px 0 12px;
  }
  .focal-specs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 7px 10px;
    padding-top: 12px;
    border-top: 1px solid var(--border-strong);
  }
  .spec-item {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text);
    font-weight: 500;
  }
  .spec-item svg {
    width: 13px;
    height: 13px;
    color: var(--ok-ink);
    flex-shrink: 0;
  }

  /* Locked Summary Chip (Steps 2, 3, 4) */
  .summary-chip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 13px;
    border-radius: 12px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    margin-bottom: 18px;
    font-size: 12.5px;
  }
  .sc-main {
    min-width: 0;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sc-sub {
    color: var(--muted);
    font-weight: 400;
    font-size: 11.5px;
  }
  .link-btn {
    border: 0;
    background: transparent;
    color: var(--accent);
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    padding: 2px 4px;
    flex-shrink: 0;
  }
  .link-btn:hover { text-decoration: underline; }

  /* Payment Rail Selector */
  .rail-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 16px;
  }
  .rail-tab {
    border: 1.5px solid var(--border);
    background: var(--panel);
    border-radius: 12px;
    padding: 11px 12px;
    cursor: pointer;
    font-family: inherit;
    color: var(--text);
    font-size: 13px;
    font-weight: 650;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    transition: border-color 140ms ease, background 140ms ease;
  }
  .rail-tab.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
  }

  /* Calm Inputs */
  .field-group { margin-bottom: 14px; }
  label.field {
    display: block;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 5px;
  }
  input[type="text"], input[type="email"], input[type="tel"] {
    width: 100%;
    border: 1px solid var(--border-strong);
    background: var(--panel);
    border-radius: 11px;
    padding: 11px 13px;
    font-size: 14.5px;
    color: var(--text);
    outline: none;
    font-family: inherit;
    transition: border-color 140ms ease, box-shadow 140ms ease;
  }
  input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px rgba(29, 99, 255, 0.14);
  }
  input.invalid {
    border-color: var(--bad-ink);
  }
  .field-hint {
    font-size: 11.5px;
    color: var(--muted);
    margin-top: 4px;
  }
  .field-err {
    font-size: 11.5px;
    color: var(--bad-ink);
    margin-top: 4px;
  }
  .toggle-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 0;
    background: transparent;
    color: var(--muted);
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    padding: 2px 0 12px;
    cursor: pointer;
  }
  .toggle-link:hover { color: var(--text); }

  /* Transfer Bridge Copy Rows */
  .safe-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 12px;
    border-radius: 10px;
    background: var(--ok-bg);
    border: 1px solid var(--ok-bd);
    color: var(--ok-ink);
    font-size: 12px;
    font-weight: 500;
    margin-bottom: 14px;
  }
  .copy-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 13px 14px;
    border-radius: 12px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    margin-bottom: 9px;
  }
  .cr-lbl {
    font-size: 11px;
    color: var(--muted);
    font-weight: 600;
    margin-bottom: 2px;
  }
  .cr-val {
    font-size: 17px;
    font-weight: 700;
    letter-spacing: -0.01em;
    word-break: break-all;
  }
  .btn {
    border: 0;
    border-radius: 11px;
    padding: 13px 18px;
    font-size: 14px;
    font-weight: 650;
    cursor: pointer;
    font-family: inherit;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    text-decoration: none;
    transition: opacity 140ms ease, transform 100ms ease;
  }
  .btn:active { transform: scale(0.99); }
  .btn-primary {
    width: 100%;
    background: var(--cta-bg);
    color: var(--cta-ink);
    box-shadow: 0 4px 14px rgba(20, 20, 19, 0.14);
  }
  .btn-primary:hover { opacity: 0.92; }
  .btn-primary:disabled { opacity: 0.5; cursor: default; }
  .btn-ghost {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border-strong);
    padding: 7px 13px;
    font-size: 12px;
    border-radius: 8px;
    white-space: nowrap;
  }
  .btn-ghost:hover { border-color: var(--text); }
  .btn-ghost.copied {
    background: var(--ok-bg);
    color: var(--ok-ink);
    border-color: var(--ok-bd);
  }

  .err-box {
    background: var(--bad-bg);
    border: 1px solid var(--bad-bd);
    color: var(--bad-ink);
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 12.5px;
    margin-bottom: 12px;
  }
  .rail-note {
    font-size: 12px;
    color: var(--muted);
    margin: 4px 0 16px;
    line-height: 1.5;
  }

  .footer-note {
    margin-top: 16px;
    text-align: center;
    font-size: 11.5px;
    color: var(--muted);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
  }
  .footer-note a { color: var(--accent); font-weight: 600; text-decoration: none; }
  .footer-note a:hover { text-decoration: underline; }
  .trust-line {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  /* Status Page */
  .status-icon-wrap {
    width: 44px;
    height: 44px;
    border-radius: 13px;
    display: grid;
    place-items: center;
    margin-bottom: 14px;
    border: 1px solid transparent;
  }
  .si-pending { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .si-paid { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .si-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }
  .status-pill {
    display: inline-block;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    border: 1px solid transparent;
  }
  .st-pending { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .st-paid { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .st-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }
  .key-box {
    background: var(--panel-2);
    border: 1.5px solid var(--border-strong);
    border-radius: 12px;
    padding: 13px 15px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 14px 0;
  }
  .key-text { font-size: 16px; font-weight: 700; word-break: break-all; }
  .row-between { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }

  @media (max-width: 420px) {
    body { padding: 14px 12px 36px; }
    .card { padding: 20px 16px; border-radius: 16px; }
    .focal-price { font-size: 28px; }
    .focal-specs { grid-template-columns: 1fr; }
    .cr-val { font-size: 15.5px; }
  }
`;

function renderCheckoutPage(config) {
  const cfgJson = safeJsonForScript(config);
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Whats-Flow — Checkout</title>
  <style>${CALM_STYLE}</style>
</head>
<body>
  <div class="container">
    <div class="topbar">
      <div class="brand">
        <div class="mark">
          <span></span><span></span><span class="b"></span>
          <span></span><span class="d"></span><span></span>
          <span></span><span></span><span class="b"></span>
        </div>
        <span class="brand-name">Whats-Flow</span>
      </div>
      <div class="lang-toggle" role="group" aria-label="Language">
        <button type="button" class="lang-btn active" data-lang="en">EN</button>
        <button type="button" class="lang-btn" data-lang="ar">عربي</button>
      </div>
    </div>

    <div class="progress-wrap">
      <div class="progress-bars">
        <div class="p-seg" id="seg1"></div>
        <div class="p-seg" id="seg2"></div>
        <div class="p-seg" id="seg3"></div>
        <div class="p-seg" id="seg4"></div>
      </div>
      <div class="progress-meta">
        <span id="stepCounter">Step 1 of 4</span>
        <span class="sla-pill"><span class="sla-dot"></span><span id="slaText">Verified within 15 min</span></span>
      </div>
    </div>

    <div id="renewalNotice" class="notice n-warn hidden"></div>

    <!-- STEP 1: ORIGIN-RELATIVE TIER DELTA RAIL -->
    <section class="card" id="screen1">
      <h1 class="step-title" id="s1Title">Choose your plan</h1>
      <p class="step-sub" id="s1Sub">Tap any plan to compare differences against your selected option.</p>

      <div id="tierRail" class="tier-rail"></div>

      <div class="focal-card">
        <div class="focal-price-row">
          <div>
            <span class="focal-price num" id="focalPrice">-</span>
            <span class="focal-period" id="focalPeriod"></span>
          </div>
          <span class="focal-save hidden" id="focalSave"></span>
        </div>
        <div class="focal-tagline" id="focalTagline"></div>
        <div class="focal-specs" id="focalSpecs"></div>
      </div>

      <button type="button" class="btn btn-primary" id="btnToS2">
        <span id="btnToS2Lbl">Continue</span>
      </button>
    </section>

    <!-- STEP 2: SENDER COMMITMENT (2 FIELDS ONLY, EMAIL OPTIONAL) -->
    <section class="card hidden" id="screen2">
      <div class="summary-chip">
        <div class="sc-main" id="s2Summary"></div>
        <button type="button" class="link-btn" id="btnBackToS1">Change</button>
      </div>

      <h1 class="step-title" id="s2Title">Your details</h1>
      <p class="step-sub" id="s2Sub">Pick how you will pay, then enter your contact to unlock transfer details.</p>

      <div class="rail-tabs" id="railTabs">
        <button type="button" class="rail-tab active" data-method="instapay" id="railInstapay">InstaPay</button>
        <button type="button" class="rail-tab" data-method="vf_cash" id="railVfcash">Vodafone Cash</button>
      </div>

      <div class="field-group">
        <label class="field" for="fName" id="lblName">Full name</label>
        <input id="fName" type="text" autocomplete="name" maxlength="120" placeholder="Ahmed Hassan" />
        <div class="field-err hidden" id="errName"></div>
      </div>

      <div class="field-group">
        <label class="field" for="fPhone" id="lblPhone">WhatsApp phone</label>
        <input id="fPhone" type="tel" inputmode="tel" autocomplete="tel" maxlength="32" placeholder="010xxxxxxxx" />
        <div class="field-hint" id="hintPhone">We send your license key or renewal confirmation here.</div>
        <div class="field-err hidden" id="errPhone"></div>
      </div>

      <button type="button" class="toggle-link" id="toggleEmailBtn">+ Add email for receipt (optional)</button>
      <div class="field-group hidden" id="emailWrap">
        <label class="field" for="fEmail" id="lblEmail">Email (optional)</label>
        <input id="fEmail" type="email" autocomplete="email" maxlength="160" placeholder="name@company.com" />
        <div class="field-err hidden" id="errEmail"></div>
      </div>

      <button type="button" class="btn btn-primary" id="btnToS3">
        <span id="btnToS3Lbl">Show transfer details</span>
      </button>
    </section>

    <!-- STEP 3: URL-PINNED TRANSFER BRIDGE -->
    <section class="card hidden" id="screen3">
      <div class="safe-banner">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        <span id="safeSavedLbl">Details saved — safe to switch apps and return.</span>
      </div>

      <h1 class="step-title" id="s3Title">Send the transfer</h1>
      <p class="step-sub" id="s3Sub">Copy the details below, send in your app, then come back to confirm.</p>

      <div class="copy-row" id="destRow">
        <div style="min-width:0;">
          <div class="cr-lbl" id="destLbl">Transfer to</div>
          <div class="cr-val mono" id="destVal">-</div>
        </div>
        <button type="button" class="btn btn-ghost" data-copy-target="destVal" id="copyDestBtn">Copy</button>
      </div>

      <div class="copy-row">
        <div style="min-width:0;">
          <div class="cr-lbl" id="amtLbl">Exact amount</div>
          <div class="cr-val mono num" id="amtVal">-</div>
        </div>
        <button type="button" class="btn btn-ghost" data-copy-target="amtRaw" id="copyAmtBtn">Copy</button>
        <span id="amtRaw" class="hidden"></span>
      </div>

      <div class="copy-row">
        <div style="min-width:0;">
          <div class="cr-lbl" id="claimLbl">Reference note</div>
          <div class="cr-val mono" id="claimVal">-</div>
        </div>
        <button type="button" class="btn btn-ghost" data-copy-target="claimVal" id="copyClaimBtn">Copy</button>
      </div>

      <p class="rail-note" id="railNote"></p>

      <button type="button" class="btn btn-primary" id="btnToS4">
        <span id="btnToS4Lbl">I sent the transfer</span>
      </button>
      <div style="text-align:center;margin-top:10px;">
        <button type="button" class="link-btn" id="btnBackToS2">Edit details</button>
      </div>
    </section>

    <!-- STEP 4: SINGLE PROOF FIELD & SAFE RETRY -->
    <section class="card hidden" id="screen4">
      <div class="summary-chip">
        <div class="sc-main" id="s4Summary"></div>
        <button type="button" class="link-btn" id="btnBackToS3">Back</button>
      </div>

      <h1 class="step-title" id="s4Title">Confirm your transfer</h1>
      <p class="step-sub" id="s4Sub">Paste the transaction reference or the sender number so we can match it quickly.</p>

      <div class="field-group">
        <label class="field" for="fRef" id="lblRef">Transfer reference / sender number</label>
        <input id="fRef" type="text" maxlength="64" placeholder="Reference ID or 010xxxxxxxx" />
        <div class="field-hint" id="hintRef">Paying from another wallet? Enter that wallet number here.</div>
        <div class="field-err hidden" id="errRef"></div>
      </div>

      <div id="submitErrBox" class="err-box hidden"></div>

      <button type="button" class="btn btn-primary" id="btnSubmit">
        <span id="btnSubmitLbl">Confirm &amp; track order</span>
      </button>
    </section>

    <div class="footer-note">
      <span class="trust-line">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        <span id="trustText">Your contacts, chats &amp; keys stay locally on your PC.</span>
      </span>
      <span id="supportWrap" class="hidden">
        <span id="helpPrefix">Need help?</span>
        <a id="supportLink" target="_blank" rel="noopener noreferrer">WhatsApp Support</a>
      </span>
    </div>
  </div>

  <script id="cfg" type="application/json">${cfgJson}</script>
  <script>
    (function () {
      var cfg = JSON.parse(document.getElementById('cfg').textContent || '{}');
      var plans = Array.isArray(cfg.plans) ? cfg.plans : [];
      var hasInsta = Boolean(cfg.instapayHandle);
      var hasVf = Boolean(cfg.vfcashNumber);
      var STORAGE_KEY = 'wf_checkout_state_v2';

      var I18N = {
        en: {
          stepOf: function (s) { return 'Step ' + s + ' of 4'; },
          sla: 'Verified within 15 min',
          s1Title: 'Choose your plan',
          s1Sub: 'Tap any plan to compare differences against your selection.',
          selected: 'Selected',
          continueBtn: function (amt) { return 'Continue · ' + amt; },
          s2Title: 'Your details',
          s2Sub: 'Pick your payment method and enter your contact to unlock transfer info.',
          change: 'Change',
          lblName: 'Full name',
          lblPhone: 'WhatsApp phone',
          hintPhone: 'We send your license key or renewal confirmation here.',
          addEmail: '+ Add email for receipt (optional)',
          hideEmail: '- Hide email',
          lblEmail: 'Email (optional)',
          btnToS3: 'Show transfer details',
          safeSaved: 'Details saved — safe to switch apps and return.',
          s3Title: 'Send the transfer',
          s3Sub: 'Copy the details below, transfer in your app, then return to confirm.',
          destInsta: 'InstaPay number / handle',
          destVf: 'Vodafone Cash number',
          amtLbl: 'Exact amount',
          claimLbl: 'Reference note',
          copy: 'Copy',
          copied: 'Copied',
          noteInsta: 'Paste the reference note inside InstaPay transfer notes for instant matching.',
          noteVf: 'Dial *9# or open Vodafone Cash and send the exact amount from your phone.',
          btnToS4: 'I sent the transfer',
          editDetails: 'Edit details',
          back: 'Back',
          s4Title: 'Confirm your transfer',
          s4Sub: 'Enter the reference ID or sender number so we can match and issue your key.',
          lblRef: 'Transfer reference / sender number',
          hintRef: 'Paying from another number? Enter that sender number here.',
          btnSubmit: 'Confirm & track order',
          submitting: 'Submitting...',
          retry: 'Retry submit',
          trust: 'Your contacts, chats & keys stay locally on your PC.',
          help: 'Need help?',
          supportCta: 'WhatsApp Support',
          renewal: function (k) { return 'Renewing license ' + k + ' — approval extends this same key.'; },
          errName: 'Please enter your name (at least 2 characters).',
          errPhone: 'Please enter a valid phone number (8-15 digits).',
          errEmail: 'Please enter a valid email address.',
          errRef: 'Please enter a transfer reference or sender number (at least 3 characters).',
          perYear: 'per year',
          perDays: function (d) { return 'per ' + d + ' days'; },
          saveYr: function (amt) { return 'Save ' + amt + ' EGP/yr'; },
          eqMo: function (amt) { return '~' + amt + '/mo'; },
          sess: function (n) { return n + ' WA session' + (n === 1 ? '' : 's'); },
          perDay: function (n) { return n.toLocaleString() + ' msgs/day'; },
          unlimitedChecks: 'Unlimited number checks',
          dupShield: 'Duplicate & DNC shield',
          aiReply: 'AI Auto-Reply',
          groupSuite: 'Group Suite',
          multiSess: 'Multi-session',
          mediaSteps: 'Media steps',
          mostPopular: 'Popular',
          bestValue: 'Best value',
          highVol: 'Scale',
        },
        ar: {
          stepOf: function (s) { return 'خطوة ' + s + ' من 4'; },
          sla: 'التأكيد خلال 15 دقيقة',
          s1Title: 'اختر باقتك',
          s1Sub: 'اضغط على أي باقة لمقارنة الفروق مباشرة مع اختيارك الحالي.',
          selected: 'المختارة',
          continueBtn: function (amt) { return 'متابعة · ' + amt; },
          s2Title: 'بياناتك',
          s2Sub: 'اختر طريقة الدفع وأدخل بياناتك لإظهار معلومات التحويل.',
          change: 'تغيير',
          lblName: 'الاسم الكامل',
          lblPhone: 'رقم الواتساب',
          hintPhone: 'سنرسل مفتاح الترخيص أو تأكيد التجديد على هذا الرقم.',
          addEmail: '+ إضافة بريد إلكتروني للإيصال (اختياري)',
          hideEmail: '- إخفاء البريد الإلكتروني',
          lblEmail: 'البريد الإلكتروني (اختياري)',
          btnToS3: 'إظهار بيانات التحويل',
          safeSaved: 'تم حفظ بياناتك — يمكنك التبديل لتطبيق الدفع والعودة بأمان.',
          s3Title: 'أرسل التحويل',
          s3Sub: 'انسخ البيانات التالية وحوّل المبلغ، ثم عد واضغط للتأكيد.',
          destInsta: 'حساب أو رقم إنستاباي',
          destVf: 'رقم فودافون كاش',
          amtLbl: 'المبلغ المطلوب',
          claimLbl: 'كود المرجع للملاحظة',
          copy: 'نسخ',
          copied: 'تم النسخ',
          noteInsta: 'ضع كود المرجع في خانة الملاحظات داخل إنستاباي لتسريع المطابقة.',
          noteVf: 'اطلب *9# أو افتح فودافون كاش وحوّل نفس المبلغ بالضبط.',
          btnToS4: 'تم إرسال التحويل',
          editDetails: 'تعديل البيانات',
          back: 'رجوع',
          s4Title: 'تأكيد التحويل',
          s4Sub: 'أدخل رقم العملية أو الرقم المحول منه لمطابقة الدفع وتفعيل الترخيص.',
          lblRef: 'رقم العملية أو رقم المرسل',
          hintRef: 'إذا حوّلت من رقم آخر، اكتب الرقم المحول منه هنا.',
          btnSubmit: 'تأكيد ومتابعة الطلب',
          submitting: 'جارٍ الإرسال...',
          retry: 'إعادة المحاولة',
          trust: 'جهات اتصالك ومحادثاتك ومفاتيحك تبقى على جهازك فقط.',
          help: 'تحتاج مساعدة؟',
          supportCta: 'دعم واتساب',
          renewal: function (k) { return 'تجديد الترخيص ' + k + ' — سيتم تمديد نفس المفتاح بعد التأكيد.'; },
          errName: 'يرجى كتابة الاسم (حرفين على الأقل).',
          errPhone: 'يرجى إدخال رقم واتساب صحيح (8 إلى 15 رقمًا).',
          errEmail: 'يرجى إدخال بريد إلكتروني صحيح.',
          errRef: 'يرجى إدخال رقم العملية أو رقم المرسل (3 أحرف على الأقل).',
          perYear: 'سنويًا',
          perDays: function (d) { return 'لكل ' + d + ' يوم'; },
          saveYr: function (amt) { return 'وفّر ' + amt + ' ج.م/سنة'; },
          eqMo: function (amt) { return '~' + amt + '/شهر'; },
          sess: function (n) { return n + ' جلسة واتساب'; },
          perDay: function (n) { return n.toLocaleString() + ' رسالة/يوم'; },
          unlimitedChecks: 'فحص أرقام غير محدود',
          dupShield: 'حماية من التكرار و DNC',
          aiReply: 'رد ذكي تلقائي AI',
          groupSuite: 'أدوات الجروبات',
          multiSess: 'تعدد الجلسات',
          mediaSteps: 'خطوات الميديا',
          mostPopular: 'الأكثر طلبًا',
          bestValue: 'أفضل قيمة',
          highVol: 'للشركات',
        }
      };

      var CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

      function normalizeDigits(str) {
        return String(str || '').replace(/[\\u0660-\\u0669]/g, function (d) {
          return String(d.charCodeAt(0) - 1632);
        }).replace(/[\\u06F0-\\u06F9]/g, function (d) {
          return String(d.charCodeAt(0) - 1776);
        });
      }

      function normalizeWaPhone(raw) {
        var digits = normalizeDigits(raw).replace(/\\D/g, '');
        if (digits.indexOf('00') === 0) digits = digits.slice(2);
        if (digits.length === 11 && digits.indexOf('0') === 0) digits = '2' + digits;
        return digits;
      }

      function maskKey(k) {
        if (!k || k.length <= 8) return k || '';
        return k.slice(0, 7) + '****-' + k.slice(-4);
      }

      function shortHash(str) {
        var h = 2166136261;
        for (var i = 0; i < str.length; i++) {
          h ^= str.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        var out = '';
        var v = h >>> 0;
        for (var j = 0; j < 4; j++) {
          out += alphabet[v % alphabet.length];
          v = Math.floor(v / alphabet.length);
        }
        return 'WF-' + out;
      }

      function getPlanObj(slug) {
        for (var i = 0; i < plans.length; i++) {
          if (plans[i].plan === slug) return plans[i];
        }
        return plans[0] || null;
      }

      function starterPrice() {
        var s = getPlanObj('starter-monthly');
        return s ? Number(s.priceEgp || 0) : 0;
      }

      function readHashState() {
        try {
          var h = location.hash ? location.hash.slice(1) : '';
          if (!h) return null;
          var p = new URLSearchParams(h);
          var step = Number(p.get('s') || 0);
          if (!step) return null;
          return {
            step: step,
            plan: p.get('p') || '',
            method: p.get('m') || '',
            name: p.get('n') || '',
            phone: p.get('ph') || '',
            email: p.get('e') || '',
            claimRef: p.get('r') || '',
            lang: p.get('l') || '',
          };
        } catch (e) { return null; }
      }

      function readLocalState() {
        try {
          var raw = localStorage.getItem(STORAGE_KEY);
          if (!raw) return null;
          return JSON.parse(raw);
        } catch (e) { return null; }
      }

      function saveState() {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (e) {}
        try {
          var p = new URLSearchParams();
          p.set('s', String(state.step));
          p.set('p', state.plan);
          p.set('m', state.method);
          p.set('l', state.lang);
          if (state.name) p.set('n', state.name);
          if (state.phone) p.set('ph', state.phone);
          if (state.email) p.set('e', state.email);
          if (state.claimRef) p.set('r', state.claimRef);
          history.replaceState(null, '', location.pathname + location.search + '#' + p.toString());
        } catch (e) {}
      }

      // Initialize state (restore across 90s mobile app switches)
      var queryLang = new URLSearchParams(location.search).get('lang');
      var defaultLang = (queryLang === 'ar' || queryLang === 'en')
        ? queryLang
        : ((navigator.language || '').toLowerCase().indexOf('ar') === 0 ? 'ar' : 'en');

      var defaultPlan = cfg.preselectedPlan || (plans[0] ? plans[0].plan : 'starter-monthly');
      var defaultMethod = hasInsta ? 'instapay' : (hasVf ? 'vf_cash' : 'instapay');

      var saved = readHashState() || readLocalState();
      var state = {
        step: 1,
        lang: defaultLang,
        plan: defaultPlan,
        method: defaultMethod,
        name: '',
        phone: '',
        email: '',
        ref: '',
        claimRef: '',
      };
      if (saved) {
        if (saved.lang === 'ar' || saved.lang === 'en') state.lang = saved.lang;
        if (saved.plan && getPlanObj(saved.plan)) state.plan = saved.plan;
        if (saved.method === 'instapay' || saved.method === 'vf_cash') state.method = saved.method;
        if (saved.name) state.name = saved.name;
        if (saved.phone) state.phone = saved.phone;
        if (saved.email) state.email = saved.email;
        if (saved.claimRef) state.claimRef = saved.claimRef;
        if (saved.ref) state.ref = saved.ref;
        if (saved.step >= 3 && state.name && state.phone && state.claimRef) {
          state.step = saved.step === 4 ? 4 : 3;
        } else if (saved.step === 2) {
          state.step = 2;
        }
      }
      // Explicit ?plan= in query overrides stale saved plan when starting fresh at step 1
      if (new URLSearchParams(location.search).get('plan') && state.step === 1 && getPlanObj(defaultPlan)) {
        state.plan = defaultPlan;
      }

      if (!hasInsta && hasVf) state.method = 'vf_cash';
      if (!hasVf && hasInsta) state.method = 'instapay';

      // Populate inputs
      document.getElementById('fName').value = state.name;
      document.getElementById('fPhone').value = state.phone;
      document.getElementById('fEmail').value = state.email;
      document.getElementById('fRef').value = state.ref;
      if (state.email) document.getElementById('emailWrap').classList.remove('hidden');

      if (cfg.supportWhatsapp) {
        var swDigits = normalizeWaPhone(cfg.supportWhatsapp);
        if (swDigits) {
          document.getElementById('supportWrap').classList.remove('hidden');
          document.getElementById('supportLink').href = 'https://wa.me/' + swDigits;
        }
      }

      function t() { return I18N[state.lang] || I18N.en; }

      function tierShortLabel(p) {
        if (p.plan === 'starter-monthly') return state.lang === 'ar' ? 'الأساسية' : 'Starter';
        if (p.plan === 'pro-monthly') return state.lang === 'ar' ? 'برو' : 'Pro';
        if (p.plan === 'agency-monthly') return state.lang === 'ar' ? 'الشركات' : 'Agency';
        if (p.plan === 'annual') return state.lang === 'ar' ? 'السنوية' : 'Annual';
        return p.label;
      }

      function tierTag(p) {
        var tr = t();
        if (p.plan === 'pro-monthly') return { text: tr.mostPopular, ok: false };
        if (p.plan === 'annual') return { text: tr.bestValue, ok: true };
        if (p.plan === 'agency-monthly') return { text: tr.highVol, ok: false };
        return null;
      }

      function deltaLabel(peer, origin) {
        var tr = t();
        if (peer.plan === origin.plan) return tr.selected;
        var pEnt = peer.entitlements || {};
        var oEnt = origin.entitlements || {};
        if (peer.durationDays >= 360 || origin.durationDays >= 360) {
          var pMo = Math.round(Number(peer.priceEgp || 0) / Math.max(1, peer.durationDays / 30));
          var ds = Number(pEnt.maxSessions || 1) - Number(oEnt.maxSessions || 1);
          var dsStr = (ds > 0 ? '+' : '') + ds + ' sess';
          if (state.lang === 'ar') dsStr = (ds > 0 ? '+' : '') + ds + ' جلسة';
          return tr.eqMo(pMo) + ' · ' + dsStr;
        }
        var dp = Number(peer.priceEgp || 0) - Number(origin.priceEgp || 0);
        var ds2 = Number(pEnt.maxSessions || 1) - Number(oEnt.maxSessions || 1);
        var pStr = (dp > 0 ? '+' : '') + dp.toLocaleString() + (state.lang === 'ar' ? ' ج' : ' EGP');
        var sStr = (ds2 > 0 ? '+' : '') + ds2 + (state.lang === 'ar' ? ' جلسة' : ' sess');
        return pStr + ' · ' + sStr;
      }

      function renderTierRailAndFocal() {
        var tr = t();
        var origin = getPlanObj(state.plan);
        if (!origin) return;

        var rail = document.getElementById('tierRail');
        rail.innerHTML = '';
        for (var i = 0; i < plans.length; i++) {
          (function (p) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tier-chip' + (p.plan === origin.plan ? ' active' : '');
            var tg = tierTag(p);
            btn.innerHTML =
              '<div class="tc-top"><span class="tc-name"></span>' +
              (tg ? '<span class="tc-tag' + (tg.ok ? ' ok' : '') + '">' + tg.text + '</span>' : '') +
              '</div><div class="tc-delta"></div>';
            btn.querySelector('.tc-name').textContent = tierShortLabel(p);
            btn.querySelector('.tc-delta').textContent = deltaLabel(p, origin);
            btn.addEventListener('click', function () {
              state.plan = p.plan;
              saveState();
              renderAll();
            });
            rail.appendChild(btn);
          })(plans[i]);
        }

        var amtText = origin.priceEgp.toLocaleString() + ' EGP';
        document.getElementById('focalPrice').textContent = amtText;
        document.getElementById('focalPeriod').textContent =
          origin.durationDays >= 360 ? tr.perYear : tr.perDays(origin.durationDays);

        var saveEl = document.getElementById('focalSave');
        var sPrice = starterPrice();
        if (origin.plan === 'annual' && sPrice > 0) {
          var saved = sPrice * 12 - Number(origin.priceEgp || 0);
          if (saved > 0) {
            saveEl.textContent = tr.saveYr(saved.toLocaleString());
            saveEl.classList.remove('hidden');
          } else {
            saveEl.classList.add('hidden');
          }
        } else {
          saveEl.classList.add('hidden');
        }

        document.getElementById('focalTagline').textContent =
          state.lang === 'ar' ? (origin.labelAr || origin.tagline || '') : (origin.tagline || origin.label);

        var ent = origin.entitlements || {};
        var specs = [
          tr.sess(Number(ent.maxSessions || 1)),
          tr.perDay(Number(ent.maxMessagesPerDay || 150)),
          tr.unlimitedChecks,
        ];
        if (ent.allowDuplicateCheck !== false) specs.push(tr.dupShield);
        if (ent.allowAiAutoReply !== false) specs.push(tr.aiReply);
        if (ent.allowGroupSuite) specs.push(tr.groupSuite);
        if (ent.allowMultiSessionCampaign) specs.push(tr.multiSess);
        if (ent.allowMediaSteps) specs.push(tr.mediaSteps);

        var specsWrap = document.getElementById('focalSpecs');
        specsWrap.innerHTML = '';
        for (var j = 0; j < specs.length; j++) {
          var item = document.createElement('div');
          item.className = 'spec-item';
          item.innerHTML = CHECK_SVG + '<span></span>';
          item.querySelector('span').textContent = specs[j];
          specsWrap.appendChild(item);
        }

        document.getElementById('btnToS2Lbl').textContent = tr.continueBtn(amtText);
      }

      function renderAll() {
        var tr = t();
        document.documentElement.lang = state.lang;
        document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
        document.querySelectorAll('.lang-btn').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-lang') === state.lang);
        });

        for (var s = 1; s <= 4; s++) {
          var seg = document.getElementById('seg' + s);
          seg.className = 'p-seg' + (s < state.step ? ' done' : (s === state.step ? ' current' : ''));
          document.getElementById('screen' + s).classList.toggle('hidden', s !== state.step);
        }
        document.getElementById('stepCounter').textContent = tr.stepOf(state.step);
        document.getElementById('slaText').textContent = tr.sla;

        if (cfg.licenseKey) {
          var rn = document.getElementById('renewalNotice');
          rn.textContent = tr.renewal(maskKey(cfg.licenseKey));
          rn.classList.remove('hidden');
        }

        document.getElementById('s1Title').textContent = tr.s1Title;
        document.getElementById('s1Sub').textContent = tr.s1Sub;
        document.getElementById('s2Title').textContent = tr.s2Title;
        document.getElementById('s2Sub').textContent = tr.s2Sub;
        document.getElementById('btnBackToS1').textContent = tr.change;
        document.getElementById('lblName').textContent = tr.lblName;
        document.getElementById('lblPhone').textContent = tr.lblPhone;
        document.getElementById('hintPhone').textContent = tr.hintPhone;
        document.getElementById('lblEmail').textContent = tr.lblEmail;
        document.getElementById('toggleEmailBtn').textContent =
          document.getElementById('emailWrap').classList.contains('hidden') ? tr.addEmail : tr.hideEmail;
        document.getElementById('btnToS3Lbl').textContent = tr.btnToS3;

        document.getElementById('safeSavedLbl').textContent = tr.safeSaved;
        document.getElementById('s3Title').textContent = tr.s3Title;
        document.getElementById('s3Sub').textContent = tr.s3Sub;
        document.getElementById('amtLbl').textContent = tr.amtLbl;
        document.getElementById('claimLbl').textContent = tr.claimLbl;
        document.getElementById('btnToS4Lbl').textContent = tr.btnToS4;
        document.getElementById('btnBackToS2').textContent = tr.editDetails;

        document.getElementById('s4Title').textContent = tr.s4Title;
        document.getElementById('s4Sub').textContent = tr.s4Sub;
        document.getElementById('btnBackToS3').textContent = tr.back;
        document.getElementById('lblRef').textContent = tr.lblRef;
        document.getElementById('hintRef').textContent = tr.hintRef;
        document.getElementById('btnSubmitLbl').textContent = tr.btnSubmit;

        document.getElementById('trustText').textContent = tr.trust;
        document.getElementById('helpPrefix').textContent = tr.help;
        document.getElementById('supportLink').textContent = tr.supportCta;

        var activePlan = getPlanObj(state.plan);
        var amt = activePlan ? activePlan.priceEgp.toLocaleString() + ' EGP' : '-';
        if (activePlan) {
          document.getElementById('s2Summary').textContent = tierShortLabel(activePlan) + ' · ' + amt;
          document.getElementById('s4Summary').textContent =
            tierShortLabel(activePlan) + ' · ' + amt + (state.claimRef ? ' · ' + state.claimRef : '');
          document.getElementById('amtVal').textContent = amt;
          document.getElementById('amtRaw').textContent = String(activePlan.priceEgp);
        }

        // Rail tabs
        var rInsta = document.getElementById('railInstapay');
        var rVf = document.getElementById('railVfcash');
        if (!hasInsta && hasVf) rInsta.classList.add('hidden');
        if (!hasVf && hasInsta) rVf.classList.add('hidden');
        rInsta.classList.toggle('active', state.method === 'instapay');
        rVf.classList.toggle('active', state.method === 'vf_cash');

        var destVal = state.method === 'instapay' ? cfg.instapayHandle : cfg.vfcashNumber;
        document.getElementById('destRow').classList.toggle('hidden', !destVal);
        document.getElementById('destLbl').textContent = state.method === 'instapay' ? tr.destInsta : tr.destVf;
        document.getElementById('destVal').textContent = destVal || '-';
        document.getElementById('claimVal').textContent = state.claimRef || '-';
        document.getElementById('railNote').textContent = state.method === 'instapay' ? tr.noteInsta : tr.noteVf;

        renderTierRailAndFocal();
      }

      function showFieldErr(inputId, errId, msg) {
        var inp = document.getElementById(inputId);
        var err = document.getElementById(errId);
        if (msg) {
          inp.classList.add('invalid');
          err.textContent = msg;
          err.classList.remove('hidden');
        } else {
          inp.classList.remove('invalid');
          err.textContent = '';
          err.classList.add('hidden');
        }
      }

      // Wire language toggle
      document.querySelectorAll('.lang-btn').forEach(function (b) {
        b.addEventListener('click', function () {
          state.lang = b.getAttribute('data-lang') === 'ar' ? 'ar' : 'en';
          saveState();
          renderAll();
        });
      });

      // Rail selector
      document.getElementById('railInstapay').addEventListener('click', function () {
        state.method = 'instapay';
        saveState();
        renderAll();
      });
      document.getElementById('railVfcash').addEventListener('click', function () {
        state.method = 'vf_cash';
        saveState();
        renderAll();
      });

      // Optional email toggle
      document.getElementById('toggleEmailBtn').addEventListener('click', function () {
        document.getElementById('emailWrap').classList.toggle('hidden');
        renderAll();
      });

      // Live input persistence (never lose data on reload)
      document.getElementById('fName').addEventListener('input', function () {
        state.name = this.value;
        showFieldErr('fName', 'errName', '');
        saveState();
      });
      document.getElementById('fPhone').addEventListener('input', function () {
        state.phone = normalizeDigits(this.value);
        showFieldErr('fPhone', 'errPhone', '');
        saveState();
      });
      document.getElementById('fEmail').addEventListener('input', function () {
        state.email = this.value;
        showFieldErr('fEmail', 'errEmail', '');
        saveState();
      });
      document.getElementById('fRef').addEventListener('input', function () {
        state.ref = normalizeDigits(this.value);
        showFieldErr('fRef', 'errRef', '');
        saveState();
      });

      // Navigation
      document.getElementById('btnToS2').addEventListener('click', function () {
        state.step = 2;
        saveState();
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      document.getElementById('btnBackToS1').addEventListener('click', function () {
        state.step = 1;
        saveState();
        renderAll();
      });
      document.getElementById('btnToS3').addEventListener('click', function () {
        var tr = t();
        var name = document.getElementById('fName').value.trim();
        var phone = normalizeDigits(document.getElementById('fPhone').value).trim();
        var email = document.getElementById('fEmail').value.trim();
        var digits = phone.replace(/[+\\s-]/g, '');
        var ok = true;

        if (name.length < 2) { showFieldErr('fName', 'errName', tr.errName); ok = false; }
        if (!/^\\d{8,15}$/.test(digits)) { showFieldErr('fPhone', 'errPhone', tr.errPhone); ok = false; }
        if (email && !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) { showFieldErr('fEmail', 'errEmail', tr.errEmail); ok = false; }
        if (!ok) return;

        state.name = name;
        state.phone = phone;
        state.email = email;
        state.claimRef = shortHash(state.plan + '|' + digits + '|' + (cfg.hwid || ''));
        state.step = 3;
        saveState();
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      document.getElementById('btnBackToS2').addEventListener('click', function () {
        state.step = 2;
        saveState();
        renderAll();
      });
      document.getElementById('btnToS4').addEventListener('click', function () {
        state.step = 4;
        saveState();
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      document.getElementById('btnBackToS3').addEventListener('click', function () {
        state.step = 3;
        saveState();
        renderAll();
      });

      // Copy buttons with fallback
      document.querySelectorAll('[data-copy-target]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var targetId = btn.getAttribute('data-copy-target');
          var txt = (document.getElementById(targetId).textContent || '').trim();
          if (!txt || txt === '-') return;
          var done = function () {
            btn.classList.add('copied');
            btn.textContent = t().copied;
            setTimeout(function () {
              btn.classList.remove('copied');
              btn.textContent = t().copy;
            }, 1400);
          };
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(txt).then(done).catch(done);
          } else {
            var ta = document.createElement('textarea');
            ta.value = txt;
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (e) {}
            ta.remove();
            done();
          }
        });
      });

      // Submit order (never clear inputs on error)
      document.getElementById('btnSubmit').addEventListener('click', function () {
        var tr = t();
        var ref = normalizeDigits(document.getElementById('fRef').value).trim();
        var errBox = document.getElementById('submitErrBox');
        errBox.classList.add('hidden');
        if (ref.length < 3) {
          showFieldErr('fRef', 'errRef', tr.errRef);
          return;
        }
        state.ref = ref;
        saveState();

        var btn = document.getElementById('btnSubmit');
        var lbl = document.getElementById('btnSubmitLbl');
        btn.disabled = true;
        lbl.textContent = tr.submitting;

        fetch('/api/checkout/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            plan: state.plan,
            paymentMethod: state.method,
            customerName: state.name,
            customerPhone: state.phone,
            customerEmail: state.email,
            transferRef: ref,
            licenseKey: cfg.licenseKey || '',
            hwid: cfg.hwid || ''
          })
        })
          .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, data: d }; }); })
          .then(function (r) {
            if (!r.ok || !r.data.success) {
              throw new Error((r.data && r.data.error) || 'Failed to submit order.');
            }
            try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
            location.href = '/checkout/status?orderId=' + encodeURIComponent(r.data.orderId) + '&lang=' + encodeURIComponent(state.lang);
          })
          .catch(function (err) {
            errBox.textContent = err.message || 'Network error. Your details are saved — tap Retry.';
            errBox.classList.remove('hidden');
            btn.disabled = false;
            lbl.textContent = tr.retry;
          });
      });

      renderAll();
    })();
  </script>
</body>
</html>`;
}

function renderStatusPage(config) {
  const cfgJson = safeJsonForScript(config);
  return `<!doctype html>
<html lang="en" dir="ltr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Whats-Flow — Order Status</title>
  <style>${CALM_STYLE}</style>
</head>
<body>
  <div class="container" style="padding-top:24px;">
    <div class="topbar">
      <div class="brand">
        <div class="mark">
          <span></span><span></span><span class="b"></span>
          <span></span><span class="d"></span><span></span>
          <span></span><span></span><span class="b"></span>
        </div>
        <span class="brand-name">Whats-Flow</span>
      </div>
      <div class="lang-toggle" role="group" aria-label="Language">
        <button type="button" class="lang-btn active" data-lang="en">EN</button>
        <button type="button" class="lang-btn" data-lang="ar">عربي</button>
      </div>
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:14px;">
        <div id="statusIcon" class="status-icon-wrap si-pending" style="margin-bottom:0;">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        </div>
        <span id="statusBadge" class="status-pill st-pending">Checking</span>
      </div>

      <div id="pendingBox" class="hidden">
        <h1 class="step-title" id="pTitle">Payment under review</h1>
        <p class="step-sub" id="pSub" style="margin-bottom:10px;">Your transfer has been received and will usually be verified within 15 minutes. Keep this page open — your key appears here automatically.</p>
        <button type="button" class="btn btn-ghost" id="manualCheckBtn">Check status now</button>
      </div>

      <div id="paidNewBox" class="hidden">
        <h1 class="step-title" id="nTitle">License ready</h1>
        <p class="step-sub" id="nSub" style="margin-bottom:6px;">Copy the key below and paste it inside Whats-Flow to activate your PC.</p>
        <div class="key-box">
          <div id="issuedKey" class="key-text mono"></div>
          <button type="button" id="copyKeyBtn" class="btn btn-ghost">Copy</button>
        </div>
        <div class="mono" style="font-size:12px;color:var(--muted);" id="paidNewMeta"></div>
      </div>

      <div id="paidRenewBox" class="hidden">
        <h1 class="step-title" id="rTitle">License extended</h1>
        <p class="step-sub" id="renewMsg" style="margin-bottom:0;"></p>
      </div>

      <div id="rejectedBox" class="hidden">
        <h1 class="step-title" id="xTitle">Order could not be confirmed</h1>
        <div class="notice n-bad" style="margin-top:8px;">
          <div id="rejectReason"></div>
        </div>
        <div id="supportWrap" class="hidden" style="margin-top:8px;">
          <a id="supportLink" target="_blank" rel="noopener noreferrer" class="btn btn-ghost">WhatsApp Support</a>
        </div>
      </div>

      <div id="errorBox" class="err-box hidden" style="margin-top:12px;"></div>

      <div style="margin-top:20px;padding-top:14px;border-top:1px solid var(--border);" class="row-between">
        <div>
          <div style="font-size:10.5px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:0.06em;">Order ID</div>
          <div id="orderIdVal" class="mono" style="font-size:12.5px;font-weight:700;margin-top:2px;">-</div>
        </div>
        <a href="/checkout" class="btn btn-ghost" id="backLink">Back to Checkout</a>
      </div>
    </div>
  </div>

  <script id="cfg" type="application/json">${cfgJson}</script>
  <script>
    (function () {
      var cfg = JSON.parse(document.getElementById('cfg').textContent || '{}');
      var orderId = cfg.orderId || '';
      var ql = new URLSearchParams(location.search).get('lang');
      var lang = (ql === 'ar' || ql === 'en') ? ql : ((navigator.language || '').toLowerCase().indexOf('ar') === 0 ? 'ar' : 'en');
      var timer = null;
      var pollDelay = 5000;
      var lastData = null;

      var T = {
        en: {
          pTitle: 'Payment under review',
          pSub: 'Your transfer has been received and is typically verified within 15 minutes. This page updates automatically and reveals your key once approved.',
          checkNow: 'Check status now',
          nTitle: 'License ready',
          nSub: 'Copy the key below and paste it inside Whats-Flow to activate your PC.',
          rTitle: 'License extended',
          rMsg: function (k, d) { return 'Your license ' + k + ' has been extended' + (d ? ' until ' + d : '') + '. Open Whats-Flow and click Refresh / Check Renewal.'; },
          xTitle: 'Order could not be confirmed',
          xFallback: 'Please contact support with your Order ID.',
          copy: 'Copy',
          copied: 'Copied',
          support: 'WhatsApp Support',
          back: 'Back to Checkout',
          invalid: 'Invalid or missing order ID.',
        },
        ar: {
          pTitle: 'الطلب قيد المراجعة',
          pSub: 'تم استلام بيانات التحويل وعادةً يتم التأكيد خلال 15 دقيقة. يتم تحديث هذه الصفحة تلقائيًا وسيظهر مفتاحك فور الموافقة.',
          checkNow: 'تحديث الحالة الآن',
          nTitle: 'مفتاح الترخيص جاهز',
          nSub: 'انسخ المفتاح التالي وأدخله داخل برنامج Whats-Flow للتفعيل.',
          rTitle: 'تم تمديد الترخيص',
          rMsg: function (k, d) { return 'تم تمديد الترخيص ' + k + (d ? ' حتى ' + d : '') + '. افتح البرنامج واضغط Refresh / Check Renewal.'; },
          xTitle: 'تعذر تأكيد الطلب',
          xFallback: 'يرجى التواصل مع الدعم وإرسال رقم الطلب.',
          copy: 'نسخ',
          copied: 'تم النسخ',
          support: 'دعم واتساب',
          back: 'العودة للدفع',
          invalid: 'رقم الطلب غير صحيح أو مفقود.',
        }
      };

      var ICON_PENDING = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
      var ICON_PAID = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      var ICON_BAD = '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';

      document.getElementById('orderIdVal').textContent = orderId || '-';
      if (cfg.supportWhatsapp) {
        var swDigits = String(cfg.supportWhatsapp).replace(/\\D/g, '');
        if (swDigits.indexOf('00') === 0) swDigits = swDigits.slice(2);
        if (swDigits.length === 11 && swDigits.indexOf('0') === 0) swDigits = '2' + swDigits;
        if (swDigits) {
          document.getElementById('supportWrap').classList.remove('hidden');
          document.getElementById('supportLink').href = 'https://wa.me/' + swDigits;
        }
      }

      function applyLang() {
        var tr = T[lang] || T.en;
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
        document.querySelectorAll('.lang-btn').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-lang') === lang);
        });
        document.getElementById('pTitle').textContent = tr.pTitle;
        document.getElementById('pSub').textContent = tr.pSub;
        document.getElementById('manualCheckBtn').textContent = tr.checkNow;
        document.getElementById('nTitle').textContent = tr.nTitle;
        document.getElementById('nSub').textContent = tr.nSub;
        document.getElementById('rTitle').textContent = tr.rTitle;
        document.getElementById('xTitle').textContent = tr.xTitle;
        document.getElementById('supportLink').textContent = tr.support;
        document.getElementById('backLink').textContent = tr.back;
        if (lastData) renderData(lastData);
      }

      function showOnly(id) {
        ['pendingBox', 'paidNewBox', 'paidRenewBox', 'rejectedBox'].forEach(function (boxId) {
          document.getElementById(boxId).classList.toggle('hidden', boxId !== id);
        });
      }

      function stopPolling() {
        if (timer) { clearTimeout(timer); timer = null; }
      }

      function scheduleNext() {
        stopPolling();
        if (document.hidden) return;
        timer = setTimeout(poll, pollDelay);
        pollDelay = Math.min(30000, Math.round(pollDelay * 1.5));
      }

      function renderData(d) {
        var tr = T[lang] || T.en;
        var badge = document.getElementById('statusBadge');
        var icon = document.getElementById('statusIcon');
        badge.textContent = d.status;
        if (d.status === 'pending') {
          badge.className = 'status-pill st-pending';
          icon.className = 'status-icon-wrap si-pending';
          icon.innerHTML = ICON_PENDING;
          showOnly('pendingBox');
          return;
        }
        stopPolling();
        if (d.status === 'paid') {
          badge.className = 'status-pill st-paid';
          icon.className = 'status-icon-wrap si-paid';
          icon.innerHTML = ICON_PAID;
          var expDate = d.expiresAt ? String(d.expiresAt).slice(0, 10) : '';
          if (d.isRenewal) {
            showOnly('paidRenewBox');
            document.getElementById('renewMsg').textContent = tr.rMsg(d.issuedLicenseKey || '', expDate);
          } else {
            showOnly('paidNewBox');
            document.getElementById('issuedKey').textContent = d.issuedLicenseKey || '';
            document.getElementById('paidNewMeta').textContent = 'Plan: ' + (d.plan || '') + (expDate ? ' | Expires: ' + expDate : '');
          }
          return;
        }
        badge.className = 'status-pill st-bad';
        icon.className = 'status-icon-wrap si-bad';
        icon.innerHTML = ICON_BAD;
        showOnly('rejectedBox');
        document.getElementById('rejectReason').textContent = d.rejectReason || tr.xFallback;
      }

      function poll() {
        var tr = T[lang] || T.en;
        if (!orderId) {
          document.getElementById('statusBadge').textContent = 'Invalid';
          document.getElementById('statusBadge').className = 'status-pill st-bad';
          document.getElementById('statusIcon').className = 'status-icon-wrap si-bad';
          document.getElementById('statusIcon').innerHTML = ICON_BAD;
          var eb = document.getElementById('errorBox');
          eb.textContent = tr.invalid;
          eb.classList.remove('hidden');
          stopPolling();
          return;
        }
        fetch('/api/checkout/status?orderId=' + encodeURIComponent(orderId), { cache: 'no-store' })
          .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, data: d }; }); })
          .then(function (r) {
            if (!r.ok || !r.data.success) throw new Error((r.data && r.data.error) || 'Order not found.');
            document.getElementById('errorBox').classList.add('hidden');
            lastData = r.data;
            renderData(r.data);
            if (r.data.status === 'pending') scheduleNext();
          })
          .catch(function (err) {
            var eb = document.getElementById('errorBox');
            eb.textContent = err.message || 'Unable to check status.';
            eb.classList.remove('hidden');
            scheduleNext();
          });
      }

      document.querySelectorAll('.lang-btn').forEach(function (b) {
        b.addEventListener('click', function () {
          lang = b.getAttribute('data-lang') === 'ar' ? 'ar' : 'en';
          applyLang();
        });
      });

      document.getElementById('manualCheckBtn').addEventListener('click', function () {
        pollDelay = 5000;
        poll();
      });

      document.getElementById('copyKeyBtn').addEventListener('click', function () {
        var key = document.getElementById('issuedKey').textContent || '';
        if (!key) return;
        var btn = this;
        var done = function () {
          btn.classList.add('copied');
          btn.textContent = (T[lang] || T.en).copied;
          setTimeout(function () {
            btn.classList.remove('copied');
            btn.textContent = (T[lang] || T.en).copy;
          }, 1400);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(key).then(done).catch(done);
        } else { done(); }
      });

      document.addEventListener('visibilitychange', function () {
        if (document.hidden) stopPolling();
        else if (lastData && lastData.status === 'pending') { pollDelay = 5000; poll(); }
      });

      applyLang();
      poll();
    })();
  </script>
</body>
</html>`;
}

module.exports = { renderCheckoutPage, renderStatusPage };
