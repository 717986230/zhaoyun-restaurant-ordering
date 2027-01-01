/**
 * What a password may not be. Length is checked by `assertPassword`
 * (shared/auth.mjs); this is the other half: the passwords everyone tries
 * first, which no length makes safe. Shared by the server and the sign-up forms.
 */
export const PASSWORD_MIN = 8;
/** The console accounts (owner, managers). The owner chose three; the sign-in limits (shared/http.mjs guessBudget) are what stops guessing. */
export const ADMIN_PASSWORD_MIN = 3;

const COMMON = new Set([
  "password", "password1", "password12", "password123", "passwort", "passwort1", "passwort123", "qwertyui", "qwertyuiop", "qwerty123",
  "qwertzui", "qwertzuiop", "asdfghjk", "asdfghjkl", "zxcvbnm1", "iloveyou", "letmein1", "welcome1", "welcome123", "admin123", "admin1234",
  "administrator", "abcd1234", "abc12345", "abcdefgh", "abcdefghi", "monkey123", "dragon123", "football", "baseball", "sunshine",
  "restaurant", "restaurant1", "zhaoyun", "zhaoyun1", "zhaoyun123", "chirikitchen", "12345678", "123456789", "1234567890", "12345678910",
  "87654321", "987654321", "11111111", "00000000", "88888888", "66666666", "99999999", "12341234", "11223344", "1q2w3e4r", "1qaz2wsx",
  "a1234567", "aa123456", "11112222", "12121212", "qwerty12", "qwerty1234", "asdf1234", "zaq12wsx", "q1w2e3r4", "password!", "pass1234", "passw0rd", "p@ssw0rd", "iloveyou1", "12344321", "1234abcd", "abcd12345", "123123123", "666666666", "888888888", "5201314520", "woaini1314", "woaini123",
]);

/** Whether `value` is a password everyone guesses: on the list, one character repeated, or a straight run (12345678, abcdefgh). */
export function isCommonPassword(value) {
  const text = String(value ?? "").toLowerCase();
  if (COMMON.has(text)) return true;
  if (text.length >= 4 && new Set(text).size === 1) return true;
  if (text.length >= 6) {
    let run = true;
    for (let index = 1; index < text.length; index += 1) {
      const step = text.charCodeAt(index) - text.charCodeAt(index - 1);
      if (step !== 1 && step !== -1) { run = false; break; }
    }
    if (run) return true;
  }
  return false;
}
