/**
 * Email the restaurant sends: the code that proves a guest's address is
 * theirs, before they may book a table (shared/email-verify.mjs).
 *
 * Sent through Brevo's transactional API when the deployment has its key
 * (docs/MAIL.md): BREVO_API_KEY, BREVO_SENDER_EMAIL (a sender verified in
 * Brevo), BREVO_SENDER_NAME. Without them there is nothing to send with, so
 * no address is asked to prove itself and bookings go on as before.
 *
 * MAIL_OUTBOX=1 keeps the messages in the database instead of sending them
 * — for the tests, which read the code the guest would have got. It is
 * never on where a Brevo key is set.
 *
 * Nothing here may import `node:` anything, so it runs unchanged on Workers.
 */

export const BREVO_EMAIL_URL = "https://api.brevo.com/v3/smtp/email";

/** How this deployment sends mail, from its environment; null when it cannot. */
export function mailConfig(env = {}) {
  if (env.BREVO_API_KEY && env.BREVO_SENDER_EMAIL) {
    return { provider: "brevo", apiKey: String(env.BREVO_API_KEY), senderEmail: String(env.BREVO_SENDER_EMAIL), senderName: String(env.BREVO_SENDER_NAME || "") };
  }
  if (env.MAIL_OUTBOX === "1" || env.MAIL_OUTBOX === true) return { provider: "outbox" };
  return null;
}

/** What the console shows: whether mail goes out, how, and from whom. Never the key. */
export function mailStatus(config) {
  if (!config) return { configured: false, provider: null, sender: null };
  // An SMTP key (xsmtpsib-) is not an API key: Brevo's API refuses it with 401.
  const smtpKey = config.provider === "brevo" && /^xsmtpsib-/i.test(config.apiKey);
  return { configured: true, provider: config.provider, sender: config.provider === "brevo" ? config.senderEmail : null, ...(smtpKey ? { smtpKey: true } : {}) };
}

/** The request Brevo takes for one message. */
export function brevoRequest(config, { to, subject, text, html }, restaurantName = "") {
  return {
    url: BREVO_EMAIL_URL,
    init: {
      method: "POST",
      headers: { "api-key": config.apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { email: config.senderEmail, name: config.senderName || restaurantName || config.senderEmail },
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: html
      })
    }
  };
}

