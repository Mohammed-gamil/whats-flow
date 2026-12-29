function safeJsonForScript(obj) {
  return JSON.stringify(obj == null ? {} : obj).replace(/</g, '\\u003c');
}

const SHARED_STYLE = `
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
    --ok-bg: #e7ffdb;
    --ok-ink: #143322;
    --ok-bd: #b7e4b0;
    --warn-bg: #fffbeb;
    --warn-ink: #92400e;
    --warn-bd: #fcd34d;
    --bad-bg: #fef2f2;
    --bad-ink: #991b1b;
    --bad-bd: #fca5a5;
    --shadow: 0 1px 2px rgba(20,20,19,0.04), 0 8px 24px rgba(20,20,19,0.04);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
    padding: 20px 16px 40px;
    line-height: 1.45;
  }
  .wrap { max-width: 680px; margin: 0 auto; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
  .num { font-variant-numeric: tabular-nums; }
  .brand {
    display: flex; align-items: center; gap: 10px; margin-bottom: 18px;
  }
  .mark {
    width: 34px; height: 34px; border-radius: 10px; background: var(--cta-bg);
    display: grid; grid-template-columns: repeat(3, 5px); gap: 3px; place-content: center; flex-shrink: 0;
  }
  .mark span { width: 5px; height: 5px; border-radius: 1px; background: var(--cta-ink); }
  .mark span.b { background: var(--accent); }
  .mark span.d { opacity: 0.25; }
  .brand-title { font-weight: 600; font-size: 16px; letter-spacing: -0.02em; }
  .eyebrow {
    font-size: 10px; font-family: ui-monospace, SFMono-Regular, monospace;
    letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted);
  }
  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
    padding: 22px; box-shadow: var(--shadow); margin-bottom: 14px;
  }
  h1 { margin: 0 0 6px; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
  h2 { margin: 0 0 12px; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .sub { color: var(--muted); font-size: 13px; margin: 0; }
  .ar { color: var(--muted); font-size: 13px; }
  .notice {
    border-radius: 12px; padding: 12px 14px; font-size: 13px; margin-bottom: 14px; border: 1px solid transparent;
  }
  .n-warn { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .n-ok { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .n-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }
  .plans { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; }
  .plan-card {
    border: 1px solid var(--border-strong); border-radius: 12px; padding: 12px;
    background: var(--panel-2); cursor: pointer; text-align: left; width: 100%;
    transition: border-color 140ms ease, background 140ms ease;
    color: var(--text); font-family: inherit;
  }
  .plan-card.active {
    border-color: var(--accent); background: #ffffff;
    box-shadow: 0 0 0 2px rgba(29, 99, 255, 0.14);
  }
  .plan-name { font-size: 13px; font-weight: 600; }
  .plan-price { font-size: 18px; font-weight: 700; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }
  .plan-dur { font-size: 11px; color: var(--muted); }
  .pay-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    border: 1px solid var(--border); background: var(--panel-2); border-radius: 12px;
    padding: 11px 13px; margin-bottom: 8px;
  }
  .pay-label { font-size: 11px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .pay-val { font-size: 14px; font-weight: 600; word-break: break-all; }
  label.field { display: block; font-size: 12px; font-weight: 600; margin: 12px 0 4px; color: var(--text); }
  label.field span { font-weight: 400; color: var(--muted); }
  input[type="text"], input[type="email"], input[type="tel"] {
    width: 100%; border: 1px solid var(--border-strong); background: var(--panel-2);
    border-radius: 10px; padding: 10px 12px; font-size: 14px; color: var(--text);
    outline: none; font-family: inherit;
  }
  input:focus { border-color: var(--accent); background: #ffffff; }
  .radios { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 6px; }
  .radio-pill {
    flex: 1; min-width: 140px; display: flex; align-items: center; gap: 8px;
    border: 1px solid var(--border-strong); border-radius: 10px; padding: 10px 12px;
    background: var(--panel-2); cursor: pointer; font-size: 13px; font-weight: 600;
  }
  .radio-pill input { accent-color: var(--accent); }
  .btn {
    border: 0; border-radius: 999px; padding: 11px 18px; font-size: 13px; font-weight: 600;
    cursor: pointer; font-family: inherit; display: inline-flex; align-items: center;
    justify-content: center; gap: 6px; text-decoration: none;
  }
  .btn-primary { background: var(--cta-bg); color: var(--cta-ink); width: 100%; margin-top: 16px; }
  .btn-primary:disabled { opacity: 0.55; cursor: default; }
  .btn-ghost {
    background: #ffffff; color: var(--text); border: 1px solid var(--border-strong);
    padding: 7px 12px; font-size: 12px;
  }
  .key-box {
    background: var(--panel-2); border: 1px solid var(--border-strong); border-radius: 12px;
    padding: 14px; display: flex; align-items: center; justify-content: space-between;
    gap: 10px; margin: 12px 0;
  }
  .key-text { font-size: 16px; font-weight: 700; word-break: break-all; }
  .hidden { display: none !important; }
  .err { color: var(--bad-ink); font-size: 13px; margin-top: 10px; }
  .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
  .status-pill {
    display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 11px;
    font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; border: 1px solid transparent;
  }
  .st-pending { background: var(--warn-bg); color: var(--warn-ink); border-color: var(--warn-bd); }
  .st-paid { background: var(--ok-bg); color: var(--ok-ink); border-color: var(--ok-bd); }
  .st-bad { background: var(--bad-bg); color: var(--bad-ink); border-color: var(--bad-bd); }
`;

