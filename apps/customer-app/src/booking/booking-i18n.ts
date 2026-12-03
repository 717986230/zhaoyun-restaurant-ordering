/**
 * The booking page's words, in the menu's three languages. `{name}` slots
 * are filled by `b`.
 */
export type BookingLanguage = "zh" | "de" | "en";

const copy = {
  zh: {
    title: "预约餐桌", loading: "正在加载…", off: "目前不接受在线预约，请直接致电餐厅。", failedLoad: "连不上餐厅，请稍后再试。", retry: "重试",
    party: "人数", guests: "{n} 位", moreGuests: "更多", largeParty: "超过 {n} 位请直接致电餐厅。", date: "日期", otherDate: "其他日期", closed: "休息", lunch: "午市", dinner: "晚市", prevMonth: "上个月", nextMonth: "下个月", signInFirst: "预约需要登录或注册；先选好人数、日期和时间，登录后会保留。", bookUntil: "可预订至 {date}", pastDay: "灰色日期不可选（已过去、超过可订期限或休息日）", goSignIn: "去登录",
    time: "时间", noTimes: "这一天没有可预约的时间。", fullDay: "这一天已经订满了，请换一天。", pickTime: "请选择时间", full: "已满", timesLoading: "正在查看空位…",
    signInTitle: "登录后预约", signInLead: "没有账户？用邮箱或手机号注册，不需要验证码。", signIn: "登录", register: "注册", loginEmail: "邮箱或手机号", password: "密码", passwordRepeat: "再输一遍密码", passwordMismatch: "两次输入的密码不一样", missRepeat: "重复密码", showPassword: "显示密码", fillPrefix: "请填写：", missContact: "手机号或邮箱", missPassword: "密码", listJoin: "、", passwordHint: "至少 8 位，别用 12345678 这类常见密码", passwordCommon: "这个密码太常见，容易被猜到，请换一个", forgotLink: "忘记密码？", forgotTitle: "用邮箱重设密码", forgotEmail: "注册时的邮箱", forgotSend: "发送验证码", forgotSent: "如果这个邮箱注册过，验证码已发出，请查收（也看看垃圾邮件）。", forgotCode: "6 位验证码", forgotPassword: "新密码（至少 8 位）", forgotSave: "保存新密码", forgotDone: "密码已重设，请用新密码登录。", forgotOff: "暂不支持邮件找回，请到前台，工作人员可以帮你重设。", forgotWrong: "验证码不对", forgotExpired: "验证码不对或已过期，请重新获取", forgotResend: "没收到？重新发送", forgotResendIn: "{n} 秒后可重新发送", forgotWait: "请求太频繁，请稍后再试", forgotFailed: "没发出去，请稍后再试", forgotBack: "返回",
    signedInAs: "已登录：{email}", signOut: "退出", account: "个人中心", signInToSee: "登录后查看。请在页面下方登录。", close: "关闭", themeLight: "浅色", themeDark: "深色", chooseTime: "请选择", showMemberCode: "显示会员码", hideMemberCode: "收起会员码", pointsShortLine: "预约一次需要 {min} 积分，你现在有 {points} 积分。", pointsHowWelcome: "到店消费结账时请服务员扫会员码，赠送 {welcome} 积分。", ruleSignup: "注册送 {n} 积分", ruleBooking: "每次预约扣 {n} 积分（取消退回）", ruleWelcome: "首次到店消费送 {n} 积分", ruleNoShow: "预约未到另扣 {n} 积分", bookingCost: "扣 {n} 积分", pointsLabel: "积分", pointsSpent: "已扣 {n} 积分，还剩 {points} 积分", pointsBack: "已退回 {n} 积分，现有 {points} 积分", signupBonusVerify: "新用户注册并验证邮箱后送 {n} 积分。", signupLimited: "今天这台设备的赠分名额已用完。明天再登录一次会自动补发，也可以到店联系前台。", signupBonusGot: "{n} 积分已到账", signupBonus: "新用户注册即送 {n} 积分。", pointsBalance: "{points} 积分", memberTitle: "会员预约", memberRule: "预约需要 {min} 积分。首次到店消费后赠送 {welcome} 积分；预约未按时到店会扣 {noShow} 积分。", pointsShort: "你现在有 {points} 积分，还差 {missing} 积分才能在线预约。", memberHow: "到店消费结账时，请服务员扫这个会员码，即赠送 {welcome} 积分（在店里用这个账户扫码点餐的，结账后自动赠送）。", memberQrAlt: "会员码", memberRefresh: "已到店领取？刷新积分", wrongLogin: "账号或密码不对", emailTaken: "这个邮箱或手机号已经注册过，请直接登录", forgot: "忘记密码？请联系餐厅重设。",
    myBookings: "我的预约", noBookings: "还没有预约", registerConsent: "注册即表示同意餐厅按下方说明使用你的邮箱和预约信息。",
    lookupTitle: "查询预约", lookupLead: "用预约号加上预约时填的手机号或邮箱，就能查看或取消预约。", lookupReference: "预约号", lookupContact: "手机号或邮箱", lookupSubmit: "查询", lookupSubmitting: "正在查询…", lookupNotFound: "没找到对应的预约，请核对预约号和手机号或邮箱。",
    seat: "选座", dining: "用餐类型", pickDining: "请选择用餐类型", pickTable: "请选择餐桌", tableSeats: "{seats} 座", tableName: "{table} 号桌", tablesLoading: "正在查看空桌…", noTables: "这个时间没有适合 {n} 位的空桌，请换个时间。", tableBooked: "已订", tableSmall: "座位不够", yourTable: "餐桌",
    details: "联系方式", name: "姓名", phone: "手机号", contact: "手机号或邮箱", contactHint: "0660 1234567 或 name@example.com", contactMissing: "请留下手机号或邮箱。", emailInvalid: "请填写有效的邮箱。", loginInvalid: "请填写有效的邮箱或手机号，例如 0660 1234567。", phoneHint: "有变动时餐厅会打给你", phoneInvalid: "请填写有效的手机号，例如 0660 1234567 或 +43 660 1234567。", phoneNotMobile: "请填写手机号，不是座机号码。", verifyTitle: "验证邮箱", verifyLead: "验证码会发到 {email}。", sendCode: "发送验证码", resend: "重新发送", resendIn: "{s} 秒后可重新发送", codeSent: "验证码已发到 {email}，10 分钟内有效。", codeLabel: "6 位验证码", verify: "验证", verified: "邮箱已验证，可以预约了。", notes: "备注（可不填）", notesHint: "例如：儿童椅、过敏、庆生",
    submit: "确认预约", needPoints: "还差 {missing} 积分才能预约", submitting: "正在预约…", staysFor: "餐桌为你保留约 {minutes} 分钟。",
    booked: "预约成功", pending: "已收到预约，餐厅确认后生效", confirmed: "已确认", cancelled: "已取消", seated: "已入座", completed: "已完成", declined: "餐厅无法接受这次预约", no_show: "未到店",
    reference: "预约号", showPass: "点按出示预约二维码", qrHint: "到店出示，服务员扫码签到", qrAlt: "预约二维码 {reference}", backToTime: "点按看时间", when: "{date} {time}", partyOf: "{n} 位", keepLink: "请保存这个链接，可以随时查看或取消预约：", copy: "复制链接", copied: "已复制", addToCalendar: "加入日历", calendarTitle: "餐桌预约",
    cancel: "取消预约", cancelConfirm: "确定要取消这次预约吗？", cancelDone: "预约已取消", cannotCancel: "现在不能在线取消了，请直接致电餐厅。",
    another: "再订一桌", myBooking: "我的预约", notFound: "找不到这个预约，链接可能不完整。",
    dialCode: "国家区号",
    errors: {
      SLOT_FULL: "这个时间刚刚订满了，请换一个时间。", SLOT_UNAVAILABLE: "这个时间不能在线预约，请换一个时间或致电餐厅。", PARTY_TOO_LARGE: "人数较多，请直接致电餐厅。",
      RESERVATIONS_OFF: "目前不接受在线预约。", TABLE_TAKEN: "这张桌刚刚被订走了，请选另一张。", TABLE_REQUIRED: "请选择餐桌。", DINING_REQUIRED: "请选择用餐类型。", TABLE_TOO_SMALL: "这张桌坐不下这么多人，请选大一点的。",
      SIGN_IN_REQUIRED: "请先登录再预约。", NO_SHOW_BLOCKED: "你之前有预约没有到店，目前不能在线预约，请直接致电餐厅。", DAY_LIMIT: "同一天最多预约 {limit} 次。", TOO_MANY_BOOKINGS: "你已经有 {limit} 个未到的预约，取消一个才能再订。", INVALID: "请检查填写的内容：{message}", RATE: "操作太频繁，请稍后再试。", OFFLINE: "网络连不上，预约没有发出去。", EMAIL_UNVERIFIED: "请先验证邮箱。", BAD_PHONE: "请填写有效的手机号，例如 0660 1234567 或 +43 660 1234567。", NOT_MOBILE: "请填写手机号，不是座机号码。", WRONG_CODE: "验证码不对，还可以再试 {left} 次。", CODE_EXPIRED: "验证码已失效，请重新发送。", CODE_TOO_SOON: "请等 {s} 秒再重新发送。", TOO_MANY_CODES: "发送次数太多，请一小时后再试。", MAIL_FAILED: "邮件没发出去，请稍后再试，或直接致电餐厅。", CONTACT_REQUIRED: "请留下手机号或邮箱。", BAD_LOGIN: "请填写有效的邮箱或手机号。", NOT_ENOUGH_POINTS: "预约需要 {min} 积分，你现在有 {points} 积分。"
    }
  },
  de: {
    title: "Tisch reservieren", loading: "Wird geladen …", off: "Online-Reservierungen sind derzeit nicht möglich – bitte rufen Sie uns an.", failedLoad: "Keine Verbindung zum Restaurant – bitte später noch einmal.", retry: "Erneut versuchen",
    party: "Personen", guests: "{n} Pers.", moreGuests: "Mehr", largeParty: "Ab {n} Personen bitte telefonisch reservieren.", date: "Datum", otherDate: "Anderes Datum", closed: "Ruhetag", lunch: "Mittag", dinner: "Abend", prevMonth: "Voriger Monat", nextMonth: "Nächster Monat", signInFirst: "Zum Reservieren bitte anmelden oder registrieren. Ihre Auswahl bleibt erhalten.", bookUntil: "Buchbar bis {date}", pastDay: "Ausgegraute Tage sind nicht wählbar (vergangen, zu weit voraus oder Ruhetag)", goSignIn: "Zur Anmeldung",
    time: "Uhrzeit", noTimes: "An diesem Tag gibt es keine Reservierungszeiten.", fullDay: "Dieser Tag ist ausgebucht – bitte einen anderen wählen.", pickTime: "Bitte eine Uhrzeit wählen", full: "ausgebucht", timesLoading: "Freie Tische werden gesucht …",
    signInTitle: "Zum Reservieren anmelden", signInLead: "Noch kein Konto? Mit E-Mail oder Handynummer registrieren – ohne Code.", signIn: "Anmelden", register: "Registrieren", loginEmail: "E-Mail oder Handynummer", password: "Passwort", passwordRepeat: "Passwort wiederholen", passwordMismatch: "Die Passwörter stimmen nicht überein", missRepeat: "Passwort wiederholen", showPassword: "Passwort anzeigen", fillPrefix: "Bitte ausfüllen: ", missContact: "Handynummer oder E-Mail", missPassword: "Passwort", listJoin: ", ", passwordHint: "Mindestens 8 Zeichen, nicht 12345678 & Co.", passwordCommon: "Dieses Passwort ist zu verbreitet – bitte ein anderes wählen", forgotLink: "Passwort vergessen?", forgotTitle: "Passwort per E-Mail zurücksetzen", forgotEmail: "E-Mail der Anmeldung", forgotSend: "Code senden", forgotSent: "Wenn die Adresse registriert ist, ist der Code unterwegs – bitte auch den Spam-Ordner prüfen.", forgotCode: "6-stelliger Code", forgotPassword: "Neues Passwort (mind. 8 Zeichen)", forgotSave: "Neues Passwort speichern", forgotDone: "Passwort zurückgesetzt – bitte mit dem neuen anmelden.", forgotOff: "Zurücksetzen per E-Mail ist noch nicht möglich – das Personal hilft an der Kasse.", forgotWrong: "Falscher Code", forgotExpired: "Der Code ist falsch oder abgelaufen – bitte einen neuen anfordern", forgotResend: "Nichts erhalten? Erneut senden", forgotResendIn: "Erneut senden in {n} s", forgotWait: "Zu viele Anfragen – bitte später noch einmal", forgotFailed: "Hat nicht geklappt – bitte später noch einmal", forgotBack: "Zurück",
    signedInAs: "Angemeldet: {email}", signOut: "Abmelden", account: "Mein Konto", signInToSee: "Bitte unten auf der Seite anmelden.", close: "Schließen", themeLight: "Hell", themeDark: "Dunkel", chooseTime: "Wählen", showMemberCode: "Mitgliedscode zeigen", hideMemberCode: "Mitgliedscode ausblenden", pointsShortLine: "Eine Reservierung braucht {min} Punkte, Sie haben {points}.", pointsHowWelcome: "Zeigen Sie beim Bezahlen im Restaurant Ihren Mitgliedscode – dafür gibt es {welcome} Punkte.", ruleSignup: "{n} Punkte für die Registrierung", ruleBooking: "{n} Punkte pro Reservierung (zurück bei Storno)", ruleWelcome: "{n} Punkte für den ersten Besuch", ruleNoShow: "{n} Punkte mehr bei Nichterscheinen", bookingCost: "{n} Punkte", pointsLabel: "Punkte", pointsSpent: "{n} Punkte abgezogen, {points} übrig", pointsBack: "{n} Punkte zurück, jetzt {points}", signupBonusVerify: "Neu hier? Registrieren, E-Mail bestätigen – und {n} Punkte geschenkt bekommen.", signupLimited: "Für dieses Gerät sind die Willkommenspunkte heute vergeben. Morgen beim Anmelden kommen sie automatisch – oder fragen Sie an der Theke.", signupBonusGot: "{n} Punkte sind gutgeschrieben", signupBonus: "Neu hier? Registrieren und {n} Punkte geschenkt bekommen.", pointsBalance: "{points} Punkte", memberTitle: "Reservieren für Mitglieder", memberRule: "Zum Reservieren brauchen Sie {min} Punkte. Nach Ihrem ersten Besuch schenken wir Ihnen {welcome} Punkte; eine nicht wahrgenommene Reservierung kostet {noShow} Punkte.", pointsShort: "Sie haben {points} Punkte – es fehlen noch {missing}, um online zu reservieren.", memberHow: "Zeigen Sie beim Bezahlen im Restaurant diesen Mitgliedscode – wir scannen ihn und schenken Ihnen {welcome} Punkte (bestellen Sie vor Ort mit diesem Konto, kommen sie nach dem Bezahlen von selbst).", memberQrAlt: "Mitgliedscode", memberRefresh: "Schon da gewesen? Punkte aktualisieren", wrongLogin: "Konto oder Passwort falsch", emailTaken: "Diese E-Mail oder Nummer ist schon registriert – bitte anmelden", forgot: "Passwort vergessen? Das Restaurant setzt es neu.",
    myBookings: "Meine Reservierungen", noBookings: "Noch keine Reservierungen", registerConsent: "Mit der Registrierung stimmst du zu, dass das Restaurant E-Mail und Reservierungen wie unten beschrieben verwendet.",
    lookupTitle: "Reservierung suchen", lookupLead: "Mit der Reservierungsnummer und der Handynummer oder E-Mail aus der Reservierung ansehen oder stornieren.", lookupReference: "Reservierungsnummer", lookupContact: "Handynummer oder E-Mail", lookupSubmit: "Suchen", lookupSubmitting: "Wird gesucht …", lookupNotFound: "Keine passende Reservierung gefunden – bitte Nummer und Handynummer oder E-Mail prüfen.",
    seat: "Tisch wählen", dining: "Art des Besuchs", pickDining: "Bitte die Art des Besuchs wählen", pickTable: "Bitte einen Tisch wählen", tableSeats: "{seats} Plätze", tableName: "Tisch {table}", tablesLoading: "Freie Tische werden gesucht …", noTables: "Zu dieser Zeit ist kein Tisch für {n} Personen frei – bitte eine andere Uhrzeit wählen.", tableBooked: "Reserviert", tableSmall: "Zu klein", yourTable: "Tisch",
    details: "Kontakt", name: "Name", phone: "Handynummer", contact: "Handynummer oder E-Mail", contactHint: "0660 1234567 oder name@example.com", contactMissing: "Bitte Handynummer oder E-Mail angeben.", emailInvalid: "Bitte eine gültige E-Mail angeben.", loginInvalid: "Bitte eine gültige E-Mail oder Handynummer angeben, z. B. 0660 1234567.", phoneHint: "Für Rückfragen des Restaurants", phoneInvalid: "Bitte eine gültige Handynummer angeben, z. B. 0660 1234567 oder +43 660 1234567.", phoneNotMobile: "Bitte eine Handynummer angeben, keine Festnetznummer.", verifyTitle: "E-Mail bestätigen", verifyLead: "Wir senden einen Code an {email}.", sendCode: "Code senden", resend: "Erneut senden", resendIn: "Erneut senden in {s} s", codeSent: "Code an {email} gesendet, 10 Minuten gültig.", codeLabel: "6-stelliger Code", verify: "Bestätigen", verified: "E-Mail bestätigt – Sie können jetzt reservieren.", notes: "Anmerkung (optional)", notesHint: "z. B. Kinderstuhl, Allergien, Geburtstag",
    submit: "Verbindlich reservieren", needPoints: "Noch {missing} Punkte bis zur Reservierung", submitting: "Wird reserviert …", staysFor: "Der Tisch ist für etwa {minutes} Minuten für Sie reserviert.",
    booked: "Reserviert", pending: "Anfrage erhalten – gilt, sobald das Restaurant bestätigt", confirmed: "Bestätigt", cancelled: "Storniert", seated: "Am Tisch", completed: "Abgeschlossen", declined: "Das Restaurant kann diese Reservierung leider nicht annehmen", no_show: "Nicht erschienen",
    reference: "Reservierungsnummer", showPass: "Antippen: QR-Code zeigen", qrHint: "Beim Eintreffen zeigen – wir scannen ihn ein", qrAlt: "QR-Code der Reservierung {reference}", backToTime: "Antippen: Uhrzeit zeigen", when: "{date}, {time} Uhr", partyOf: "{n} Personen", keepLink: "Bitte diesen Link aufheben – damit können Sie die Reservierung jederzeit ansehen oder stornieren:", copy: "Link kopieren", copied: "Kopiert", addToCalendar: "Zum Kalender", calendarTitle: "Tischreservierung",
    cancel: "Reservierung stornieren", cancelConfirm: "Diese Reservierung wirklich stornieren?", cancelDone: "Die Reservierung ist storniert", cannotCancel: "Online nicht mehr stornierbar – bitte rufen Sie uns an.",
    another: "Noch einen Tisch reservieren", myBooking: "Meine Reservierung", notFound: "Reservierung nicht gefunden – ist der Link vollständig?",
    dialCode: "Vorwahl",
    errors: {
      SLOT_FULL: "Diese Uhrzeit ist gerade ausgebucht – bitte eine andere wählen.", SLOT_UNAVAILABLE: "Diese Uhrzeit ist online nicht buchbar – bitte eine andere wählen oder anrufen.", PARTY_TOO_LARGE: "Für größere Gruppen bitte anrufen.",
      RESERVATIONS_OFF: "Online-Reservierungen sind derzeit nicht möglich.", TABLE_TAKEN: "Dieser Tisch wurde gerade reserviert – bitte einen anderen wählen.", TABLE_REQUIRED: "Bitte einen Tisch wählen.", DINING_REQUIRED: "Bitte die Art des Besuchs wählen.", TABLE_TOO_SMALL: "An diesem Tisch ist nicht genug Platz – bitte einen größeren wählen.",
      SIGN_IN_REQUIRED: "Bitte zuerst anmelden.", NO_SHOW_BLOCKED: "Nach nicht wahrgenommenen Reservierungen ist online derzeit keine Reservierung möglich – bitte rufen Sie uns an.", DAY_LIMIT: "Höchstens {limit} Reservierung(en) pro Tag.", TOO_MANY_BOOKINGS: "Sie haben schon {limit} offene Reservierungen – bitte zuerst eine stornieren.", INVALID: "Bitte die Angaben prüfen: {message}", RATE: "Zu viele Versuche – bitte kurz warten.", OFFLINE: "Keine Verbindung – die Reservierung wurde nicht gesendet.", EMAIL_UNVERIFIED: "Bitte zuerst Ihre E-Mail bestätigen.", BAD_PHONE: "Bitte eine gültige Handynummer angeben, z. B. 0660 1234567 oder +43 660 1234567.", NOT_MOBILE: "Bitte eine Handynummer angeben, keine Festnetznummer.", WRONG_CODE: "Der Code stimmt nicht – noch {left} Versuch(e).", CODE_EXPIRED: "Der Code ist abgelaufen – bitte einen neuen anfordern.", CODE_TOO_SOON: "Bitte {s} Sekunden warten, dann erneut senden.", TOO_MANY_CODES: "Zu viele Codes – bitte in einer Stunde erneut versuchen.", MAIL_FAILED: "Die E-Mail konnte nicht gesendet werden – bitte später erneut versuchen oder anrufen.", CONTACT_REQUIRED: "Bitte Handynummer oder E-Mail angeben.", BAD_LOGIN: "Bitte eine gültige E-Mail oder Handynummer angeben.", NOT_ENOUGH_POINTS: "Zum Reservieren brauchen Sie {min} Punkte, Sie haben {points}."
    }
  },
  en: {
    title: "Book a table", loading: "Loading…", off: "Online booking is not available right now – please call us.", failedLoad: "Cannot reach the restaurant – please try again later.", retry: "Try again",
    party: "Guests", guests: "{n}", moreGuests: "More", largeParty: "For more than {n} guests, please call us.", date: "Date", otherDate: "Another date", closed: "Closed", lunch: "Lunch", dinner: "Dinner", prevMonth: "Previous month", nextMonth: "Next month", signInFirst: "Booking needs an account: pick your party, day and time first, your choice is kept when you sign in.", bookUntil: "Bookable until {date}", pastDay: "Greyed-out days cannot be picked (past, too far ahead, or closed)", goSignIn: "Go to sign in",
    time: "Time", noTimes: "No booking times on this day.", fullDay: "This day is fully booked – please pick another.", pickTime: "Please pick a time", full: "full", timesLoading: "Checking free tables…",
    signInTitle: "Sign in to book", signInLead: "No account yet? Register with an email or a mobile number – no code needed.", signIn: "Sign in", register: "Register", loginEmail: "Email or mobile number", password: "Password", passwordRepeat: "Repeat password", passwordMismatch: "The two passwords do not match", missRepeat: "repeat password", showPassword: "Show password", fillPrefix: "Please fill in: ", missContact: "mobile number or email", missPassword: "password", listJoin: ", ", passwordHint: "At least 8 characters, not 12345678 and the like", passwordCommon: "That password is too common – please pick another", forgotLink: "Forgot your password?", forgotTitle: "Reset your password by email", forgotEmail: "The email you signed up with", forgotSend: "Send code", forgotSent: "If that address is registered, a code is on its way – check spam too.", forgotCode: "6-digit code", forgotPassword: "New password (8+ characters)", forgotSave: "Save new password", forgotDone: "Password reset – please sign in with the new one.", forgotOff: "Reset by email is not available yet – the staff can help at the counter.", forgotWrong: "Wrong code", forgotExpired: "The code is wrong or has expired – please ask for a new one", forgotResend: "Nothing yet? Send again", forgotResendIn: "Send again in {n} s", forgotWait: "Too many requests – please try again later", forgotFailed: "That did not work – please try again later", forgotBack: "Back",
    signedInAs: "Signed in: {email}", signOut: "Sign out", account: "My account", signInToSee: "Please sign in further down the page.", close: "Close", themeLight: "Light", themeDark: "Dark", chooseTime: "Pick", showMemberCode: "Show member code", hideMemberCode: "Hide member code", pointsShortLine: "A booking takes {min} points; you have {points}.", pointsHowWelcome: "Show your member code when you pay at the restaurant for {welcome} points.", ruleSignup: "{n} points for signing up", ruleBooking: "{n} points per booking (back if cancelled)", ruleWelcome: "{n} points for your first visit", ruleNoShow: "{n} more points if you miss a booking", bookingCost: "{n} points", pointsLabel: "Points", pointsSpent: "{n} points taken, {points} left", pointsBack: "{n} points back, {points} now", signupBonusVerify: "New here? Sign up and confirm your email for {n} points on us.", signupLimited: "This device has used up today's welcome points. They arrive automatically the next time you sign in tomorrow – or ask at the counter.", signupBonusGot: "{n} points are yours", signupBonus: "New here? Sign up for {n} points on us.", pointsBalance: "{points} points", memberTitle: "Booking for members", memberRule: "Booking takes {min} points. Your first visit brings {welcome} points; a booking not kept costs {noShow} points.", pointsShort: "You have {points} points – {missing} more to book online.", memberHow: "When you pay at the restaurant, show this member code: we scan it and give you {welcome} points (order at the table with this account and they come by themselves once paid).", memberQrAlt: "Member code", memberRefresh: "Been in already? Refresh your points", wrongLogin: "Wrong account or password", emailTaken: "This email or number is registered already – please sign in", forgot: "Forgot your password? The restaurant can set a new one.",
    myBookings: "My bookings", noBookings: "No bookings yet", registerConsent: "By registering you agree to the restaurant using your email and bookings as described below.",
    lookupTitle: "Find a booking", lookupLead: "Use your booking number and the mobile number or email you booked with to view or cancel it.", lookupReference: "Booking number", lookupContact: "Mobile number or email", lookupSubmit: "Find", lookupSubmitting: "Looking…", lookupNotFound: "No matching booking found – please check the number and the mobile number or email.",
    seat: "Pick your table", dining: "Dining", pickDining: "Please choose what you are booking for", pickTable: "Please pick a table", tableSeats: "{seats} seats", tableName: "Table {table}", tablesLoading: "Checking free tables…", noTables: "No table for {n} is free at this time – please pick another time.", tableBooked: "Booked", tableSmall: "Too small", yourTable: "Table",
    details: "Your details", name: "Name", phone: "Mobile number", contact: "Mobile number or email", contactHint: "0660 1234567 or name@example.com", contactMissing: "Please leave a mobile number or an email.", emailInvalid: "Please enter a valid email.", loginInvalid: "Please enter a valid email or mobile number, e.g. 0660 1234567.", phoneHint: "In case the restaurant needs to reach you", phoneInvalid: "Please enter a valid mobile number, e.g. 0660 1234567 or +43 660 1234567.", phoneNotMobile: "Please enter a mobile number, not a landline.", verifyTitle: "Confirm your email", verifyLead: "We will send a code to {email}.", sendCode: "Send code", resend: "Send again", resendIn: "Send again in {s}s", codeSent: "Code sent to {email}, valid for 10 minutes.", codeLabel: "6-digit code", verify: "Confirm", verified: "Email confirmed – you can book now.", notes: "Note (optional)", notesHint: "e.g. high chair, allergies, birthday",
    submit: "Book now", needPoints: "{missing} more points to book", submitting: "Booking…", staysFor: "Your table is held for about {minutes} minutes.",
    booked: "Booked", pending: "Request received – it stands once the restaurant confirms", confirmed: "Confirmed", cancelled: "Cancelled", seated: "Seated", completed: "Completed", declined: "The restaurant cannot take this booking", no_show: "No-show",
    reference: "Booking number", showPass: "Tap to show your QR code", qrHint: "Show it when you arrive – we scan it to check you in", qrAlt: "Booking QR code {reference}", backToTime: "Tap for the time", when: "{date} at {time}", partyOf: "{n} guests", keepLink: "Keep this link to see or cancel your booking at any time:", copy: "Copy link", copied: "Copied", addToCalendar: "Add to calendar", calendarTitle: "Table reservation",
    cancel: "Cancel booking", cancelConfirm: "Cancel this booking?", cancelDone: "Your booking is cancelled", cannotCancel: "It can no longer be cancelled online – please call us.",
    another: "Book another table", myBooking: "My booking", notFound: "Booking not found – is the link complete?",
    dialCode: "Country code",
    errors: {
      SLOT_FULL: "That time has just filled up – please pick another.", SLOT_UNAVAILABLE: "That time cannot be booked online – please pick another or call us.", PARTY_TOO_LARGE: "For larger groups, please call us.",
      RESERVATIONS_OFF: "Online booking is not available right now.", TABLE_TAKEN: "That table has just been booked – please pick another.", TABLE_REQUIRED: "Please pick a table.", DINING_REQUIRED: "Please choose what you are booking for.", TABLE_TOO_SMALL: "That table is too small for your party – please pick a larger one.",
      SIGN_IN_REQUIRED: "Please sign in first.", NO_SHOW_BLOCKED: "After missed bookings, online booking is not available for now – please call us.", DAY_LIMIT: "At most {limit} booking(s) per day.", TOO_MANY_BOOKINGS: "You already have {limit} upcoming bookings – cancel one to book another.", INVALID: "Please check your details: {message}", RATE: "Too many attempts – please wait a moment.", OFFLINE: "No connection – the booking was not sent.", EMAIL_UNVERIFIED: "Please confirm your email first.", BAD_PHONE: "Please enter a valid mobile number, e.g. 0660 1234567 or +43 660 1234567.", NOT_MOBILE: "Please enter a mobile number, not a landline.", WRONG_CODE: "Wrong code – {left} more tries.", CODE_EXPIRED: "The code has expired – please ask for a new one.", CODE_TOO_SOON: "Please wait {s} seconds before sending again.", TOO_MANY_CODES: "Too many codes – please try again in an hour.", MAIL_FAILED: "The email could not be sent – please try again later or call us.", CONTACT_REQUIRED: "Please leave a mobile number or an email.", BAD_LOGIN: "Please enter a valid email or mobile number.", NOT_ENOUGH_POINTS: "Booking takes {min} points; you have {points}."
    }
  }
} as const;

