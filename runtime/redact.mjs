// Finds personal data in free text before it reaches the log. Names cannot be found this way.
const EMAIL = /[^\s@<>"]{1,64}@[^\s@<>"]{1,255}/gu;
const IDENTITY = /(?<!\d)(?:\d{2})?\d{6}[-+ ]?\d{4}(?!\d)/g;
const PHONE = /(?<!\d)(?:\+46|0046|0)(?:[ -]?\d){7,10}(?!\d)/g;

function isIdentity(text) {
  const digits = text.replace(/\D/g, "").slice(-10);
  const month = Number(digits.slice(2, 4));
  // Swedish coordination numbers have 60 added to the day.
  const day = Number(digits.slice(4, 6)) % 60;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const sum = [...digits].reduce((total, digit, index) => {
    const value = Number(digit) * (index % 2 ? 1 : 2);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

export function redact(text) {
  return text
    .replace(EMAIL, (hit) => (hit.split("@")[1].includes(".") ? "[email]" : hit))
    .replace(IDENTITY, (hit) => (isIdentity(hit) ? "[identity number]" : hit))
    .replace(PHONE, "[phone]");
}
