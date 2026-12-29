/*
 * Shared helpers for the ApplyForge synthetic test forms.
 *  - window.__afState      : what the page's OWN listeners saw (proves real input/change events fired)
 *  - window.__afSubmitCount: how many times the mock backend accepted a submission
 *  - window.__afSubmitted  : the last accepted payload
 *  - ?captcha=1            : renders a CAPTCHA placeholder (.g-recaptcha) that blocks the mock submit
 * Nothing here talks to a network; "submit" only swaps the page content for a confirmation.
 */
(function () {
  var params = new URLSearchParams(location.search);
  window.__afState = window.__afState || {};
  window.__afEvents = window.__afEvents || [];
  window.__afSubmitCount = 0;
  window.__afSubmitted = null;

  function keyOf(el) { return el.getAttribute('data-state-key') || el.name || el.id || ''; }

  function valueOf(el, root) {
    if (el.type === 'checkbox') {
      var group = root.querySelectorAll('input[type=checkbox][name="' + CSS.escape(el.name) + '"]');
      if (el.name && group.length > 1) {
        return Array.prototype.filter.call(group, function (c) { return c.checked; }).map(function (c) { return c.value; });
      }
      return el.checked;
    }
    if (el.type === 'radio') {
      var r = root.querySelector('input[type=radio][name="' + CSS.escape(el.name) + '"]:checked');
      return r ? r.value : '';
    }
    if (el.type === 'file') {
      return Array.prototype.map.call(el.files || [], function (f) { return f.name; });
    }
    if (el.tagName === 'SELECT' && el.multiple) {
      return Array.prototype.map.call(el.selectedOptions, function (o) { return o.value; });
    }
    return el.value;
  }

  var MockATS = {
    params: params,
    captchaEnabled: params.get('captcha') === '1',

    /* Bubble-phase delegated listeners, like a typical site: events must really bubble to be seen. */
    track: function (root) {
      root = root || document;
      ['input', 'change'].forEach(function (type) {
        root.addEventListener(type, function (e) {
          var el = (e.composedPath && e.composedPath()[0]) || e.target;
          if (!el || !el.tagName) return;
          var k = keyOf(el);
          if (!k) return;
          var scope = el.getRootNode ? el.getRootNode() : document;
          window.__afState[k] = valueOf(el, scope.querySelectorAll ? scope : document);
          window.__afEvents.push(type + ':' + k);
        });
      });
    },

    set: function (key, value) { window.__afState[key] = value; window.__afEvents.push('set:' + key); },

    /* Insert a CAPTCHA placeholder into `slot` when ?captcha=1 is present. */
    renderCaptcha: function (slot) {
      if (!this.captchaEnabled || !slot) return null;
      var d = document.createElement('div');
      d.className = 'g-recaptcha';
      d.setAttribute('data-sitekey', 'synthetic-test-sitekey');
      d.setAttribute('data-captcha', 'placeholder');
      d.textContent = 'CAPTCHA placeholder (synthetic). A human must solve this; automation must stop here.';
      slot.appendChild(d);
      return d;
    },

    captchaBlocks: function () {
      return !!document.querySelector('.g-recaptcha, .h-captcha, [data-captcha]') && !window.__afCaptchaSolved;
    },

    /* Show the confirmation. `container` is replaced; `company` is shown in the text. */
    confirm: function (container, company, payload) {
      window.__afSubmitCount += 1;
      window.__afSubmitted = payload || null;
      try { sessionStorage.setItem('af_submitted', JSON.stringify({ at: Date.now(), payload: payload || null })); } catch (e) {}
      var box = document.createElement('div');
      box.id = 'af-confirmation';
      box.setAttribute('role', 'status');
      box.innerHTML = '<h2>Application submitted</h2><p>Thank you for applying to ' + company +
        '. Your application has been received.</p><p class="af-note">(Synthetic confirmation - nothing was sent anywhere.)</p>';
      container.innerHTML = '';
      container.appendChild(box);
      document.title = 'Application submitted - ' + company;
    },

    payloadOf: function (form) {
      var out = {};
      new FormData(form).forEach(function (v, k) {
        var val = (typeof File !== 'undefined' && v instanceof File) ? ('file:' + v.name) : v;
        if (k in out) { out[k] = [].concat(out[k], val); } else { out[k] = val; }
      });
      return out;
    },

    /* Wire a <form>: block on CAPTCHA, run `validate()` (returns list of messages), else confirm. */
    wireSubmit: function (form, opts) {
      var self = this;
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var errBox = opts.errorBox || form.querySelector('.af-submit-error');
        if (self.captchaBlocks()) {
          if (errBox) errBox.textContent = 'Please complete the CAPTCHA before submitting.';
          window.__afEvents.push('blocked:captcha');
          return;
        }
        var problems = opts.validate ? opts.validate() : [];
        if (problems.length) {
          if (errBox) errBox.textContent = problems.join(' ');
          window.__afEvents.push('blocked:validation');
          return;
        }
        self.confirm(opts.container || form, opts.company, self.payloadOf(form));
      });
    },

    /* Required-field check used by forms without native validation. */
    missingRequired: function (root) {
      var missing = [];
      root.querySelectorAll('[required]').forEach(function (el) {
        if (el.disabled) return;
        var v = valueOf(el, root);
        var empty = (el.type === 'checkbox') ? !el.checked : (Array.isArray(v) ? v.length === 0 : !String(v).trim());
        if (empty) missing.push(el.name || el.id);
      });
      return missing;
    }
  };
  window.MockATS = MockATS;
})();
