function safeJsonForScript(obj) {
  return JSON.stringify(obj == null ? {} : obj).replace(/</g, '\\u003c');
}

const CHECKOUT_STYLE = `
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
    --shadow-lg: 0 24px 60px rgba(20, 20, 19, 0.06), 0 1px 3px rgba(20, 20, 19, 0.04);
    --shadow-sm: 0 1px 2px rgba(20, 20, 19, 0.04);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
  .num { font-variant-numeric: tabular-nums; }
  .hidden { display: none !important; }

  /* Stripe-like split viewport shell */
  .shell {
    min-height: 100vh;
    display: grid;
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  }
  .pane-summary {
    background: var(--bg);
    border-right: 1px solid var(--border);
    padding: 40px 44px 48px;
    display: flex;
    justify-content: flex-end;
  }
  .pane-pay {
    background: var(--panel);
    padding: 40px 44px 48px;
    display: flex;
    justify-content: flex-start;
  }
  .pane-inner {
    width: 100%;
    max-width: 490px;
  }

  /* Brand Header */
  .brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 28px;
  }
  .brand-left {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .mark {
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: var(--cta-bg);
    display: grid;
    grid-template-columns: repeat(3, 4.5px);
    gap: 2.5px;
    place-content: center;
    flex-shrink: 0;
  }
  .mark span { width: 4.5px; height: 4.5px; border-radius: 1px; background: var(--cta-ink); }
  .mark span.b { background: var(--accent); }
  .mark span.d { opacity: 0.25; }
  .brand-name { font-size: 14px; font-weight: 700; letter-spacing: -0.02em; }
  .mode-pill {
    font-size: 10px;
    font-family: ui-monospace, SFMono-Regular, monospace;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: var(--panel);
    color: var(--muted);
    font-weight: 600;
  }

  /* Stripe-style Hero Price Block */
  .hero {
    margin-bottom: 22px;
  }
  .hero-label {
    font-size: 13px;
    color: var(--muted);
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .hero-price-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-top: 4px;
    flex-wrap: wrap;
  }
  .hero-price {
    font-size: 38px;
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .hero-period {
    font-size: 13px;
    color: var(--muted);
    font-weight: 500;
  }
  .hero-sub {
    margin-top: 6px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .hero-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    border: 1px solid transparent;
  }
  .hb-accent { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-bd); }
  .hb-ok { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .hb-dark { background: var(--cta-bg); color: var(--cta-ink); }

  /* Emphasized Plan Stack */
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
  }
  .section-label {
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
    font-weight: 600;
  }
  .plan-stack {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 22px;
  }
  .plan-item {
    width: 100%;
    text-align: left;
    background: var(--panel);
    border: 1.5px solid var(--border);
    border-radius: 14px;
    padding: 14px 16px;
    cursor: pointer;
    font-family: inherit;
    color: var(--text);
    transition: border-color 140ms ease, box-shadow 140ms ease, transform 120ms ease;
    box-shadow: var(--shadow-sm);
    position: relative;
  }
  .plan-item:hover {
    border-color: var(--border-strong);
  }
  .plan-item.active {
    border-color: var(--text);
    box-shadow: 0 0 0 3px rgba(20, 20, 19, 0.07), var(--shadow-sm);
  }
  .plan-item.recommended:not(.active) {
    border-color: var(--accent-bd);
  }
  .plan-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .plan-title-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .plan-radio {
    width: 17px;
    height: 17px;
    border-radius: 999px;
    border: 1.5px solid var(--border-strong);
    display: grid;
    place-items: center;
    flex-shrink: 0;
    margin-top: 2px;
    transition: border-color 140ms ease, background 140ms ease;
  }
  .plan-item.active .plan-radio {
    border-color: var(--text);
    background: var(--text);
  }
  .plan-radio-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: #ffffff;
    opacity: 0;
    transition: opacity 120ms ease;
  }
  .plan-item.active .plan-radio-dot { opacity: 1; }
  .plan-name-row {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  .plan-name {
    font-size: 14px;
    font-weight: 650;
    letter-spacing: -0.01em;
  }
  .plan-tagline {
    font-size: 12px;
    color: var(--muted);
    margin-top: 2px;
  }
  .plan-price-col {
    text-align: right;
    flex-shrink: 0;
  }
  .plan-price {
    font-size: 16px;
    font-weight: 700;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .plan-dur {
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }
  .plan-equiv {
    font-size: 10.5px;
    color: var(--ok-ink);
    font-weight: 600;
    margin-top: 1px;
    white-space: nowrap;
  }
  .plan-features {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    margin-top: 11px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
    padding-left: 27px;
  }
  .feat-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    color: var(--text);
    font-weight: 500;
  }
  .feat-chip.muted {
    color: var(--muted);
    font-weight: 400;
  }
  .feat-check {
    width: 13px;
    height: 13px;
    color: var(--accent);
    flex-shrink: 0;
  }
  .feat-chip.core .feat-check {
    color: var(--ok-ink);
  }

  /* Stripe Order Summary Ledger */
  .summary-ledger {
    border-top: 1px solid var(--border);
    padding-top: 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 13px;
  }
  .ledger-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .ledger-row.muted { color: var(--muted); font-size: 12.5px; }
  .ledger-row.total {
    border-top: 1px solid var(--border);
    padding-top: 12px;
    margin-top: 4px;
    font-size: 15px;
    font-weight: 700;
  }
  .ledger-save {
    color: var(--ok-ink);
    background: var(--ok-bg);
    border: 1px solid var(--ok-bd);
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
  }
  .trust-strip {
    margin-top: 20px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .trust-strip svg { width: 14px; height: 14px; flex-shrink: 0; color: var(--text); opacity: 0.7; }

  /* Right Payment Pane */
  .pay-head {
    margin-bottom: 18px;
  }
  .pay-head h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.02em;
  }
  .pay-head .ar {
    font-size: 12.5px;
    color: var(--muted);
    margin-top: 2px;
  }
  .notice {
    border-radius: 12px;
    padding: 12px 14px;
    font-size: 12.5px;
    margin-bottom: 16px;
    border: 1px solid transparent;
  }
  .n-warn { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .n-ok { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .n-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }

  /* Stripe-style Payment Method Tabs */
  .method-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 12px;
  }
  .method-tab {
    display: flex;
    align-items: center;
    gap: 9px;
    border: 1.5px solid var(--border);
    background: var(--panel);
    border-radius: 12px;
    padding: 11px 13px;
    cursor: pointer;
    font-family: inherit;
    color: var(--text);
    text-align: left;
    transition: border-color 140ms ease, box-shadow 140ms ease, background 140ms ease;
    box-shadow: var(--shadow-sm);
  }
  .method-tab:hover { border-color: var(--border-strong); }
  .method-tab.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    box-shadow: 0 0 0 2px rgba(29, 99, 255, 0.12);
  }
  .method-icon {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    display: grid;
    place-items: center;
    flex-shrink: 0;
  }
  .method-tab.active .method-icon {
    background: #ffffff;
    border-color: var(--accent-bd);
    color: var(--accent);
  }
  .method-title { font-size: 13px; font-weight: 650; display: block; line-height: 1.2; }
  .method-sub { font-size: 10.5px; color: var(--muted); display: block; }

  .transfer-box {
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 13px 14px;
    margin-bottom: 18px;
  }
  .transfer-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .transfer-lbl {
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .transfer-val {
    font-size: 17px;
    font-weight: 700;
    letter-spacing: -0.01em;
    margin-top: 2px;
    word-break: break-all;
  }
  .transfer-hint {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    font-size: 11.5px;
    color: var(--muted);
    display: flex;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  /* Stripe-style Input Group */
  .field-group { margin-bottom: 13px; }
  label.field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12px;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 5px;
    gap: 8px;
  }
  label.field span.ar-lbl { font-weight: 400; color: var(--muted); font-size: 11.5px; }
  input[type="text"], input[type="email"], input[type="tel"] {
    width: 100%;
    border: 1px solid var(--border-strong);
    background: var(--panel);
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 14px;
    color: var(--text);
    outline: none;
    font-family: inherit;
    box-shadow: var(--shadow-sm);
    transition: border-color 140ms ease, box-shadow 140ms ease;
  }
  input:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px rgba(29, 99, 255, 0.14);
  }
  .divider {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 16px 0 14px;
    font-size: 10.5px;
    font-family: ui-monospace, SFMono-Regular, monospace;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .divider::before, .divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--border);
  }

  .btn {
    border: 0;
    border-radius: 10px;
    padding: 12px 18px;
    font-size: 13.5px;
    font-weight: 650;
    cursor: pointer;
    font-family: inherit;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    text-decoration: none;
    transition: opacity 140ms ease, transform 100ms ease, background 140ms ease;
  }
  .btn:active { transform: scale(0.99); }
  .btn-primary {
    background: var(--cta-bg);
    color: var(--cta-ink);
    width: 100%;
    margin-top: 6px;
    padding: 13px 20px;
    font-size: 14px;
    box-shadow: 0 4px 14px rgba(20, 20, 19, 0.16);
  }
  .btn-primary:hover { opacity: 0.92; }
  .btn-primary:disabled { opacity: 0.55; cursor: default; }
  .btn-ghost {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border-strong);
    padding: 7px 12px;
    font-size: 12px;
    border-radius: 8px;
    white-space: nowrap;
  }
  .btn-ghost:hover { border-color: var(--text); }

  .err {
    background: var(--bad-bg);
    border: 1px solid var(--bad-bd);
    color: var(--bad-ink);
    border-radius: 10px;
    padding: 9px 12px;
    font-size: 12.5px;
    margin-bottom: 10px;
  }
  .pay-footer {
    margin-top: 16px;
    text-align: center;
    font-size: 12px;
    color: var(--muted);
    display: flex;
    flex-direction: column;
    gap: 6px;
    align-items: center;
  }
  .pay-footer a { color: var(--accent); font-weight: 600; text-decoration: none; }
  .pay-footer a:hover { text-decoration: underline; }

  /* Status page centered card */
  .status-shell {
    min-height: 100vh;
    background: var(--bg);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
  }
  .status-card {
    width: 100%;
    max-width: 520px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 20px;
    padding: 32px;
    box-shadow: var(--shadow-lg);
  }
  .status-icon-wrap {
    width: 48px;
    height: 48px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    margin-bottom: 16px;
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
    letter-spacing: 0.06em;
    border: 1px solid transparent;
  }
  .st-pending { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .st-paid { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .st-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }
  .key-box {
    background: var(--panel-2);
    border: 1.5px solid var(--border-strong);
    border-radius: 12px;
    padding: 14px 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 14px 0;
  }
  .key-text { font-size: 16px; font-weight: 700; word-break: break-all; }
  .row-between { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }

  @media (max-width: 920px) {
    .shell { grid-template-columns: 1fr; }
    .pane-summary {
      border-right: 0;
      border-bottom: 1px solid var(--border);
      padding: 24px 18px 28px;
      justify-content: center;
    }
    .pane-pay {
      padding: 26px 18px 40px;
      justify-content: center;
    }
    .hero-price { font-size: 32px; }
    .plan-features { padding-left: 0; }
  }
`;

