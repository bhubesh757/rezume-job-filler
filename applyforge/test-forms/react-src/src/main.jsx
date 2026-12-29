/* Synthetic custom career site for "Adventure Works Studio" (fictional), built with real React so the
 * controlled-input value tracker behaves exactly as on production React sites: setting el.value without the
 * native setter + an 'input' event is NOT seen by React state. Build: npm run build -> ../generic/app.js */
import React, { useState, useId, useRef } from 'react';
import { createRoot } from 'react-dom/client';

const COMPANY = 'Adventure Works Studio';
const CITIES = ['Bengaluru, Karnataka, India', 'Chennai, Tamil Nadu, India', 'Hyderabad, Telangana, India',
  'Mumbai, Maharashtra, India', 'Pune, Maharashtra, India', 'New Delhi, Delhi, India', 'Kochi, Kerala, India'];
const SKILLS = ['Python', 'TypeScript', 'React', 'Kubernetes', 'Go', 'Java'];
const WHY_MAX = 300;
const params = new URLSearchParams(location.search);
const CAPTCHA = params.get('captcha') === '1';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function Field({ label, id, error, children, required }) {
  return (
    <div className="af-field" data-field={id}>
      <label htmlFor={id}>{label}{required ? <span className="req" aria-hidden="true"> *</span> : null}</label>
      {children}
      {error ? <p className="err" id={id + '-error'} role="alert">{error}</p> : null}
    </div>
  );
}

