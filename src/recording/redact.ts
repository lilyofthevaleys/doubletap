// Takes secrets and personal details out of what a conversation held, before it is kept in a file someone may share.
// It knows names of fields and shapes of text, so it misses what looks like ordinary words, such as a name or a street.
// Whoever shares a file still has to read it first.

export const REMOVED = '[removed]';

const SECRET_NAME = /pass(word|phrase|code)|secret|token|api[-_ ]?key|authori[sz]ation|cookie|credential|private[-_ ]?key|session[-_ ]?id|cvc|cvv|card[-_ ]?number|iban|^e?-?mail$|phone/i;

// Longest first where two could match the same text.
const SHAPES: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi,
  /\b(sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abprs]|whsec|AKIA|AIza)[-_]?[\w-]{12,}/g,
  /[\w.+-]+@[\w-]+(\.[\w-]+)+/g,
];
const QUERY = /(\bhttps?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]+/gi;
const LONG_NUMBER = /(?<![\w.])\+?\d(?:[ -]?\d){9,18}(?![\w.])/g;

// The check digit of a payment card, so an order number of the same length stays readable.
function isCard(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, at) => {
    const value = Number(digit) * (at % 2 === 1 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return digits.length >= 13 && sum % 10 === 0;
}

function redactText(text: string): string {
  // A tool's result is often JSON inside a string, whose field names say more than its text does.
  if (/^\s*[{[]/.test(text)) {
    try {
      const value: unknown = JSON.parse(text);
      const clean = redact(value);
      return JSON.stringify(clean) === JSON.stringify(value) ? text : JSON.stringify(clean);
    } catch {
      // Not JSON after all, so it is read as text.
    }
  }
  return SHAPES.reduce((left, shape) => left.replace(shape, REMOVED), text)
    .replace(QUERY, `$1?${REMOVED}`)
    .replace(LONG_NUMBER, (found) => (found.startsWith('+') || isCard(found.replace(/\D/g, '')) ? REMOVED : found));
}

export function redact<T>(value: T): T {
  if (typeof value === 'string') {
    return redactText(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map(redact) as T;
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).map(([name, held]) => (
    [name, SECRET_NAME.test(name) && held !== null ? REMOVED : redact(held)]
  ))) as T;
}