function renderCheckoutPage(config) {
  const cfgJson = safeJsonForScript(config);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Whats-Flow — Checkout</title>
  <style>${CHECKOUT_STYLE}</style>
</head>
<body>
  <div class="shell">
    <!-- Left Column: Stripe-Style Plan Emphasis & Summary -->
    <aside class="pane-summary">
      <div class="pane-inner">
        <div class="brand">
          <div class="brand-left">
            <div class="mark">
              <span></span><span></span><span class="b"></span>
              <span></span><span class="d"></span><span></span>
              <span></span><span></span><span class="b"></span>
            </div>
            <span class="brand-name">Whats-Flow</span>
          </div>
          <span class="mode-pill" id="modePill">New License</span>
        </div>

        <div class="hero">
          <div class="hero-label">
            <span id="heroPlanName">Select a plan</span>
            <span id="heroBadge" class="hero-badge hb-accent hidden"></span>
          </div>
          <div class="hero-price-row">
            <span id="heroPrice" class="hero-price">-</span>
            <span id="heroPeriod" class="hero-period"></span>
          </div>
          <div id="heroSub" class="hero-sub"></div>
        </div>

        <div class="section-head">
          <span class="section-label">Choose your plan</span>
          <span class="section-label" dir="auto" style="font-family:inherit;letter-spacing:0;">اختر الباقة</span>
        </div>

        <div id="plansGrid" class="plan-stack"></div>

        <div class="summary-ledger">
          <div class="ledger-row">
            <span id="ledgerPlanLabel">Selected plan</span>
            <span id="ledgerPlanAmt" class="mono num">-</span>
          </div>
          <div class="ledger-row muted">
            <span>Billing cycle</span>
            <span id="ledgerCycle" class="num">-</span>
          </div>
          <div id="ledgerSavingsRow" class="ledger-row muted hidden">
            <span>Annual savings vs monthly</span>
            <span id="ledgerSavingsVal" class="ledger-save num"></span>
          </div>
          <div class="ledger-row total">
            <span>Total due today</span>
            <span id="ledgerTotal" class="mono num">-</span>
          </div>
        </div>

        <div class="trust-strip">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          <span>Contacts, chats &amp; API keys stay 100% local on your PC. Instant key issuance upon verification.</span>
        </div>
      </div>
    </aside>

    <!-- Right Column: Stripe-Style White Payment Surface -->
    <main class="pane-pay">
      <div class="pane-inner">
        <div class="pay-head">
          <h1>Complete payment</h1>
          <div class="ar" dir="auto">أكمل التحويل وأرسل رقم العملية للتفعيل الفوري</div>
        </div>

        <div id="renewalNotice" class="notice n-warn hidden">
          <div id="renewalEn" style="font-weight:600;"></div>
          <div id="renewalAr" dir="auto" style="margin-top:3px;opacity:0.9;"></div>
        </div>

        <form id="orderForm">
          <div class="section-head" style="margin-bottom:8px;">
            <span class="section-label">1. Payment method</span>
            <span class="section-label" dir="auto" style="font-family:inherit;letter-spacing:0;">طريقة الدفع</span>
          </div>

          <div class="method-tabs" id="methodTabs">
            <button type="button" class="method-tab active" data-method="instapay" id="tabInstapay">
              <span class="method-icon">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>
              </span>
              <span>
                <span class="method-title">InstaPay</span>
                <span class="method-sub">Instant bank transfer</span>
              </span>
            </button>
            <button type="button" class="method-tab" data-method="vf_cash" id="tabVfcash">
              <span class="method-icon">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/></svg>
              </span>
              <span>
                <span class="method-title">Vodafone Cash</span>
                <span class="method-sub">Mobile wallet transfer</span>
              </span>
            </button>
          </div>

          <div id="transferBox" class="transfer-box hidden">
            <div class="transfer-top">
              <div style="min-width:0;">
                <div class="transfer-lbl" id="transferLabel">Send via InstaPay</div>
                <div class="transfer-val mono num" id="transferValue">-</div>
              </div>
              <button type="button" class="btn btn-ghost" id="copyTransferBtn">Copy</button>
            </div>
            <div class="transfer-hint">
              <span>Amount: <strong id="transferAmount" class="mono num" style="color:var(--text);">-</strong></span>
              <span dir="auto">حوّل المبلغ ثم أدخل رقم العملية بالأسفل</span>
            </div>
          </div>

          <div class="divider">2. Customer &amp; transfer details</div>

          <div class="field-group">
            <label class="field" for="fName">
              <span>Full Name</span>
              <span class="ar-lbl" dir="auto">الاسم الكامل</span>
            </label>
            <input id="fName" type="text" required minlength="2" maxlength="120" placeholder="Ahmed Hassan" />
          </div>

          <div class="field-group">
            <label class="field" for="fPhone">
              <span>WhatsApp Phone</span>
              <span class="ar-lbl" dir="auto">رقم الواتساب</span>
            </label>
            <input id="fPhone" type="tel" required minlength="8" maxlength="32" placeholder="010xxxxxxxx" />
          </div>

          <div class="field-group">
            <label class="field" for="fEmail">
              <span>Email <span style="font-weight:400;color:var(--muted);">(optional)</span></span>
              <span class="ar-lbl" dir="auto">البريد الإلكتروني</span>
            </label>
            <input id="fEmail" type="email" maxlength="160" placeholder="name@company.com" />
          </div>

          <div class="field-group">
            <label class="field" for="fRef">
              <span>Transfer Reference / Sender Number</span>
              <span class="ar-lbl" dir="auto">رقم العملية أو المرسل</span>
            </label>
            <input id="fRef" type="text" required minlength="3" maxlength="64" placeholder="Reference ID or 010xxxxxxxx" />
          </div>

          <div id="formErr" class="err hidden"></div>

          <button type="submit" id="submitBtn" class="btn btn-primary">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            <span id="submitBtnLabel">Submit Order</span>
          </button>

          <div class="pay-footer">
            <span>After submitting, your order status page opens automatically and reveals your license key once verified.</span>
            <span id="supportWrap" class="hidden">Need help? <a id="supportLink" target="_blank" rel="noopener noreferrer">Contact Support on WhatsApp</a></span>
          </div>
        </form>
      </div>
    </main>
  </div>

  <script id="cfg" type="application/json">${cfgJson}</script>
  <script>
    (function () {
      var cfg = JSON.parse(document.getElementById('cfg').textContent || '{}');
      var plans = Array.isArray(cfg.plans) ? cfg.plans : [];
      var selectedPlan = cfg.preselectedPlan || (plans[0] ? plans[0].plan : '');
      var hasInsta = Boolean(cfg.instapayHandle);
      var hasVf = Boolean(cfg.vfcashNumber);
      var selectedMethod = hasInsta ? 'instapay' : (hasVf ? 'vf_cash' : 'instapay');

      var CHECK_SVG = '<svg class="feat-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

      function maskKey(k) {
        if (!k || k.length <= 8) return k || '';
        return k.slice(0, 7) + '****-' + k.slice(-4);
      }

      function normalizeWaPhone(raw) {
        var digits = String(raw || '').replace(/\\D/g, '');
        if (digits.indexOf('00') === 0) digits = digits.slice(2);
        if (digits.length === 11 && digits.indexOf('0') === 0) digits = '2' + digits;
        return digits;
      }

      function getPlanObj(slug) {
        for (var i = 0; i < plans.length; i++) {
          if (plans[i].plan === slug) return plans[i];
        }
        return plans[0] || null;
      }

      function getStarterMonthlyPrice() {
        var s = getPlanObj('starter-monthly');
        return s ? Number(s.priceEgp || 0) : 0;
      }

      function buildFeatureChips(p) {
        var ent = p.entitlements || {};
        var chips = [];
        var sess = Number(ent.maxSessions || 1);
        var perDay = Number(ent.maxMessagesPerDay || 150);
        chips.push({ text: sess + ' WhatsApp session' + (sess === 1 ? '' : 's'), core: true });
        chips.push({ text: perDay.toLocaleString() + ' msgs / day', core: true });
        chips.push({ text: 'Unlimited number checks', core: true });
        if (ent.allowDuplicateCheck !== false) chips.push({ text: 'Duplicate & DNC shield', core: false });
        if (ent.allowAiAutoReply !== false) chips.push({ text: 'AI Auto-Reply', core: false });
        if (ent.allowGroupSuite) chips.push({ text: 'Group Suite', core: false });
        if (ent.allowMultiSessionCampaign) chips.push({ text: 'Multi-session', core: false });
        if (ent.allowMediaSteps) chips.push({ text: 'Media steps', core: false });
        return chips;
      }

      if (cfg.licenseKey) {
        document.getElementById('modePill').textContent = 'Renewal';
        var rn = document.getElementById('renewalNotice');
        rn.classList.remove('hidden');
        document.getElementById('renewalEn').textContent = 'Renewing license ' + maskKey(cfg.licenseKey) + '. Approval extends this same key.';
        document.getElementById('renewalAr').textContent = 'طلب تجديد للترخيص ' + maskKey(cfg.licenseKey) + ' وسيتم تمديد نفس المفتاح.';
      }

      if (cfg.supportWhatsapp) {
        var swDigits = normalizeWaPhone(cfg.supportWhatsapp);
        if (swDigits) {
          document.getElementById('supportWrap').classList.remove('hidden');
          document.getElementById('supportLink').href = 'https://wa.me/' + swDigits;
        }
      }

      function updateTransferBox() {
        var p = getPlanObj(selectedPlan);
        var amtText = p ? p.priceEgp.toLocaleString() + ' EGP' : '-';
        document.getElementById('transferAmount').textContent = amtText;
        document.getElementById('submitBtnLabel').textContent = p
          ? 'Submit Order · ' + amtText
          : 'Submit Order';

        var box = document.getElementById('transferBox');
        var val = selectedMethod === 'instapay' ? cfg.instapayHandle : cfg.vfcashNumber;
        if (val) {
          box.classList.remove('hidden');
          document.getElementById('transferLabel').textContent =
            selectedMethod === 'instapay' ? 'Transfer via InstaPay' : 'Transfer via Vodafone Cash';
          document.getElementById('transferValue').textContent = val;
        } else {
          box.classList.add('hidden');
        }
      }

      function updateSummary(activeObj) {
        if (!activeObj) return;
        document.getElementById('heroPlanName').textContent = activeObj.label;
        document.getElementById('heroPrice').textContent = activeObj.priceEgp.toLocaleString() + ' EGP';
        document.getElementById('heroPeriod').textContent =
          activeObj.durationDays >= 360 ? 'per year' : 'per ' + activeObj.durationDays + ' days';
        document.getElementById('heroSub').textContent =
          activeObj.tagline || (activeObj.labelAr || '');

        var hb = document.getElementById('heroBadge');
        if (activeObj.badge) {
          hb.textContent = activeObj.badge;
          hb.className = 'hero-badge ' + (activeObj.plan === 'annual' ? 'hb-ok' : 'hb-accent');
        } else {
          hb.className = 'hero-badge hidden';
        }

        document.getElementById('ledgerPlanLabel').textContent =
          (cfg.licenseKey ? 'Renewal · ' : '1x ') + activeObj.label;
        document.getElementById('ledgerPlanAmt').textContent = activeObj.priceEgp.toLocaleString() + ' EGP';
        document.getElementById('ledgerCycle').textContent = activeObj.durationDays + ' days';
        document.getElementById('ledgerTotal').textContent = activeObj.priceEgp.toLocaleString() + ' EGP';

        var saveRow = document.getElementById('ledgerSavingsRow');
        var starterMonthly = getStarterMonthlyPrice();
        if (activeObj.plan === 'annual' && starterMonthly > 0) {
          var saved = starterMonthly * 12 - Number(activeObj.priceEgp || 0);
          if (saved > 0) {
            document.getElementById('ledgerSavingsVal').textContent = 'Save ' + saved.toLocaleString() + ' EGP';
            saveRow.classList.remove('hidden');
          } else {
            saveRow.classList.add('hidden');
          }
        } else {
          saveRow.classList.add('hidden');
        }
      }

      function renderPlans() {
        var grid = document.getElementById('plansGrid');
        grid.innerHTML = '';
        var activeObj = null;
        var starterMonthly = getStarterMonthlyPrice();

        for (var i = 0; i < plans.length; i++) {
          (function (p) {
            var isSelected = p.plan === selectedPlan;
            if (isSelected) activeObj = p;

            var btn = document.createElement('button');
            btn.type = 'button';
            var cls = 'plan-item';
            if (isSelected) cls += ' active';
            if (p.plan === 'pro-monthly' || p.plan === 'annual') cls += ' recommended';
            btn.className = cls;

            var badgeHtml = '';
            if (p.badge) {
              var bCls = p.plan === 'annual' ? 'hb-ok' : (p.plan === 'pro-monthly' ? 'hb-accent' : 'hb-dark');
              badgeHtml = '<span class="hero-badge ' + bCls + '">' + p.badge + '</span>';
            }

            var equivHtml = '';
            if (p.plan === 'annual') {
              var perMo = Math.round(Number(p.priceEgp || 0) / 12);
              var saved = starterMonthly > 0 ? starterMonthly * 12 - Number(p.priceEgp || 0) : 0;
              equivHtml = '<div class="plan-equiv">~' + perMo.toLocaleString() + ' EGP/mo' + (saved > 0 ? ' · Save ' + saved.toLocaleString() : '') + '</div>';
            }

            var chips = buildFeatureChips(p);
            var featsHtml = '';
            for (var c = 0; c < chips.length; c++) {
              featsHtml += '<span class="feat-chip' + (chips[c].core ? ' core' : ' muted') + '">' + CHECK_SVG + '<span>' + chips[c].text + '</span></span>';
            }

            var topEl = document.createElement('div');
            topEl.className = 'plan-top';
            topEl.innerHTML =
              '<div class="plan-title-wrap">' +
                '<span class="plan-radio"><span class="plan-radio-dot"></span></span>' +
                '<div style="min-width:0;">' +
                  '<div class="plan-name-row"><span class="plan-name"></span>' + badgeHtml + '</div>' +
                  '<div class="plan-tagline"></div>' +
                '</div>' +
              '</div>' +
              '<div class="plan-price-col">' +
                '<div class="plan-price">' + p.priceEgp.toLocaleString() + ' EGP</div>' +
                '<div class="plan-dur">' + (p.durationDays >= 360 ? 'per year' : p.durationDays + ' days') + '</div>' +
                equivHtml +
              '</div>';
            topEl.querySelector('.plan-name').textContent = p.label;
            topEl.querySelector('.plan-tagline').textContent = p.tagline || p.labelAr || '';

            var featWrap = document.createElement('div');
            featWrap.className = 'plan-features';
            featWrap.innerHTML = featsHtml;

            btn.appendChild(topEl);
            btn.appendChild(featWrap);
            btn.addEventListener('click', function () {
              selectedPlan = p.plan;
              renderPlans();
            });
            grid.appendChild(btn);
          })(plans[i]);
        }

        updateSummary(activeObj);
        updateTransferBox();
      }

      // Wire payment method tabs
      var tabInsta = document.getElementById('tabInstapay');
      var tabVf = document.getElementById('tabVfcash');
      if (!hasInsta && hasVf) {
        tabInsta.classList.add('hidden');
        tabVf.classList.add('active');
        tabInsta.classList.remove('active');
      } else if (!hasVf && hasInsta) {
        tabVf.classList.add('hidden');
      }

      function selectMethod(method) {
        selectedMethod = method;
        tabInsta.classList.toggle('active', method === 'instapay');
        tabVf.classList.toggle('active', method === 'vf_cash');
        updateTransferBox();
      }
      tabInsta.addEventListener('click', function () { selectMethod('instapay'); });
      tabVf.addEventListener('click', function () { selectMethod('vf_cash'); });

      document.getElementById('copyTransferBtn').addEventListener('click', function () {
        var val = document.getElementById('transferValue').textContent || '';
        if (val && val !== '-' && navigator.clipboard) {
          navigator.clipboard.writeText(val);
          this.textContent = 'Copied';
          var self = this;
          setTimeout(function () { self.textContent = 'Copy'; }, 1500);
        }
      });

      renderPlans();

      document.getElementById('orderForm').addEventListener('submit', function (e) {
        e.preventDefault();
        var errEl = document.getElementById('formErr');
        var btn = document.getElementById('submitBtn');
        var lbl = document.getElementById('submitBtnLabel');
        errEl.classList.add('hidden');
        errEl.textContent = '';

        var payload = {
          plan: selectedPlan,
          paymentMethod: selectedMethod,
          customerName: document.getElementById('fName').value.trim(),
          customerPhone: document.getElementById('fPhone').value.trim(),
          customerEmail: document.getElementById('fEmail').value.trim(),
          transferRef: document.getElementById('fRef').value.trim(),
          licenseKey: cfg.licenseKey || '',
          hwid: cfg.hwid || ''
        };

        btn.disabled = true;
        lbl.textContent = 'Submitting order...';

        fetch('/api/checkout/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        })
          .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, data: d }; }); })
          .then(function (r) {
            if (!r.ok || !r.data.success) {
              throw new Error((r.data && r.data.error) || 'Failed to submit order.');
            }
            location.href = '/checkout/status?orderId=' + encodeURIComponent(r.data.orderId);
          })
          .catch(function (err) {
            errEl.textContent = err.message || 'Unable to submit order.';
            errEl.classList.remove('hidden');
            btn.disabled = false;
            updateTransferBox();
          });
      });
    })();
  </script>
