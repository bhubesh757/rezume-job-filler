// Page engine — the sensitive-question rule (pure: no DOM, no chrome.*, so unit tests and other engine modules can use it).
// Sensitive, legal, demographic and consent questions are never scanned or filled. One-time / verification codes
// (OTP, 2FA/MFA, PIN, security codes) are never read, sent, saved or filled either.
export const EXCLUDED = /password|passwd|passcode|\botp\b|one.?time.?(code|password|passcode|pin|token)|verification.?(code|pin|token)|verify.?code|confirmation.?code|auth(entication|orization)?.?code|access.?code|security.?(code|pin)|\b2fa\b|\bmfa\b|two.?(factor|step)|multi.?factor|\bpin\b(?!\s*-?code)|pin.?number|sms.?code|\btotp\b|\bssn\b|social.?security|national.?id|national.?insurance|aadhaa?r|\bpan\b.?(card|number)|passport|government.?id|tax.?id|credit.?card|card.?number|cvv|payment|bank.?account|routing.?number|iban|\brace\b|ethnic|gender|pronoun|sexual.?orientation|disabilit|veteran|military.?status|religio|date.?of.?birth|birth.?date|\bdob\b|\bage\b|marital|citizenship|visa|work.?(permit|authori[sz]ation)|authori[sz]ed to work|legally (authori[sz]ed|eligible)|sponsor(ship)?|criminal|convict|felony|background.?check|demographic|self.?identif|consent|captcha|recaptcha|hcaptcha|i (agree|accept|acknowledge|certify|confirm)|agree to|terms.?(and|&).?conditions|privacy.?policy|salary.?history|current.?(salary|compensation)|previous.?(salary|compensation)/i;

/** Pay questions other than an expected/desired figure ("CTC", "Total CTC", "Salary (current)", "Last drawn"): on
 * Indian forms a bare "CTC" means current CTC. Never filled from profile, never learned. */
const PAY_WORDS = /\b(ctc|salary|salaries|compensation|package|remuneration|emoluments)\b|\bcctc\b|last.?drawn/i;
const EXPECTED_PAY = /expect|\bectc\b|desired|expectation|target|asking|preferred|anticipated|range for (this|the) (role|position)/i;
const currentPay = (t: string): boolean => PAY_WORDS.test(t) && !EXPECTED_PAY.test(t);
export function excluded(signal: string): boolean { return EXCLUDED.test(signal) || currentPay(signal); }