function renderCheckoutPage(config) {
  const cfgJson = safeJsonForScript(config);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Whats-Flow — Checkout</title>
  <style>${SHARED_STYLE}</style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div class="mark">
        <span></span><span></span><span class="b"></span>
        <span></span><span class="d"></span><span></span>
        <span></span><span></span><span class="b"></span>
      </div>
      <div>
        <div class="eyebrow">WHATS-FLOW LICENSING</div>
        <div class="brand-title">Checkout / شراء أو تجديد الترخيص</div>
      </div>
    </div>

    <div id="renewalNotice" class="notice n-warn hidden">
      <div id="renewalEn"></div>
      <div id="renewalAr" dir="auto" style="margin-top:4px;"></div>
    </div>

    <div class="card">
      <h2>1. Select Plan <span class="ar" dir="auto">— اختر الباقة</span></h2>
      <div id="plansGrid" class="plans"></div>
    </div>

    <div id="payCard" class="card hidden">
      <h2>2. Transfer Instructions <span class="ar" dir="auto">— بيانات التحويل</span></h2>
      <p class="sub" style="margin-bottom:10px;">
        Transfer <strong id="selectedAmount" class="num">-</strong> to one of the accounts below, then submit your transfer reference.
      </p>
      <p class="ar" dir="auto" style="margin:0 0 12px;">
        قم بتحويل المبلغ إلى أحد الحسابات التالية ثم أدخل رقم العملية أو رقم المرسل بالأسفل.
      </p>

      <div id="instapayRow" class="pay-row hidden">
        <div>
          <div class="pay-label">InstaPay</div>
          <div id="instapayVal" class="pay-val mono"></div>
        </div>
        <button type="button" class="btn btn-ghost" id="copyInstapay">Copy</button>
      </div>

      <div id="vfcashRow" class="pay-row hidden">
        <div>
          <div class="pay-label">Vodafone Cash</div>
          <div id="vfcashVal" class="pay-val mono"></div>
        </div>
        <button type="button" class="btn btn-ghost" id="copyVfcash">Copy</button>
      </div>
    </div>

    <form id="orderForm" class="card">
      <h2>3. Confirm Your Order <span class="ar" dir="auto">— تأكيد الطلب</span></h2>

      <label class="field" for="fName">Full Name <span dir="auto">/ الاسم</span></label>
      <input id="fName" type="text" required minlength="2" maxlength="120" placeholder="Ahmed Hassan" />

      <label class="field" for="fPhone">WhatsApp Phone <span dir="auto">/ رقم الواتساب</span></label>
      <input id="fPhone" type="tel" required minlength="8" maxlength="32" placeholder="010xxxxxxxx" />

      <label class="field" for="fEmail">Email (optional) <span dir="auto">/ البريد الإلكتروني (اختياري)</span></label>
      <input id="fEmail" type="email" maxlength="160" placeholder="name@company.com" />

      <label class="field">Payment Method <span dir="auto">/ طريقة الدفع</span></label>
      <div class="radios" id="methodRadios">
        <label class="radio-pill" id="radioInstapayWrap">
          <input type="radio" name="paymentMethod" value="instapay" checked />
          <span>InstaPay</span>
        </label>
        <label class="radio-pill" id="radioVfcashWrap">
          <input type="radio" name="paymentMethod" value="vf_cash" />
          <span>Vodafone Cash</span>
        </label>
      </div>

      <label class="field" for="fRef">Transfer Reference / Sender Number <span dir="auto">/ رقم العملية أو الرقم المحول منه</span></label>
      <input id="fRef" type="text" required minlength="3" maxlength="64" placeholder="Reference ID or 010xxxxxxxx" />

      <div id="formErr" class="err hidden"></div>

      <button type="submit" id="submitBtn" class="btn btn-primary">Submit Order for Verification / تأكيد وإرسال الطلب</button>
    </form>

    <div id="supportWrap" class="hidden" style="text-align:center;font-size:12px;color:var(--muted);">
      Need assistance? <a id="supportLink" target="_blank" rel="noopener noreferrer" style="color:var(--accent);font-weight:600;">Contact Support on WhatsApp</a>
    </div>
  </div>

  <script id="cfg" type="application/json">${cfgJson}</script>
  <script>
    (function () {
      var cfg = JSON.parse(document.getElementById('cfg').textContent || '{}');
      var plans = Array.isArray(cfg.plans) ? cfg.plans : [];
      var selectedPlan = cfg.preselectedPlan || (plans[0] ? plans[0].plan : '');

      function maskKey(k) {
        if (!k || k.length <= 8) return k || '';
        return k.slice(0, 7) + '****-' + k.slice(-4);
      }

      if (cfg.licenseKey) {
        var rn = document.getElementById('renewalNotice');
        rn.classList.remove('hidden');
        document.getElementById('renewalEn').textContent = 'Renewal for license ' + maskKey(cfg.licenseKey) + '. Approval extends this same key.';
        document.getElementById('renewalAr').textContent = 'طلب تجديد للترخيص ' + maskKey(cfg.licenseKey) + '. سيتم تمديد نفس المفتاح بعد المراجعة.';
      }

      var hasInsta = Boolean(cfg.instapayHandle);
      var hasVf = Boolean(cfg.vfcashNumber);
      if (hasInsta || hasVf) {
        document.getElementById('payCard').classList.remove('hidden');
      }
      if (hasInsta) {
        document.getElementById('instapayRow').classList.remove('hidden');
        document.getElementById('instapayVal').textContent = cfg.instapayHandle;
        document.getElementById('copyInstapay').addEventListener('click', function () {
          navigator.clipboard && navigator.clipboard.writeText(cfg.instapayHandle);
          this.textContent = 'Copied';
          var self = this;
          setTimeout(function () { self.textContent = 'Copy'; }, 1500);
        });
      } else {
        document.getElementById('radioInstapayWrap').classList.add('hidden');
      }
      if (hasVf) {
        document.getElementById('vfcashRow').classList.remove('hidden');
        document.getElementById('vfcashVal').textContent = cfg.vfcashNumber;
        document.getElementById('copyVfcash').addEventListener('click', function () {
          navigator.clipboard && navigator.clipboard.writeText(cfg.vfcashNumber);
          this.textContent = 'Copied';
          var self = this;
          setTimeout(function () { self.textContent = 'Copy'; }, 1500);
        });
      } else {
        document.getElementById('radioVfcashWrap').classList.add('hidden');
      }
      if (!hasInsta && hasVf) {
        var vfRadio = document.querySelector('input[value="vf_cash"]');
        if (vfRadio) vfRadio.checked = true;
      }
      if (!hasInsta && !hasVf) {
        document.getElementById('radioInstapayWrap').classList.remove('hidden');
        document.getElementById('radioVfcashWrap').classList.remove('hidden');
      }

      if (cfg.supportWhatsapp) {
        var swDigits = String(cfg.supportWhatsapp).replace(/\\D/g, '');
        if (swDigits.indexOf('00') === 0) swDigits = swDigits.slice(2);
        if (swDigits.length === 11 && swDigits.indexOf('0') === 0) swDigits = '2' + swDigits;
        if (swDigits) {
          document.getElementById('supportWrap').classList.remove('hidden');
          document.getElementById('supportLink').href = 'https://wa.me/' + swDigits;
        }
      }

      function renderPlans() {
        var grid = document.getElementById('plansGrid');
        grid.innerHTML = '';
        var activeObj = null;
        for (var i = 0; i < plans.length; i++) {
          (function (p) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'plan-card' + (p.plan === selectedPlan ? ' active' : '');
            if (p.plan === selectedPlan) activeObj = p;

            var nameEl = document.createElement('div');
            nameEl.className = 'plan-name';
            nameEl.textContent = p.label;

            var priceEl = document.createElement('div');
            priceEl.className = 'plan-price';
            priceEl.textContent = p.priceEgp.toLocaleString() + ' EGP';

            var durEl = document.createElement('div');
            durEl.className = 'plan-dur';
            durEl.textContent = p.durationDays + ' days';

            btn.appendChild(nameEl);
            btn.appendChild(priceEl);
            btn.appendChild(durEl);
            btn.addEventListener('click', function () {
              selectedPlan = p.plan;
              renderPlans();
            });
            grid.appendChild(btn);
          })(plans[i]);
        }
        document.getElementById('selectedAmount').textContent = activeObj
          ? activeObj.priceEgp.toLocaleString() + ' EGP'
          : '-';
      }

      renderPlans();

      document.getElementById('orderForm').addEventListener('submit', function (e) {
        e.preventDefault();
        var errEl = document.getElementById('formErr');
        var btn = document.getElementById('submitBtn');
        errEl.classList.add('hidden');
        errEl.textContent = '';

        var methodEl = document.querySelector('input[name="paymentMethod"]:checked');
        var payload = {
          plan: selectedPlan,
          paymentMethod: methodEl ? methodEl.value : 'instapay',
          customerName: document.getElementById('fName').value.trim(),
          customerPhone: document.getElementById('fPhone').value.trim(),
          customerEmail: document.getElementById('fEmail').value.trim(),
          transferRef: document.getElementById('fRef').value.trim(),
          licenseKey: cfg.licenseKey || '',
          hwid: cfg.hwid || ''
        };

        btn.disabled = true;
        btn.textContent = 'Submitting...';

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
            btn.textContent = 'Submit Order for Verification / تأكيد وإرسال الطلب';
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
  <style>${SHARED_STYLE}</style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div class="mark">
        <span></span><span></span><span class="b"></span>
        <span></span><span class="d"></span><span></span>
        <span></span><span></span><span class="b"></span>
      </div>
      <div>
        <div class="eyebrow">WHATS-FLOW LICENSING</div>
        <div class="brand-title">Order Status / حالة الطلب</div>
      </div>
    </div>

    <div class="card">
      <div class="row-between" style="margin-bottom:14px;">
        <div>
          <div class="eyebrow">ORDER ID</div>
          <div id="orderIdVal" class="mono" style="font-size:14px;font-weight:700;">-</div>
        </div>
        <span id="statusBadge" class="status-pill st-pending">Loading</span>
      </div>

      <div id="pendingBox" class="hidden">
        <h1>Payment under review</h1>
        <p class="sub">Your transfer reference has been received. This page refreshes automatically every 5 seconds and will display your license key once verified.</p>
        <p class="ar" dir="auto" style="margin-top:8px;">تم استلام بيانات التحويل وجار المراجعة. سيتم تحديث الصفحة تلقائيا كل 5 ثوان لعرض مفتاح الترخيص فور التأكيد.</p>
      </div>

      <div id="paidNewBox" class="hidden">
        <h1>License Ready</h1>
        <p class="sub">Copy the key below and paste it inside Whats-Flow to activate your PC.</p>
        <p class="ar" dir="auto" style="margin-top:4px;">انسخ مفتاح الترخيص التالي وأدخله في البرنامج للتفعيل.</p>
        <div class="key-box">
          <div id="issuedKey" class="key-text mono"></div>
          <button type="button" id="copyKeyBtn" class="btn btn-ghost">Copy</button>
        </div>
        <div class="sub mono" id="paidNewMeta"></div>
      </div>

      <div id="paidRenewBox" class="hidden">
        <h1>License Extended</h1>
        <p class="sub" id="renewMsgEn"></p>
        <p class="ar" dir="auto" id="renewMsgAr" style="margin-top:6px;"></p>
      </div>

      <div id="rejectedBox" class="hidden">
        <div class="notice n-bad">
          <strong>Order could not be confirmed</strong>
          <div id="rejectReason" style="margin-top:4px;"></div>
        </div>
        <div id="supportWrap" class="hidden" style="margin-top:10px;">
          <a id="supportLink" target="_blank" rel="noopener noreferrer" class="btn btn-ghost">Contact Support on WhatsApp</a>
        </div>
      </div>

      <div id="errorBox" class="notice n-bad hidden"></div>
    </div>
  </div>

  <script id="cfg" type="application/json">${cfgJson}</script>
  <script>
    (function () {
      var cfg = JSON.parse(document.getElementById('cfg').textContent || '{}');
      var orderId = cfg.orderId || '';
      var timer = null;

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
            badge.textContent = d.status;

            if (d.status === 'pending') {
              badge.className = 'status-pill st-pending';
              showOnly('pendingBox');
              return;
            }

            stopPolling();

            if (d.status === 'paid') {
              badge.className = 'status-pill st-paid';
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