</body>
</html>`;
}

function renderStatusPage(config) {
  const cfgJson = safeJsonForScript(config);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Whats-Flow — Order Status</title>
  <style>${CHECKOUT_STYLE}</style>
</head>
<body>
  <div class="status-shell">
    <div class="status-card">
      <div class="brand" style="margin-bottom:20px;">
        <div class="brand-left">
          <div class="mark">
            <span></span><span></span><span class="b"></span>
            <span></span><span class="d"></span><span></span>
            <span></span><span></span><span class="b"></span>
          </div>
          <span class="brand-name">Whats-Flow</span>
        </div>
        <span id="statusBadge" class="status-pill st-pending">Checking</span>
      </div>

      <div id="statusIcon" class="status-icon-wrap si-pending">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      </div>

      <div id="pendingBox" class="hidden">
        <h1 style="margin:0 0 6px;font-size:22px;letter-spacing:-0.02em;">Payment under review</h1>
        <p style="margin:0;color:var(--muted);font-size:13.5px;">Your transfer reference has been received. This page updates automatically every 5 seconds and reveals your license key once verified.</p>
        <p dir="auto" style="margin:8px 0 0;color:var(--muted);font-size:13px;">تم استلام بيانات التحويل وجارٍ المراجعة. سيتم تحديث الصفحة تلقائيًا كل 5 ثوانٍ لعرض مفتاح الترخيص فور التأكيد.</p>
      </div>

      <div id="paidNewBox" class="hidden">
        <h1 style="margin:0 0 6px;font-size:22px;letter-spacing:-0.02em;">License ready</h1>
        <p style="margin:0;color:var(--muted);font-size:13.5px;">Copy the key below and paste it inside Whats-Flow to activate your PC.</p>
        <p dir="auto" style="margin:4px 0 0;color:var(--muted);font-size:13px;">انسخ مفتاح الترخيص التالي وأدخله في البرنامج للتفعيل.</p>
        <div class="key-box">
          <div id="issuedKey" class="key-text mono"></div>
          <button type="button" id="copyKeyBtn" class="btn btn-ghost">Copy</button>
        </div>
        <div class="mono" style="font-size:12px;color:var(--muted);" id="paidNewMeta"></div>
      </div>

      <div id="paidRenewBox" class="hidden">
        <h1 style="margin:0 0 6px;font-size:22px;letter-spacing:-0.02em;">License extended</h1>
        <p id="renewMsgEn" style="margin:0;color:var(--muted);font-size:13.5px;"></p>
        <p id="renewMsgAr" dir="auto" style="margin:8px 0 0;color:var(--muted);font-size:13px;"></p>
      </div>

      <div id="rejectedBox" class="hidden">
        <h1 style="margin:0 0 6px;font-size:22px;letter-spacing:-0.02em;">Order could not be confirmed</h1>
        <div class="notice n-bad" style="margin-top:10px;">
          <div id="rejectReason"></div>
        </div>
        <div id="supportWrap" class="hidden" style="margin-top:10px;">
          <a id="supportLink" target="_blank" rel="noopener noreferrer" class="btn btn-ghost">Contact Support on WhatsApp</a>
        </div>
      </div>

      <div id="errorBox" class="notice n-bad hidden" style="margin-top:12px;"></div>

      <div style="margin-top:22px;padding-top:16px;border-top:1px solid var(--border);" class="row-between">
        <div>
          <div class="section-label">Order ID</div>
          <div id="orderIdVal" class="mono" style="font-size:12.5px;font-weight:700;margin-top:2px;">-</div>
        </div>
        <a href="/checkout" class="btn btn-ghost">Back to Checkout</a>
      </div>
    </div>
  </div>

  <script id="cfg" type="application/json">${cfgJson}</script>
  <script>
    (function () {
      var cfg = JSON.parse(document.getElementById('cfg').textContent || '{}');
      var orderId = cfg.orderId || '';
      var timer = null;

      var ICON_PENDING = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
      var ICON_PAID = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      var ICON_BAD = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';

      document.getElementById('orderIdVal').textContent = orderId || 'Missing';

      if (cfg.supportWhatsapp) {
        var swDigits = String(cfg.supportWhatsapp).replace(/\\D/g, '');
        if (swDigits.indexOf('00') === 0) swDigits = swDigits.slice(2);
        if (swDigits.length === 11 && swDigits.indexOf('0') === 0) swDigits = '2' + swDigits;
        if (swDigits) {
          document.getElementById('supportWrap').classList.remove('hidden');
          document.getElementById('supportLink').href = 'https://wa.me/' + swDigits;
        }
      }

      document.getElementById('copyKeyBtn').addEventListener('click', function () {
        var key = document.getElementById('issuedKey').textContent || '';
        if (key && navigator.clipboard) {
          navigator.clipboard.writeText(key);
          this.textContent = 'Copied';
          var self = this;
          setTimeout(function () { self.textContent = 'Copy'; }, 1500);
        }
      });

      function showOnly(id) {
        ['pendingBox', 'paidNewBox', 'paidRenewBox', 'rejectedBox'].forEach(function (boxId) {
          document.getElementById(boxId).classList.toggle('hidden', boxId !== id);
        });
      }

      function stopPolling() {
        if (timer) { clearInterval(timer); timer = null; }
      }

      function poll() {
        if (!orderId) {
          document.getElementById('statusBadge').textContent = 'Invalid';
          document.getElementById('statusBadge').className = 'status-pill st-bad';
          document.getElementById('statusIcon').className = 'status-icon-wrap si-bad';
          document.getElementById('statusIcon').innerHTML = ICON_BAD;
          var eb = document.getElementById('errorBox');
          eb.textContent = 'Invalid or missing order ID.';
          eb.classList.remove('hidden');
          stopPolling();
          return;
        }

        fetch('/api/checkout/status?orderId=' + encodeURIComponent(orderId), { cache: 'no-store' })
          .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, data: d }; }); })
          .then(function (r) {
            if (!r.ok || !r.data.success) {
              throw new Error((r.data && r.data.error) || 'Order not found.');
            }
            document.getElementById('errorBox').classList.add('hidden');
            var d = r.data;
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
                document.getElementById('renewMsgEn').textContent =
                  'Your license ' + (d.issuedLicenseKey || '') + ' has been extended' + (expDate ? ' until ' + expDate : '') + '. Return to the app and click Refresh / Check Renewal.';
                document.getElementById('renewMsgAr').textContent =
                  'تم تمديد الترخيص ' + (d.issuedLicenseKey || '') + (expDate ? ' حتى ' + expDate : '') + '. ارجع للبرنامج واضغط Refresh / Check Renewal.';
              } else {
                showOnly('paidNewBox');
                document.getElementById('issuedKey').textContent = d.issuedLicenseKey || '';
                document.getElementById('paidNewMeta').textContent =
                  'Plan: ' + (d.plan || '') + (expDate ? ' | Expires: ' + expDate : '');
              }
              return;
            }

            badge.className = 'status-pill st-bad';
            icon.className = 'status-icon-wrap si-bad';
            icon.innerHTML = ICON_BAD;
            showOnly('rejectedBox');
            document.getElementById('rejectReason').textContent = d.rejectReason || 'Please contact support for assistance.';
          })
          .catch(function (err) {
            var eb = document.getElementById('errorBox');
            eb.textContent = err.message || 'Unable to load order status.';
            eb.classList.remove('hidden');
          });
      }

      poll();
      timer = setInterval(poll, 5000);
    })();
  </script>
</body>
</html>`;
}

module.exports = { renderCheckoutPage, renderStatusPage };
