/* Synthetic "Easy Apply" modal: Contact info -> Resume -> Additional questions -> Review -> Submit application. */
(function () {
  var COMPANY = 'Woodgrove Analytics';
  var STEPS = [
    { title: 'Contact info', pct: 0, button: 'Next', aria: 'Continue to next step', html:
      '<h3 class="t-16 t-bold">Contact info</h3>' +
      '<div class="fb-dash-form-element"><label for="single-line-text-form-component-firstName">First name</label>' +
      '<input type="text" id="single-line-text-form-component-firstName" name="firstName" required aria-required="true"></div>' +
      '<div class="fb-dash-form-element"><label for="single-line-text-form-component-lastName">Last name</label>' +
      '<input type="text" id="single-line-text-form-component-lastName" name="lastName" required aria-required="true"></div>' +
      '<div class="fb-dash-form-element"><label for="text-entity-list-form-component-email">Email address</label>' +
      '<input type="email" id="text-entity-list-form-component-email" name="email" required aria-required="true">' +
      '<span class="artdeco-inline-feedback--error" id="email-feedback" role="alert"></span></div>' +
      '<div class="fb-dash-form-element"><label for="text-entity-list-form-component-phoneNumber-country">Phone country code</label>' +
      '<select id="text-entity-list-form-component-phoneNumber-country" name="phoneCountry" required aria-required="true">' +
      '<option value="">Select an option</option><option value="IN">India (+91)</option><option value="US">United States (+1)</option>' +
      '<option value="GB">United Kingdom (+44)</option><option value="SG">Singapore (+65)</option></select></div>' +
      '<div class="fb-dash-form-element"><label for="single-line-text-form-component-phoneNumber-nationalNumber">Mobile phone number</label>' +
      '<input type="text" id="single-line-text-form-component-phoneNumber-nationalNumber" name="phoneNumber" required aria-required="true">' +
      '<span class="artdeco-inline-feedback--error" id="phone-feedback" role="alert"></span></div>' },
    { title: 'Resume', pct: 33, button: 'Next', aria: 'Continue to next step', html:
      '<h3 class="t-16 t-bold">Resume</h3><p>Be sure to include an updated resume</p>' +
      '<div class="fb-dash-form-element jobs-document-upload"><label for="jobs-document-upload-file-input-upload-resume">Upload resume</label>' +
      '<input type="file" id="jobs-document-upload-file-input-upload-resume" name="resume" accept=".pdf,.doc,.docx" required aria-required="true">' +
      '<div class="jobs-document-upload-redesign-card__file-name" id="resume-name"></div>' +
      '<span class="artdeco-inline-feedback--error" id="resume-feedback" role="alert"></span></div>' },
    { title: 'Additional Questions', pct: 66, button: 'Review', aria: 'Review your application', html:
      '<h3 class="t-16 t-bold">Additional Questions</h3>' +
      '<div class="fb-dash-form-element"><label for="numeric-years-python">How many years of work experience do you have with Python?</label>' +
      '<input type="text" inputmode="numeric" id="numeric-years-python" name="yearsPython" data-numeric="whole" required aria-required="true">' +
      '<span class="artdeco-inline-feedback--error" role="alert"></span></div>' +
      '<div class="fb-dash-form-element"><label for="numeric-years-total">How many years of total professional experience do you have?</label>' +
      '<input type="text" inputmode="numeric" id="numeric-years-total" name="yearsTotal" data-numeric="whole" required aria-required="true">' +
      '<span class="artdeco-inline-feedback--error" role="alert"></span></div>' +
      '<fieldset class="fb-dash-form-element" data-test-form-builder-radio-button-form-component="true">' +
      '<legend>Are you legally authorized to work in India?</legend>' +
      '<label><input type="radio" name="workAuthorized" value="Yes" required> Yes</label> ' +
      '<label><input type="radio" name="workAuthorized" value="No"> No</label>' +
      '<span class="artdeco-inline-feedback--error" role="alert"></span></fieldset>' +
      '<div class="fb-dash-form-element"><label for="numeric-notice">What is your notice period in days?</label>' +
      '<input type="text" inputmode="numeric" id="numeric-notice" name="noticeDays" data-numeric="whole">' +
      '<span class="artdeco-inline-feedback--error" role="alert"></span></div>' },
    { title: 'Review your application', pct: 100, button: 'Submit application', aria: 'Submit application', html:
      '<h3 class="t-16 t-bold">Review your application</h3><p>The employer will also receive a copy of your profile.</p>' +
      '<dl id="ea-review"></dl>' +
      '<label><input type="checkbox" id="follow-company-checkbox" name="followCompany" checked> Follow ' + COMPANY + ' to stay up to date with their page.</label>' }
  ];
  var store = {}; var fileStore = null; var stepIdx = 0; var open = false;
  window.__eaStore = store;
  window.__eaStep = function () { return open ? stepIdx + 1 : 0; };
  MockATS.track(document);

  function modalHtml() {
    var s = STEPS[stepIdx];
    return '<div class="artdeco-modal-overlay artdeco-modal-overlay--is-top-layer">' +
      '<div role="dialog" aria-modal="true" aria-labelledby="jobs-apply-header" class="artdeco-modal jobs-easy-apply-modal" data-test-modal>' +
      '<div class="artdeco-modal__header"><h2 id="jobs-apply-header">Apply to ' + COMPANY + '</h2>' +
      '<button aria-label="Dismiss" class="artdeco-modal__dismiss" type="button" id="ea-dismiss">&times;</button></div>' +
      '<div class="artdeco-modal__content jobs-easy-apply-modal__content">' +
      '<progress max="100" value="' + s.pct + '" aria-label="Your job application progress is at ' + s.pct + ' percent."></progress>' +
      '<form id="ea-form" novalidate><div class="jobs-easy-apply-content" data-step="' + (stepIdx + 1) + '">' + s.html + '</div>' +
      '<div id="captcha_slot"></div></form></div>' +
      '<footer class="jobs-easy-apply-footer">' +
      (stepIdx > 0 ? '<button type="button" class="artdeco-button artdeco-button--secondary" aria-label="Back to previous step" id="ea-back">Back</button>' : '') +
      '<button type="button" class="artdeco-button artdeco-button--primary" id="ea-primary" aria-label="' + s.aria + '" data-easy-apply-' +
      (stepIdx === 3 ? 'submit-button' : (stepIdx === 2 ? 'review-button' : 'next-button')) + '>' + s.button + '</button>' +
      '</footer></div></div>';
  }

  function render() {
    var root = document.getElementById('modal-root');
    if (!open) { root.innerHTML = ''; return; }
    root.innerHTML = modalHtml();
    MockATS.renderCaptcha(document.getElementById('captcha_slot'));
    var form = document.getElementById('ea-form');
    // restore
    form.querySelectorAll('input, select').forEach(function (el) {
      if (!el.name || !(el.name in store)) return;
      if (el.type === 'radio') el.checked = (store[el.name] === el.value);
      else if (el.type === 'checkbox') el.checked = !!store[el.name];
      else if (el.type === 'file') { if (fileStore) { var dt = new DataTransfer(); dt.items.add(fileStore); el.files = dt.files; } }
      else el.value = store[el.name];
    });
    form.addEventListener('input', save); form.addEventListener('change', save);
    var rn = document.getElementById('resume-name'); if (rn && fileStore) rn.textContent = fileStore.name;
    if (stepIdx === 3) {
      var dl = document.getElementById('ea-review');
      Object.keys(store).forEach(function (k) {
        var d = document.createElement('div'); d.innerHTML = '<dt></dt><dd></dd>';
        d.querySelector('dt').textContent = k; d.querySelector('dd').textContent = String(store[k]); dl.appendChild(d);
      });
    }
    document.getElementById('ea-dismiss').onclick = function () { open = false; render(); };
    var back = document.getElementById('ea-back'); if (back) back.onclick = function () { stepIdx -= 1; render(); };
    document.getElementById('ea-primary').onclick = primary;
  }

  function save(e) {
    var el = e.target; if (!el.name) return;
    if (el.type === 'radio') store[el.name] = el.value;
    else if (el.type === 'checkbox') store[el.name] = el.checked;
    else if (el.type === 'file') { fileStore = el.files[0] || null; store[el.name] = fileStore ? fileStore.name : '';
      var rn = document.getElementById('resume-name'); if (rn) rn.textContent = fileStore ? fileStore.name : ''; }
    else store[el.name] = el.value;
    if (el.id === 'text-entity-list-form-component-email') checkEmail(el);
    var fb = el.closest('.fb-dash-form-element'); var msg = fb && fb.querySelector('.artdeco-inline-feedback--error');
    if (msg && el.dataset.numeric) msg.textContent = numericError(el.value);
    else if (msg && msg.textContent && el.value && el.id !== 'text-entity-list-form-component-email') msg.textContent = '';
  }

  function checkEmail(el) {
    var ok = !el.value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(el.value);
    document.getElementById('email-feedback').textContent = ok ? '' : 'Please enter a valid email address.';
    el.setAttribute('aria-invalid', ok ? 'false' : 'true');
    return ok;
  }

  function numericError(v) {
    if (v === '') return '';
    return /^\d{1,2}$/.test(String(v).trim()) ? '' : 'Enter a whole number between 0 and 99';
  }

  function stepErrors() {
    var form = document.getElementById('ea-form'); var errs = 0;
    form.querySelectorAll('input, select').forEach(function (el) {
      var fb = el.closest('.fb-dash-form-element'); var msg = fb && fb.querySelector('.artdeco-inline-feedback--error');
      var v = store[el.name];
      var empty = (v === undefined || v === '' || v === null);
      var m = '';
      if (el.required && empty) m = (el.type === 'file') ? 'Please upload a resume' : 'Please make a selection';
      if (!el.required && el.type !== 'radio' && empty) m = '';
      if (!m && el.dataset.numeric && !empty) m = numericError(v);
      if (!m && el.type === 'email' && !empty && !checkEmail(el)) m = 'Please enter a valid email address.';
      if (msg && el.type !== 'radio') msg.textContent = m;
      if (msg && el.type === 'radio' && m) msg.textContent = m;
      if (m) errs += 1;
    });
    return errs;
  }

  function primary() {
    if (stepIdx === 3) {
      if (MockATS.captchaBlocks()) { window.__afEvents.push('blocked:captcha'); return; }
      MockATS.confirm(document.querySelector('.jobs-easy-apply-modal__content'), COMPANY, Object.assign({}, store));
      var f = document.querySelector('.jobs-easy-apply-footer'); if (f) f.innerHTML = '<button type="button" id="ea-done" class="artdeco-button">Done</button>';
      var h = document.querySelector('#af-confirmation h2'); if (h) h.insertAdjacentHTML('afterend', '<p>Your application was sent to ' + COMPANY + '</p>');
      return;
    }
    if (stepErrors()) return;
    stepIdx += 1; render();
  }

  document.getElementById('easy-apply-btn').addEventListener('click', function () { open = true; stepIdx = 0; render(); });
  if (document.body.getAttribute('data-open-easy-apply') === '1') { open = true; render(); }
})();
