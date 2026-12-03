/**
 * The member card number: 12 digits, shown 4-4-4. The first digit is 1–9, the
 * next ten random, the last a Luhn check digit (catches a mistyped digit at
 * the till). Display and search only — it is never a login, a payment or a
 * redemption credential.
 */

/** A random digit 0–9 from the platform's secure generator (rejection sampling: no modulo bias). */
function randomDigits(count) {
  const digits = [];
  while (digits.length < count) {
    for (const byte of crypto.getRandomValues(new Uint8Array(count * 2))) {
      if (byte < 250 && digits.length < count) digits.push(byte % 10);
    }
  }
  return digits;
}

/** The Luhn check digit that follows `body` (a string of digits). */
export function luhnCheckDigit(body) {
  let sum = 0;
  const digits = String(body).split("").map(Number);
  // The check digit will sit to the right, so the rightmost body digit is doubled.
  for (let index = digits.length - 1, double = true; index >= 0; index -= 1, double = !double) {
    let digit = digits[index];
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return (10 - (sum % 10)) % 10;
}

/** Whether `value` is 12 digits whose last is the Luhn check digit of the rest. */
export function isValidCardNo(value) {
  const text = String(value ?? "");
  return /^[1-9]\d{11}$/.test(text) && luhnCheckDigit(text.slice(0, 11)) === Number(text[11]);
}

/** A fresh card number: 11 random digits (the first never 0) and the check digit. */
export function generateCardNo() {
  let first = 0;
  while (first === 0) [first] = randomDigits(1);
  const head = [first, ...randomDigits(10)].join("");
  return `${head}${luhnCheckDigit(head)}`;
}

/** "123456789018" → "1234 5678 9018" for display. */
export function formatCardNo(value) {
  return String(value ?? "").replace(/(\d{4})(?=\d)/g, "$1 ");
}

/** What a search box holds, as card digits: "1234 5678-9018" → "123456789018"; "" when it has no digits. */
export function cardDigits(text) {
  const value = String(text ?? "").trim();
  return /^[\d\s-]+$/.test(value) ? value.replace(/\D/g, "") : "";
}