const COPY = {
  zh: {
    subject: "{restaurant} 验证码：{code}",
    lead: "你的邮箱验证码是：",
    expires: "验证码 {minutes} 分钟内有效。不是你本人操作的话，忽略这封邮件即可。",
    pwSubject: "{restaurant}：重设密码的验证码 {code}",
    pwLead: "你正在重设账户密码，验证码是：",
    pwExpires: "验证码 {minutes} 分钟内有效。不是你本人操作的话，请忽略这封邮件，你的密码不会改变。",
    testSubject: "{restaurant}：测试邮件",
    test: "邮件服务已经连通，顾客会收到这样的验证码邮件。",
    bookingConfirmedSubject: "{restaurant}：预约已确认 · {date} {time}",
    bookingPendingSubject: "{restaurant}：预约已收到 · {date} {time}",
    bookingConfirmedLead: "你的预约已确认：",
    bookingPendingLead: "我们收到了你的预约，正在确认，确认后会再通知你：",
    bookingCancelledSubject: "{restaurant}：预约已取消 · {date} {time}",
    bookingCancelledLead: "你的以下预约已取消：",
    bookingDate: "日期：{date}",
    bookingTime: "时间：{time}",
    bookingParty: "人数：{party} 位",
    bookingTable: "桌号：{table}",
    bookingReference: "预约号：{reference}",
    bookingManage: "查看或取消预约：{url}",
    reminderSubject: "{restaurant}：预约提醒 · 明天 {date} {time}",
    reminderLead: "提醒您，明天在 {restaurant} 有一个预约：",
    waitlistReadySubject: "{restaurant}：您的桌子准备好了",
    waitlistReadyLead: "{name} 您好，您等候的桌子（{party} 位）已经准备好了，请到前台就座。",
    waitlistReadyTail: "如果您已经离开或不再需要，请告知我们，谢谢。",
    birthdaySubject: "{restaurant} 祝你生日快乐！",
    birthdayLead: "{name}，祝你生日快乐！",
    birthdayOffer: "整个生日月来店用餐，报手机号或邮箱给收银员，即享会员价 {percent}% off。",
    birthdayPlain: "感谢你一直以来的支持，期待再见到你。",
    birthdayStop: "不想再收到生日邮件？在账户里清除生日即可。",
    broadcastUnsub: "不想再收到这类活动邮件？点此随时退订：",
    inviteSubject: "{restaurant}：请设置你的管理密码",
    inviteLead: "你好，你被邀请管理 {restaurant}：",
    inviteSet: "请在下面链接设置你的密码：",
    inviteExpires: "链接 7 天内有效，只能使用一次。不是你本人操作的话，忽略这封邮件即可。",
    resetSubject: "{restaurant}：重设你的管理密码",
    resetLead: "你好，有人申请重设 {restaurant} 的管理密码：",
    resetSet: "请在下面链接设置新密码：",
    resetExpires: "链接 7 天内有效，只能使用一次。不是你本人操作的话，忽略这封邮件即可。"
  },
  de: {
    subject: "{restaurant} – Ihr Bestätigungscode: {code}",
    lead: "Ihr Bestätigungscode lautet:",
    expires: "Der Code ist {minutes} Minuten gültig. Wenn Sie das nicht angefordert haben, können Sie diese E-Mail ignorieren.",
    pwSubject: "{restaurant}: Code zum Zurücksetzen Ihres Passworts {code}",
    pwLead: "Sie möchten Ihr Passwort zurücksetzen. Ihr Code lautet:",
    pwExpires: "Der Code gilt {minutes} Minuten. Wenn Sie das nicht waren, ignorieren Sie diese E-Mail – Ihr Passwort bleibt unverändert.",
    testSubject: "{restaurant}: Test-E-Mail",
    test: "Der E-Mail-Versand funktioniert – so erhalten Gäste ihren Bestätigungscode.",
    bookingConfirmedSubject: "{restaurant} – Reservierung bestätigt · {date} {time}",
    bookingPendingSubject: "{restaurant} – Reservierung eingegangen · {date} {time}",
    bookingConfirmedLead: "Ihre Reservierung ist bestätigt:",
    bookingPendingLead: "Wir haben Ihre Reservierung erhalten und bestätigen sie in Kürze:",
    bookingCancelledSubject: "{restaurant} – Reservierung storniert · {date} {time}",
    bookingCancelledLead: "Ihre folgende Reservierung wurde storniert:",
    bookingDate: "Datum: {date}",
    bookingTime: "Uhrzeit: {time}",
    bookingParty: "Personen: {party}",
    bookingTable: "Tisch: {table}",
    bookingReference: "Buchungsnr.: {reference}",
    bookingManage: "Reservierung ansehen oder stornieren: {url}",
    reminderSubject: "{restaurant} – Erinnerung an Ihre Reservierung · morgen {date} {time}",
    reminderLead: "Zur Erinnerung: Sie haben morgen eine Reservierung im {restaurant}:",
    waitlistReadySubject: "{restaurant} – Ihr Tisch ist bereit",
    waitlistReadyLead: "Hallo {name}, Ihr Tisch für {party} Personen ist frei. Bitte kommen Sie zum Empfang.",
    waitlistReadyTail: "Falls Sie schon gegangen sind oder den Tisch nicht mehr brauchen, sagen Sie uns bitte Bescheid.",
    birthdaySubject: "{restaurant} – alles Gute zum Geburtstag!",
    birthdayLead: "Liebe/r {name}, alles Gute zum Geburtstag!",
    birthdayOffer: "Den ganzen Geburtstagsmonat erhalten Sie bei uns {percent}% Mitgliedspreis – einfach an der Kassa Ihre Nummer oder E-Mail nennen.",
    birthdayPlain: "Danke für Ihre Treue – wir freuen uns auf Ihren nächsten Besuch.",
    birthdayStop: "Keine Geburtstagsmails mehr? Löschen Sie Ihren Geburtstag im Konto.",
    broadcastUnsub: "Keine solchen Aktions-E-Mails mehr? Jederzeit hier abmelden:",
    inviteSubject: "{restaurant}: Bitte lege dein Admin-Passwort fest",
    inviteLead: "Hallo, du wurdest eingeladen, {restaurant} zu verwalten:",
    inviteSet: "Lege dein Passwort unter diesem Link fest:",
    inviteExpires: "Der Link ist 7 Tage gültig und nur einmal verwendbar. Wenn du das nicht angefordert hast, kannst du diese E-Mail ignorieren.",
    resetSubject: "{restaurant}: Dein Admin-Passwort zurücksetzen",
    resetLead: "Hallo, jemand hat das Zurücksetzen des Admin-Passworts für {restaurant} angefordert:",
    resetSet: "Lege dein neues Passwort unter diesem Link fest:",
    resetExpires: "Der Link ist 7 Tage gültig und nur einmal verwendbar. Wenn du das nicht angefordert hast, kannst du diese E-Mail ignorieren."
  },
  en: {
    subject: "{restaurant} – your verification code: {code}",
    lead: "Your verification code is:",
    expires: "The code is valid for {minutes} minutes. If you did not ask for it, you can ignore this email.",
    pwSubject: "{restaurant}: your password reset code {code}",
    pwLead: "You asked to reset your password. Your code is:",
    pwExpires: "The code is valid for {minutes} minutes. If this was not you, ignore this email – your password stays as it is.",
    testSubject: "{restaurant}: test email",
    test: "Email is working – this is how guests receive their verification code.",
    bookingConfirmedSubject: "{restaurant} – booking confirmed · {date} {time}",
    bookingPendingSubject: "{restaurant} – booking received · {date} {time}",
    bookingConfirmedLead: "Your booking is confirmed:",
    bookingPendingLead: "We have your booking and will confirm it shortly:",
    bookingCancelledSubject: "{restaurant} – booking cancelled · {date} {time}",
    bookingCancelledLead: "Your booking below has been cancelled:",
    bookingDate: "Date: {date}",
    bookingTime: "Time: {time}",
    bookingParty: "Party: {party}",
    bookingTable: "Table: {table}",
    bookingReference: "Reference: {reference}",
    bookingManage: "View or cancel your booking: {url}",
    reminderSubject: "{restaurant} – a reminder about your booking · tomorrow {date} {time}",
    reminderLead: "A reminder: you have a booking at {restaurant} tomorrow:",
    waitlistReadySubject: "{restaurant} – your table is ready",
    waitlistReadyLead: "Hi {name}, your table for {party} is ready. Please come to the host stand.",
    waitlistReadyTail: "If you have already left or no longer need the table, please let us know.",
    birthdaySubject: "{restaurant} – happy birthday!",
    birthdayLead: "Happy birthday, {name}!",
    birthdayOffer: "All through your birthday month you get {percent}% member price with us – just give the cashier your number or email.",
    birthdayPlain: "Thank you for being our guest – we look forward to seeing you again.",
    birthdayStop: "No more birthday emails? Clear your birthday in your account.",
    broadcastUnsub: "No more emails like this? Unsubscribe any time here:",
    inviteSubject: "{restaurant}: please set your admin password",
    inviteLead: "Hi, you have been invited to manage {restaurant}:",
    inviteSet: "Set your password at this link:",
    inviteExpires: "The link is valid for 7 days and can only be used once. If you did not ask for it, you can ignore this email.",
    resetSubject: "{restaurant}: reset your admin password",
    resetLead: "Hi, someone asked to reset the admin password for {restaurant}:",
    resetSet: "Set your new password at this link:",
    resetExpires: "The link is valid for 7 days and can only be used once. If you did not ask for it, you can ignore this email."
  }
};