type Copy = typeof copy.zh;
export type BookingKey = Exclude<keyof Copy, "errors">;
export type BookingErrorKey = keyof Copy["errors"];

function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

export function b(language: BookingLanguage, key: BookingKey, values: Record<string, string | number> = {}): string {
  return fill(copy[language][key], values);
}

export function bookingError(language: BookingLanguage, key: BookingErrorKey, values: Record<string, string | number> = {}): string {
  return fill(copy[language].errors[key], values);
}

const LOCALES: Record<BookingLanguage, string> = { zh: "zh-CN", de: "de-AT", en: "en-GB" };

/** "Sa., 3. Okt." — a calendar day in the guest's language, read as the restaurant's day. */
export function formatDay(language: BookingLanguage, date: string, options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }): string {
  return new Intl.DateTimeFormat(LOCALES[language], { ...options, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
}

/** "Oktober 2026" — the heading over a month of the calendar, in the guest's language. */
export function formatMonth(language: BookingLanguage, yearMonth: string): string {
  return new Intl.DateTimeFormat(LOCALES[language], { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${yearMonth}-01T12:00:00Z`));
}

/** The seven weekday initials, Monday first, for the calendar's header row. */
export function weekdayInitials(language: BookingLanguage): string[] {
  const format = new Intl.DateTimeFormat(LOCALES[language], { weekday: "narrow", timeZone: "UTC" });
  // 2024-01-01 is a Monday; the week runs Mon–Sun, as the day grid does.
  return Array.from({ length: 7 }, (_, index) => format.format(new Date(Date.UTC(2024, 0, 1 + index, 12))));
}

const LANGUAGE_KEY = "zy_booking_language";
/** The menu's own saved state (app/model.ts): the language a guest picked there. */
const MENU_STATE_KEY = "zy_customer_state_v5";

function menuLanguage(): string | null {
  try {
    const state = JSON.parse(localStorage.getItem(MENU_STATE_KEY) ?? "null") as { language?: unknown; languageChosen?: unknown } | null;
    return state?.languageChosen && typeof state.language === "string" ? state.language : null;
  } catch {
    return null;
  }
}

/**
 * One language for the menu and the booking page: `?lang=` (the menu's link
 * here), else what the guest picked on the menu or here, else the phone's
 * language, else German.
 */
export function initialLanguage(): BookingLanguage {
  const pick = (value: string | null | undefined): BookingLanguage | null => {
    const code = String(value ?? "").slice(0, 2).toLowerCase();
    return code === "zh" || code === "de" || code === "en" ? code : null;
  };
  let stored: string | null = null;
  try { stored = localStorage.getItem(LANGUAGE_KEY); } catch { /* Private tab. */ }
  return pick(new URLSearchParams(location.search).get("lang")) ?? pick(menuLanguage()) ?? pick(stored) ?? pick(navigator.language) ?? "de";
}

/** Kept here and on the menu, so the menu opens in the language picked here. */
export function rememberLanguage(language: BookingLanguage): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, language);
    const state = JSON.parse(localStorage.getItem(MENU_STATE_KEY) ?? "null") as Record<string, unknown> | null;
    if (state && typeof state === "object") localStorage.setItem(MENU_STATE_KEY, JSON.stringify({ ...state, language, languageChosen: true }));
  } catch { /* Private tab: this visit only. */ }
}