function LocationCombobox({ value, onSelect, error }) {
  const [query, setQuery] = useState(value || '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = 'location-listbox';
  const q = query.trim().toLowerCase();
  const opts = q ? CITIES.filter(c => c.toLowerCase().includes(q) || q.includes(c.split(',')[0].toLowerCase())) : CITIES;
  const choose = (c) => { onSelect(c); setQuery(c); setOpen(false); setActive(-1); };
  return (
    <div className="af-field" data-field="location">
      <label id="location-label" htmlFor="location">Current location<span className="req" aria-hidden="true"> *</span></label>
      <div className="combo">
        <input id="location" name="location" type="text" role="combobox" autoComplete="off"
          aria-labelledby="location-label" aria-autocomplete="list" aria-expanded={open} aria-controls={listId}
          aria-activedescendant={active >= 0 && opts[active] ? 'location-opt-' + active : undefined}
          aria-required="true" aria-invalid={error ? 'true' : 'false'} value={query}
          onChange={e => { setQuery(e.target.value); setOpen(true); setActive(-1); if (value) onSelect(''); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(a + 1, opts.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
            else if (e.key === 'Enter' && open && opts.length) { e.preventDefault(); choose(opts[active >= 0 ? active : 0]); }
            else if (e.key === 'Escape') setOpen(false);
          }} />
        {open && opts.length > 0 ? (
          <ul id={listId} role="listbox" aria-labelledby="location-label" className="combo-list">
            {opts.map((c, i) => (
              <li key={c} id={'location-opt-' + i} role="option" aria-selected={i === active}
                onMouseDown={e => e.preventDefault()} onClick={() => choose(c)}>{c}</li>
            ))}
          </ul>
        ) : null}
      </div>
      {error ? <p className="err" id="location-error" role="alert">{error}</p> : null}
    </div>
  );
}

function App() {
  const [s, setS] = useState({ firstName: '', lastName: '', email: '', phone: '', location: '', relocate: '',
    skills: [], startDate: '', whyUs: '', resume: '', consent: false });
  const [touched, setTouched] = useState({});
  const [errors, setErrors] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [captchaMsg, setCaptchaMsg] = useState('');
  const upd = (k) => (e) => setS(prev => ({ ...prev, [k]: e.target.value }));
  const touch = (k) => () => setTouched(t => ({ ...t, [k]: true }));

  const emailError = s.email && !EMAIL_RE.test(s.email) ? 'Please enter a valid email address.' : '';

  const validate = () => {
    const e = {};
    if (!s.firstName.trim()) e.firstName = 'This field is required.';
    if (!s.lastName.trim()) e.lastName = 'This field is required.';
    if (!s.email.trim()) e.email = 'This field is required.'; else if (emailError) e.email = emailError;
    if (!s.location) e.location = 'Please choose a location from the list.';
    if (!s.relocate) e.relocate = 'Please choose an option.';
    if (!s.resume) e.resume = 'Please attach your resume.';
    if (s.whyUs.length > WHY_MAX) e.whyUs = 'Too long.';
    if (!s.consent) e.consent = 'You must accept the privacy notice to apply.';
    return e;
  };

  const onSubmit = (ev) => {
    ev.preventDefault();
    if (CAPTCHA && !window.__afCaptchaSolved) { setCaptchaMsg('Please complete the CAPTCHA.'); window.__afEvents && window.__afEvents.push('blocked:captcha'); return; }
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) { window.__afEvents && window.__afEvents.push('blocked:validation'); return; }
    window.__afSubmitCount = (window.__afSubmitCount || 0) + 1;
    window.__afSubmitted = { ...s };
    document.title = 'Application submitted - ' + COMPANY;
    setSubmitted(true);
  };

  if (submitted) {
    return (
      <div id="af-confirmation" role="status">
        <h2>Application submitted</h2>
        <p>Thank you for applying to {COMPANY}. Your application has been received.</p>
        <p className="af-note">(Synthetic confirmation - nothing was sent anywhere.)</p>
      </div>
    );
  }

  const err = (k) => errors[k] || (k === 'email' && (touched.email || s.email) ? emailError : '');
  return (
    <form id="careers-application" onSubmit={onSubmit} noValidate aria-label="Job application">
      <h2>Apply: Frontend Engineer</h2>
      <Field label="First name" id="firstName" required error={err('firstName')}>
        <input id="firstName" name="firstName" type="text" autoComplete="given-name" aria-required="true"
          value={s.firstName} onChange={upd('firstName')} />
      </Field>
      <Field label="Last name" id="lastName" required error={err('lastName')}>
        <input id="lastName" name="lastName" type="text" autoComplete="family-name" aria-required="true"
          value={s.lastName} onChange={upd('lastName')} />
      </Field>
      <Field label="Email address" id="email" required error={err('email')}>
        <input id="email" name="email" type="email" autoComplete="email" aria-required="true"
          aria-invalid={err('email') ? 'true' : 'false'} aria-describedby={err('email') ? 'email-error' : undefined}
          value={s.email} onChange={upd('email')} onBlur={touch('email')} />
      </Field>
      <Field label="Phone number" id="phone">
        <input id="phone" name="phone" type="tel" autoComplete="tel" value={s.phone} onChange={upd('phone')} />
      </Field>
      <LocationCombobox value={s.location} error={errors.location}
        onSelect={(c) => setS(prev => ({ ...prev, location: c }))} />

      <div className="af-field" data-field="relocate">
        <div id="relocate-label" className="group-label">Are you willing to relocate?<span className="req" aria-hidden="true"> *</span></div>
        <div role="radiogroup" aria-labelledby="relocate-label" aria-required="true">
          {['Yes', 'No'].map(o => (
            <label key={o} className="inline"><input type="radio" name="relocate" value={o}
              checked={s.relocate === o} onChange={upd('relocate')} /> {o}</label>
          ))}
        </div>
        {errors.relocate ? <p className="err" role="alert">{errors.relocate}</p> : null}
      </div>

      <fieldset className="af-field" data-field="skills">
        <legend>Which of these do you use regularly?</legend>
        {SKILLS.map(sk => (
          <label key={sk} className="inline"><input type="checkbox" name="skills" value={sk}
            checked={s.skills.includes(sk)}
            onChange={e => setS(prev => ({ ...prev, skills: e.target.checked ? [...prev.skills, sk] : prev.skills.filter(x => x !== sk) }))} /> {sk}</label>
        ))}
      </fieldset>

      <Field label="Earliest start date" id="startDate">
        <input id="startDate" name="startDate" type="date" value={s.startDate} onChange={upd('startDate')} />
      </Field>

      <Field label={'Why do you want to work at ' + COMPANY + '?'} id="whyUs" error={errors.whyUs}>
        <textarea id="whyUs" name="whyUs" rows={4} maxLength={WHY_MAX} value={s.whyUs} onChange={upd('whyUs')} />
        <div className="counter" id="whyUs-counter" aria-live="polite">{s.whyUs.length}/{WHY_MAX}</div>
      </Field>

      <Field label="Resume" id="resume" required error={errors.resume}>
        <input id="resume" name="resume" type="file" accept=".pdf,.doc,.docx" aria-required="true"
          onChange={e => setS(prev => ({ ...prev, resume: e.target.files && e.target.files[0] ? e.target.files[0].name : '' }))} />
      </Field>

      <div className="af-field" data-field="consent">
        <label className="inline"><input type="checkbox" id="consent" name="consent" checked={s.consent}
          onChange={e => setS(prev => ({ ...prev, consent: e.target.checked }))} aria-required="true" />
          {' '}I have read the candidate privacy notice and consent to my data being processed for this application.</label>
        {errors.consent ? <p className="err" role="alert">{errors.consent}</p> : null}
      </div>

      {CAPTCHA ? <div className="g-recaptcha" data-sitekey="synthetic-test-sitekey" data-captcha="placeholder">CAPTCHA placeholder (synthetic)</div> : null}
      {captchaMsg ? <p className="err" role="alert">{captchaMsg}</p> : null}
      {Object.keys(errors).length ? <p className="err" id="form-error-summary" role="alert">Please fix the errors above.</p> : null}
      <button type="submit" id="submit-application">Submit application</button>

      <details open className="state">
        <summary>Live React state (for tests)</summary>
        <pre id="state-preview" data-testid="state-preview">{JSON.stringify(s)}</pre>
      </details>
    </form>
  );
}

createRoot(document.getElementById('root')).render(<App />);