function fill(text, values) {
  return text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

/** The code's email, in the guest's language (German by default: the restaurant is in Austria). */
export function codeMessage(code, { language = "de", restaurant = "", minutes = 10 } = {}) {
  const copy = COPY[["zh", "de", "en"].includes(language) ? language : "de"];
  const values = { restaurant: restaurant || "Restaurant", code, minutes };
  const lead = fill(copy.lead, values);
  const expires = fill(copy.expires, values);
  return {
    subject: fill(copy.subject, values),
    text: `${lead}\n\n${code}\n\n${expires}\n`,
    html: `<p>${escapeHtml(lead)}</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${escapeHtml(code)}</p><p style="color:#666">${escapeHtml(expires)}</p>`
  };
}

/** The code a guest who forgot their password asks for (shared/customer-store.mjs issueResetCode). */
export function passwordCodeMessage(code, { language = "de", restaurant = "", minutes = 10 } = {}) {
  const copy = COPY[["zh", "de", "en"].includes(language) ? language : "de"];
  const values = { restaurant: restaurant || "Restaurant", code, minutes };
  const lead = fill(copy.pwLead, values);
  const expires = fill(copy.pwExpires, values);
  return {
    subject: fill(copy.pwSubject, values),
    text: `${lead}\n\n${code}\n\n${expires}\n`,
    html: `<p>${escapeHtml(lead)}</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${escapeHtml(code)}</p><p style="color:#666">${escapeHtml(expires)}</p>`
  };
}

/**
 * The email a guest gets about a booking they made online: confirmed at once,
 * received and awaiting the restaurant's confirmation, or — once they cancel
 * through their own link — cancelled. It carries the day, time, party, table
 * (when one is set) and reference; the manage link rides along while the
 * booking still stands, and is dropped once it is cancelled.
 */
export function bookingMessage(reservation, { language = "de", restaurant = "", manageUrl = "" } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const cancelled = reservation.status === "cancelled";
  const confirmed = reservation.status === "confirmed";
  const values = { restaurant: restaurant || "Restaurant", date: reservation.date, time: reservation.time, party: reservation.party, table: reservation.table ?? "", reference: reservation.reference };
  const lines = [
    fill(copy.bookingDate, values),
    fill(copy.bookingTime, values),
    fill(copy.bookingParty, values),
    ...(reservation.table ? [fill(copy.bookingTable, values)] : []),
    fill(copy.bookingReference, values)
  ];
  const subject = cancelled ? copy.bookingCancelledSubject : confirmed ? copy.bookingConfirmedSubject : copy.bookingPendingSubject;
  const lead = fill(cancelled ? copy.bookingCancelledLead : confirmed ? copy.bookingConfirmedLead : copy.bookingPendingLead, values);
  // A cancelled booking has nothing left to manage, so no link.
  const manage = !cancelled && manageUrl ? fill(copy.bookingManage, { url: manageUrl }) : "";
  return {
    subject: fill(subject, values),
    text: `${lead}\n\n${lines.join("\n")}\n${manage ? `\n${manage}\n` : ""}`,
    html: `<p>${escapeHtml(lead)}</p><ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>${manage ? `<p><a href="${escapeHtml(manageUrl)}">${escapeHtml(fill(copy.bookingManage, { url: "" }).replace(/[:：]\s*$/, ""))}</a></p>` : ""}`
  };
}

/**
 * The reminder a guest gets the day before a confirmed booking, with the same
 * day, time, party, table and reference as the confirmation. No cancel link:
 * the one-time token behind it was given only to the guest's phone when they
 * booked and is kept here only as a hash, so a later reminder cannot carry it.
 */
export function reminderMessage(reservation, { language = "de", restaurant = "" } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const values = { restaurant: restaurant || "Restaurant", date: reservation.date, time: reservation.time, party: reservation.party, table: reservation.table ?? "", reference: reservation.reference };
  const lines = [
    fill(copy.bookingDate, values),
    fill(copy.bookingTime, values),
    fill(copy.bookingParty, values),
    ...(reservation.table ? [fill(copy.bookingTable, values)] : []),
    fill(copy.bookingReference, values)
  ];
  const lead = fill(copy.reminderLead, values);
  return {
    subject: fill(copy.reminderSubject, values),
    text: `${lead}\n\n${lines.join("\n")}\n`,
    html: `<p>${escapeHtml(lead)}</p><ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`
  };
}

/**
 * How a deployment sends one message, given its mail config and store: Brevo
 * when it has a key, the outbox table when the tests ask for it (MAIL_OUTBOX),
 * nothing at all when mail is off. The same sender the guests' codes use, so
 * createApi and the scheduled reminder (shared/reminders.mjs) send alike.
 * Returns true when the message went out (or was kept for a test), false when
 * it could not; never throws.
 */
export function createMailer({ mail, store, send = (...args) => fetch(...args) }) {
  /** One send; says why when it fails, so the owner's test button can show Brevo's own answer. */
  async function attempt(message) {
    if (!mail) return { ok: false, failure: null };
    if (mail.provider === "outbox") {
      await store.customers.recordOutbox(message);
      return { ok: true, failure: null };
    }
    const { url: address, init } = brevoRequest(mail, message, (await store.getSettings()).restaurantName);
    let failure;
    try {
      const response = await send(address, init);
      if (response.ok) return { ok: true, failure: null };
      failure = { status: response.status, detail: (await response.text()).slice(0, 300) };
      console.error(JSON.stringify({ level: "error", msg: "mail not sent", status: failure.status, detail: failure.detail }));
    } catch (error) {
      failure = { status: 0, detail: String(error?.message ?? error).slice(0, 300) };
      console.error(JSON.stringify({ level: "error", msg: "mail not sent", error: failure.detail }));
    }
    return { ok: false, failure };
  }
  const sendMail = async (message) => (await attempt(message)).ok;
  sendMail.detailed = attempt;
  return sendMail;
}

/** A plain-words reason for a Brevo refusal, for the owner (Chinese first, as the console is). */
export function mailFailureHint(failure) {
  if (!failure) return "";
  const reasons = {
    0: "连不上 Brevo（网络问题）",
    400: "发件人邮箱未在 Brevo 验证，或请求内容有误",
    401: "API 密钥无效，或 Brevo 的「授权 IP」限制拦住了 Cloudflare（请关闭 IP 限制），请用 xkeysib- 开头的 API v3 密钥",
    402: "Brevo 账户额度或付款有问题",
    403: "Brevo 账户未激活发信权限",
    429: "发信太频繁，请稍后再试"
  };
  const reason = reasons[failure.status] ?? "Brevo 拒绝了这封邮件";
  return `${reason}（Brevo ${failure.status}：${failure.detail}）`;
}

/** "Your table is ready" for a party on the walk-in waitlist (shared/waitlist.mjs). */
export function waitlistReadyMessage(entry, { language = "de", restaurant = "" } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const values = { restaurant: restaurant || "Restaurant", name: entry.name, party: entry.party };
  const lead = fill(copy.waitlistReadyLead, values);
  const tail = copy.waitlistReadyTail;
  return {
    subject: fill(copy.waitlistReadySubject, values),
    text: `${lead}\n\n${tail}\n`,
    html: `<p>${escapeHtml(lead)}</p><p>${escapeHtml(tail)}</p>`
  };
}

const CLOSING_COPY = {
  zh: { subject: "{restaurant}：日结 Z-Bon #{no} · {date}", lead: "{restaurant} 刚完成日结（Z-Bon #{no}，{at}）：", receipts: "销售 {sales} 张，冲销 {stornos} 张（小票 {first}–{last}）", gross: "合计：€{gross}", dishes: "其中菜品消费：€{dishes}", topUp: "会员充值：€{topUp}", voucher: "售券：€{voucher}", discount: "折扣：€{discount}", vat: "税率 {percent}%：含税 €{gross}", payments: "按付款方式", cash: "现金", card: "刷卡", voucherPay: "券", balance: "储值", tips: "小费：现金 €{cash}，刷卡 €{card}", drawer: "钱箱应有现金：€{cash}（不含小费）" },
  de: { subject: "{restaurant}: Tagesabschluss Z-Bon #{no} · {date}", lead: "Tagesabschluss von {restaurant} (Z-Bon #{no}, {at}):", receipts: "{sales} Verkäufe, {stornos} Stornos (Belege {first}–{last})", gross: "Gesamt: €{gross}", dishes: "davon Speisen & Getränke: €{dishes}", topUp: "Guthaben-Aufladungen: €{topUp}", voucher: "Gutschein-Verkauf: €{voucher}", discount: "Rabatte: €{discount}", vat: "USt {percent}%: brutto €{gross}", payments: "Nach Zahlungsart", cash: "Bar", card: "Karte", voucherPay: "Gutschein", balance: "Guthaben", tips: "Trinkgeld: bar €{cash}, Karte €{card}", drawer: "Soll-Bargeld in der Lade: €{cash} (ohne Trinkgeld)" },
  en: { subject: "{restaurant}: day closing Z-Bon #{no} · {date}", lead: "{restaurant} has closed the day (Z-Bon #{no}, {at}):", receipts: "{sales} sales, {stornos} stornos (receipts {first}–{last})", gross: "Total: €{gross}", dishes: "of which food & drink: €{dishes}", topUp: "Member top-ups: €{topUp}", voucher: "Vouchers sold: €{voucher}", discount: "Discounts: €{discount}", vat: "VAT {percent}%: gross €{gross}", payments: "By payment type", cash: "Cash", card: "Card", voucherPay: "Voucher", balance: "Balance", tips: "Tips: cash €{cash}, card €{card}", drawer: "Cash that should be in the drawer: €{cash} (tips excluded)" }
};

/**
 * 日结邮件: the day's closing (Z-Bon) as a short summary for the owner, sent
 * once the manager has closed the day. The same numbers the closing prints:
 * the takings, with dishes apart from top-ups and vouchers, VAT per rate, the
 * payment types, tips, and the cash the drawer should hold.
 */
export function closingMessage(closing, { language = "de", restaurant = "", timeZone = "Europe/Vienna" } = {}) {
  const copy = CLOSING_COPY[language] ?? CLOSING_COPY.de;
  const totals = closing.totals ?? {};
  const eur = (cents) => {
    const value = Math.round(Number(cents) || 0);
    const abs = Math.abs(value);
    return `${value < 0 ? "-" : ""}${Math.floor(abs / 100)}${language === "de" ? "," : "."}${String(abs % 100).padStart(2, "0")}`;
  };
  const when = new Date(closing.createdAt);
  const stamp = (options) => new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : language === "en" ? "en-GB" : "de-AT", { timeZone, ...options }).format(when);
  const values = { restaurant: restaurant || "Restaurant", no: closing.closingNo, date: stamp({ dateStyle: "medium" }), at: stamp({ dateStyle: "medium", timeStyle: "short" }), sales: totals.sales ?? 0, stornos: totals.stornos ?? 0, first: totals.firstReceiptNo ?? "", last: totals.lastReceiptNo ?? "" };
  const dishes = (totals.grossCents ?? 0) - (totals.topUpsSoldCents ?? 0) - (totals.vouchersSoldCents ?? 0);
  const lines = [
    fill(copy.receipts, values),
    fill(copy.gross, { gross: eur(totals.grossCents) }),
    fill(copy.dishes, { dishes: eur(dishes) }),
    ...(totals.topUpsSoldCents ? [fill(copy.topUp, { topUp: eur(totals.topUpsSoldCents) })] : []),
    ...(totals.vouchersSoldCents ? [fill(copy.voucher, { voucher: eur(totals.vouchersSoldCents) })] : []),
    ...(totals.discountCents ? [fill(copy.discount, { discount: eur(Math.abs(totals.discountCents)) })] : []),
    ...(totals.vat ?? []).map((group) => fill(copy.vat, { percent: group.percent, gross: eur(group.grossCents) }))
  ];
  const payments = totals.payments ?? {};
  const paid = [["cash", copy.cash], ["card", copy.card], ["voucher", copy.voucherPay], ["balance", copy.balance]].filter(([type]) => payments[type]).map(([type, label]) => `${label}: €${eur(payments[type])}`);
  const tail = [
    ...(totals.tipsCents ? [fill(copy.tips, { cash: eur(totals.tips?.cash), card: eur(totals.tips?.card) })] : []),
    fill(copy.drawer, { cash: eur(totals.cashCents) })
  ];
  const lead = fill(copy.lead, values);
  const list = (items) => `<ul>${items.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
  return {
    subject: fill(copy.subject, values),
    text: `${lead}\n\n${lines.join("\n")}\n${paid.length ? `\n${copy.payments}\n${paid.join("\n")}\n` : ""}\n${tail.join("\n")}\n`,
    html: `<p>${escapeHtml(lead)}</p>${list(lines)}${paid.length ? `<p><b>${escapeHtml(copy.payments)}</b></p>${list(paid)}` : ""}${list(tail)}`
  };
}

/** A message the owner sends themselves from the console, to see mail arrive. */
export function testMessage({ language = "de", restaurant = "" } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const values = { restaurant: restaurant || "Restaurant" };
  return { subject: fill(copy.testSubject, values), text: `${copy.test}\n`, html: `<p>${escapeHtml(copy.test)}</p>` };
}

/**
 * The email the owner gets when the system hits an error it did not plan for
 * (a request that ended in a 500). The caller sends it best-effort and at most
 * once per cooldown, so a burst of failures is one email, not a flood. Written
 * in all three languages, because the owner may read any of them, with the
 * request id that matches the line in the host's log (docs/OPERATIONS.md).
 */
export function alertMessage({ restaurant = "", method = "", path = "", requestId = "", time = "" } = {}) {
  const name = restaurant || "Restaurant";
  const where = `${method} ${path}`.trim();
  const facts = [
    `时间 / Zeit / time: ${time}`,
    `请求 / Anfrage / request: ${where}`,
    ...(requestId ? [`编号 / ID: ${requestId}`] : [])
  ];
  const zh = `${name} 的点餐系统刚刚遇到一个未预料到的错误（一次请求失败，返回 500）。可能还有更多，详见托管平台（Cloudflare）的日志。`;
  const de = `Im Bestellsystem von ${name} ist ein unerwarteter Fehler aufgetreten (eine Anfrage schlug mit 500 fehl). Weitere Details stehen im Log der Hosting-Plattform (Cloudflare).`;
  const en = `${name}'s ordering system hit an unexpected error (a request failed with 500). There may be more — see the hosting platform's log (Cloudflare).`;
  return {
    subject: `${name}：系统出错提醒 / Systemfehler / system error`,
    text: `${zh}\n\n${de}\n\n${en}\n\n${facts.join("\n")}\n`,
    html: `<p>${escapeHtml(zh)}</p><p>${escapeHtml(de)}</p><p>${escapeHtml(en)}</p><ul>${facts.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`
  };
}

/**
 * 生日祝福邮件: the greeting a member gets on their birthday, with the birthday
 * offer when there is one, and how to stop these mails (clear the birthday).
 */
export function birthdayMessage(name, { language = "de", restaurant = "", discountPercent = 0 } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const values = { restaurant: restaurant || "Restaurant", name: name || "", percent: discountPercent };
  const lead = fill(copy.birthdayLead, values).replace(/^[,，\s]+|\s+(?=[,，!！])/g, "");
  const body = discountPercent > 0 ? fill(copy.birthdayOffer, values) : copy.birthdayPlain;
  const stop = copy.birthdayStop;
  return {
    subject: fill(copy.birthdaySubject, values),
    text: `${lead}\n\n${body}\n\n${stop}\n`,
    html: `<p style="font-size:20px">🎂 ${escapeHtml(lead)}</p><p>${escapeHtml(body)}</p><p style="color:#666;font-size:12px">${escapeHtml(stop)}</p>`
  };
}

/**
 * 群发营销 (member broadcast): the subject and message the manager wrote, sent
 * to a segment of consented members. Every message carries a one-click
 * unsubscribe link (GDPR) in the member's own token, so a reader can opt out
 * without signing in. The body is plain text the manager typed; blank lines
 * separate paragraphs, and nothing in it is treated as markup.
 */
export function broadcastMessage({ subject = "", body = "", unsubscribeUrl = "", language = "de", restaurant = "" } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const paragraphs = String(body)
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const stop = copy.broadcastUnsub;
  const head = fill(subject, { restaurant: restaurant || "Restaurant" });
  return {
    subject: head,
    text: `${paragraphs.join("\n\n")}\n\n${stop} ${unsubscribeUrl}\n`,
    html: `${paragraphs
      .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
      .join("")}<p style="color:#666;font-size:12px">${escapeHtml(stop)} <a href="${escapeHtml(unsubscribeUrl)}">${escapeHtml(unsubscribeUrl)}</a></p>`,
  };
}

/**
 * The link a new admin gets to set their own password (shared/tenant.mjs,
 * account_tokens kind 'invite'), and the link an existing account gets to
 * reset theirs (kind 'reset'). Both carry the one-time link, and say how
 * long it lives; the token itself travels only in the link.
 */
function accountLinkMessage(copyKeys, { language = "de", restaurant = "", url = "" } = {}) {
  const copy = COPY[language] ?? COPY.de;
  const values = { restaurant: restaurant || "Restaurant", url };
  return {
    subject: fill(copy[copyKeys.subject], values),
    text: `${fill(copy[copyKeys.lead], values)}\n\n${fill(copy[copyKeys.set], values)}\n${url}\n\n${fill(copy[copyKeys.expires], values)}\n`,
    html: `<p>${escapeHtml(fill(copy[copyKeys.lead], values))}</p><p>${escapeHtml(fill(copy[copyKeys.set], values))}<br><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p><p style="color:#666">${escapeHtml(fill(copy[copyKeys.expires], values))}</p>`
  };
}

export function inviteMessage(options = {}) {
  return accountLinkMessage({ subject: "inviteSubject", lead: "inviteLead", set: "inviteSet", expires: "inviteExpires" }, options);
}

export function resetMessage(options = {}) {
  return accountLinkMessage({ subject: "resetSubject", lead: "resetLead", set: "resetSet", expires: "resetExpires" }, options);
}
