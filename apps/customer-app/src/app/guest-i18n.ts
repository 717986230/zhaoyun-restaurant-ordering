import type { ApiOrder, BalanceReason, GuestOrderRefusal, PointsKind, PointsReason } from "@zhaoyun/contracts";
import type { MemberTierTheme } from "@zhaoyun/domain";
import type { Language } from "./i18n";

/**
 * The words of the guest's own side of the menu: their account, favourites,
 * cart, orders and points. Kept apart from the menu's own copy (i18n.ts) so
 * each file stays about one thing; `{name}` slots are filled by `g`.
 */
const copy = {
  zh: {
    account: "我的账户", signIn: "登录", register: "注册", signOut: "退出登录", email: "邮箱", phone: "手机号", phoneEither: "手机号（或邮箱）", emailEither: "邮箱（或手机号）", login: "邮箱或手机号", password: "密码", showPassword: "显示密码", hidePassword: "隐藏密码", memberNumbered: "会员 {n}", fillPrefix: "请填写：", missContact: "手机号或邮箱", missPassword: "密码", missRepeat: "重复密码", listJoin: "、", passwordRepeat: "再输一次密码",
    name: "称呼（可不填）", passwordHint: "至少 8 位，别用 12345678 这类常见密码", passwordMismatch: "两次输入的密码不一样", wrongLogin: "账号或密码不对", emailTaken: "这个邮箱或手机号已经注册过，请直接登录",
    signupBonusHintVerify: "新用户注册并验证邮箱后送 {n} 积分", signupBonusLater: "{n} 积分已到账", signupLimited: "今天这台设备的赠分名额已用完。明天再登录一次会自动补发，也可以到店联系前台。", signupBonusVerified: "邮箱已验证，{n} 积分已到账", acctVerifyTitle: "验证邮箱", acctVerifyLead: "验证 {email} 后领取注册积分", acctCodeSent: "验证码已发到 {email}，请填写", acctCode: "6 位验证码", acctVerify: "验证", acctSend: "发送验证码", acctResend: "重新发送", acctResendIn: "{s} 秒后可重发", acctVerifyFailed: "验证码不对或已过期，请重新获取", acctVerifyOff: "餐厅暂时无法发送邮件，请稍后再试", signupBonusHint: "新用户注册即送 {n} 积分", signupBonusGot: "注册成功，已赠送 {n} 积分", loginInvalid: "请填写有效的邮箱或手机号", emailInvalid: "请填写有效的邮箱地址（例如 name@example.com）", phoneInvalid: "请填写有效的手机号", phoneNotMobile: "请填写手机号，不是座机号码", contactRequired: "请至少填写手机号或邮箱中的一项",  dialCode: "国家区号",
    passwordTooShort: "密码至少需要 {n} 位", passwordCommon: "这个密码太常见，容易被猜到，请换一个", forgotLink: "忘记密码？", forgotTitle: "用邮箱重设密码", forgotEmail: "注册时的邮箱", forgotSend: "发送验证码", forgotSent: "如果这个邮箱注册过，验证码已发出，请查收（也看看垃圾邮件）。", forgotCode: "6 位验证码", forgotPassword: "新密码（至少 8 位）", forgotSave: "保存新密码", forgotDone: "密码已重设，请用新密码登录。", forgotOff: "暂不支持邮件找回，请到前台，工作人员可以帮你重设。", forgotWrong: "验证码不对", forgotExpired: "验证码不对或已过期，请重新获取", forgotResend: "没收到？重新发送", forgotResendIn: "{n} 秒后可重新发送", forgotWait: "请求太频繁，请稍后再试", forgotFailed: "没发出去，请稍后再试", forgotBack: "返回", 
    tooManyTries: "操作太频繁，请稍后再试", accountFailed: "没有成功，请检查填写的内容再试一次",
    tableNotOpenYet: "这桌还没开台：可以先选好菜，请服务员开台后再下单",
    tableReserved: "这桌 {time} 已被预约，暂不能下单；本人到店请用预约账号扫桌码签到，或请服务员帮忙",
    tableCheckedIn: "已为你签到入座，欢迎光临，可以开始点餐啦",
    reviewTitle: "吃得满意吗？", reviewBody: "花半分钟在 Google 上给我们打个分，对小店帮助很大。", reviewGo: "去评价", reviewLater: "以后再说",
    suggestDrinks: "来点喝的？",
    accountsOff: "餐厅暂未开放顾客注册",  welcome: "你好，{name}",
    points: "积分", pointsLead: "每消费 €{e} 得 {n} 积分，结账后到账", pointsLeadOne: "每消费 €{e} 得 {n} 积分，结账后到账", rewards: "积分兑换", redeem: "兑换", notEnoughPoints: "积分不够", rewardAdded: "已加入购物车：{name}（{points} 积分）",
    pointsHistory: "积分记录", reasonEarn: "消费获得", reasonReverse: "退款扣回", reasonRedeem: "兑换", reasonRefund: "取消退回", reasonAdjust: "餐厅调整", reasonWelcome: "首次到店赠送", reasonNoShow: "预约未到扣除", reasonNoShowBack: "预约未到退回", reasonSignup: "注册赠送", reasonBooking: "预约", reasonBookingBack: "取消预约退回",
    myTier: "会员等级", memberPriceOff: "会员价 {percent}% off",
    tierLevelLabel: "Lv{n}", 
    soundOn: "入场音效：开", soundOff: "入场音效：关",
    showMemberCode: "出示会员码", hideMemberCode: "收起会员码", memberQrAlt: "会员二维码", preferences: "偏好与账户设置",
    memberCodeFailed: "刷新会员码失败，请检查网络", memberCodeRetry: "重试", memberCodeLoading: "正在刷新会员码…",
    myBirthday: "我的生日", birthMonth: "月", birthDay: "日", birthdaySave: "保存", birthdayClear: "清除", birthdaySaved: "生日已保存", birthdayCleared: "生日已清除", birthdayEmailNote: "生日当天会给你发一封祝福邮件，清除生日即可停止。",
    leaveTable: "换桌 / 清除当前桌号", tableCleared: "已清除当前桌号",
    birthdayHint: "填写生日（月/日，不含年份），生日月享会员价 {percent}% off", birthdayMonthNote: "🎂 生日月快乐！本月享会员价 {percent}% off",
    myBalance: "我的余额", topUpHistory: "储值记录", topUpAtCounter: "充值请到店内收银台（现金 / 刷卡）", noTopUps: "还没有储值记录", balTopup: "充值", balBonus: "赠送", balSpend: "消费", balRefund: "退回", balAdjust: "餐厅调整", balReverse: "充值撤销",
    myOrders: "我的订单", noOrders: "还没有订单", favorites: "我的收藏", favorite: "收藏", unfavorite: "取消收藏", favoritesPage: "♥ 收藏", signInToFavorite: "登录后可以收藏菜品",
    profile: "账户设置", currentPassword: "当前密码", newPassword: "新密码（不改就留空）", save: "保存", saved: "已保存", deleteAccount: "删除账户", deleteConfirm: "删除后积分和收藏都会清除，不能恢复。请输入密码确认。", deleted: "账户已删除", callButton: "呼叫服务员", callPill: "呼叫", bookTable: "预约餐桌", callTitle: "呼叫服务员 · {table} 桌", callWaiter: "请服务员过来", callPay: "买单", callWater: "加水", callUtensils: "餐具", callNapkin: "纸巾", callTakeaway: "打包盒", callClear: "收台",
    callSent: "已通知服务员，请稍候", callRepeated: "服务员已经收到，马上就来", callFailed: "没有发出去，请直接示意服务员", downloadData: "下载我的数据", dataDownloaded: "已下载你的数据",
    marketingTitle: "活动邮件", marketingHint: "会收到会员优惠和活动邮件，随时可以退订", marketingLabel: "接收活动邮件", marketingSaved: "偏好已保存",
    privacy: "隐私说明", registerConsent: "注册即表示你已阅读{privacy}。",
    privacyBody: "{restaurant}只为你的账户保存这些：邮箱、称呼、密码（加密保存，任何人都看不到原文）、收藏的菜、积分记录、用账户下的订单。用途只有登录、外带取餐、积分和收藏，不发广告，不交给第三方。你可以随时在「账户设置」里下载全部数据，或删除账户。删除后，邮箱、称呼、密码、积分和收藏立即清除；订单和收据按奥地利税法保存 7 年，但不再和你关联。有其他问题请直接问店员。",
    forgot: "忘记密码？请到前台，工作人员可以帮你重设。",
    fewLeft: "今天仅剩 {n} 份",
    modRequired: "必选", modMax: "最多 {n} 项", modComplete: "请先选好「{name}」",
    cart: "购物车", addToCart: "加入购物车", added: "已加入：{name}", cartEmpty: "购物车是空的", total: "合计", note: "备注", notePlaceholder: "例如：少辣、不要香菜", lineNote: "备注", lineNotePlaceholder: "这道菜的特殊要求，如：少盐", placeOrder: "下单", placing: "正在下单…",
    dineIn: "堂食 · {table} 桌", pickup: "外带自取", channel: "用餐方式", noTable: "请扫描桌上的二维码再下单", pickupNeedsAccount: "外带自取需要先登录", orderNeedsAccount: "下单前请先登录或注册，购物车会保留", payInStore: "到店 / 餐后付款",
    limits: "每单最多 {items} 份、{amount}", reward: "积分兑换", rewardCost: "{points} 积分", pointsNeeded: "需要 {points} 积分",
    orderPlaced: "下单成功，已送到后厨", awaitingToast: "已提交，等店员确认", awaitingStatus: "等店员确认，还没送厨房", awaitingDish: "{dish} 点了 {qty} 份，同一道菜超过 {limit} 份需要店员确认", awaitingTable: "这桌点得比较多（合计 {total}，超过 {max}），需要店员确认", rejectedStatus: "店员没有同意这单，没有送厨房", rejectedHint: "请叫服务员", orderNo: "订单 {no}", pickupNo: "取餐号", table: "桌号", closedNow: "现在不接受线上点餐",
    statusNew: "已送厨", statusPreparing: "制作中", statusReady: "可取餐 / 上菜", statusCompleted: "已完成", statusCancelled: "已取消", paid: "已结账",
    refused: {
      ORDERING_OFF: "餐厅暂未开放线上点餐，请呼叫服务员", ORDERING_CLOSED: "现在不接受线上点餐", TABLE_NOT_OPEN: "这桌还没开台，请先请服务员开台",
     TABLE_RESERVED: "这桌已被预约，暂时不能下单，请联系服务员",
      TABLE_LOCKED: "这桌正在结账，暂时不能下单", TOO_SOON: "刚刚下过单，请 {seconds} 秒后再试", ORDER_TOO_LARGE: "这单超过了线上点餐的上限，请分开下单或请服务员帮忙",
      SIGN_IN_REQUIRED: "请先登录", TOO_MANY_PICKUPS: "你还有没取的外带订单，请先取餐", NOT_ENOUGH_POINTS: "积分不够兑换这道菜", PAYMENT_UNAVAILABLE: "暂不支持线上付款，请到店付款", BAD_CHANNEL: "请选择堂食或外带",
      SOLD_OUT: "{dish}今天只剩 {left} 份了，请改一下数量或换一道菜"
    } as Record<GuestOrderRefusal, string>,
    failed: "没能下单：{message}", offline: "网络连不上，订单没有发出去，请稍后再试"
  },
  de: {
    account: "Mein Konto", signIn: "Anmelden", register: "Registrieren", signOut: "Abmelden", email: "E-Mail", phone: "Handynummer", phoneEither: "Handynummer (oder E-Mail)", emailEither: "E-Mail (oder Handynummer)", login: "E-Mail oder Handynummer", password: "Passwort", showPassword: "Passwort anzeigen", hidePassword: "Passwort verbergen", memberNumbered: "Mitglied {n}", fillPrefix: "Bitte ausfüllen: ", missContact: "Handynummer oder E-Mail", missPassword: "Passwort", missRepeat: "Passwort wiederholen", listJoin: ", ", passwordRepeat: "Passwort wiederholen",
    name: "Name (optional)", passwordHint: "Mindestens 8 Zeichen, nicht 12345678 & Co.", passwordMismatch: "Die Passwörter stimmen nicht überein", wrongLogin: "Konto oder Passwort falsch", emailTaken: "Diese E-Mail oder Nummer ist schon registriert – bitte anmelden",
    signupBonusHintVerify: "Neu hier? Registrieren, E-Mail bestätigen und {n} Punkte geschenkt bekommen", signupBonusLater: "{n} Punkte sind gutgeschrieben", signupLimited: "Für dieses Gerät sind die Willkommenspunkte heute vergeben. Morgen beim Anmelden kommen sie automatisch – oder fragen Sie an der Theke.", signupBonusVerified: "E-Mail bestätigt – {n} Punkte sind gutgeschrieben", acctVerifyTitle: "E-Mail bestätigen", acctVerifyLead: "Bestätigen Sie {email} für Ihre Anmeldepunkte", acctCodeSent: "Code an {email} gesendet – bitte eingeben", acctCode: "6-stelliger Code", acctVerify: "Bestätigen", acctSend: "Code senden", acctResend: "Erneut senden", acctResendIn: "Erneut senden in {s} s", acctVerifyFailed: "Code falsch oder abgelaufen – bitte neuen anfordern", acctVerifyOff: "Das Restaurant kann gerade keine E-Mail senden – bitte später versuchen", signupBonusHint: "Neu hier? Registrieren und {n} Punkte geschenkt bekommen", signupBonusGot: "Willkommen! {n} Punkte sind schon gutgeschrieben", loginInvalid: "Bitte eine gültige E-Mail oder Handynummer angeben", emailInvalid: "Bitte eine gültige E-Mail-Adresse angeben (z. B. name@example.com)", phoneInvalid: "Bitte eine gültige Handynummer angeben", phoneNotMobile: "Bitte eine Handynummer angeben, keine Festnetznummer", contactRequired: "Bitte mindestens Handynummer oder E-Mail-Adresse angeben",  dialCode: "Vorwahl",
    passwordTooShort: "Passwort braucht mindestens {n} Zeichen", passwordCommon: "Dieses Passwort ist zu verbreitet – bitte ein anderes wählen", forgotLink: "Passwort vergessen?", forgotTitle: "Passwort per E-Mail zurücksetzen", forgotEmail: "E-Mail der Anmeldung", forgotSend: "Code senden", forgotSent: "Wenn die Adresse registriert ist, ist der Code unterwegs – bitte auch den Spam-Ordner prüfen.", forgotCode: "6-stelliger Code", forgotPassword: "Neues Passwort (mind. 8 Zeichen)", forgotSave: "Neues Passwort speichern", forgotDone: "Passwort zurückgesetzt – bitte mit dem neuen anmelden.", forgotOff: "Zurücksetzen per E-Mail ist noch nicht möglich – das Personal hilft an der Kasse.", forgotWrong: "Falscher Code", forgotExpired: "Der Code ist falsch oder abgelaufen – bitte einen neuen anfordern", forgotResend: "Nichts erhalten? Erneut senden", forgotResendIn: "Erneut senden in {n} s", forgotWait: "Zu viele Anfragen – bitte später noch einmal", forgotFailed: "Hat nicht geklappt – bitte später noch einmal", forgotBack: "Zurück", 
    tooManyTries: "Zu viele Versuche – bitte kurz warten", accountFailed: "Das hat nicht geklappt – bitte die Angaben prüfen und erneut versuchen",
    tableNotOpenYet: "Der Tisch ist noch nicht freigegeben: schon auswählen, nach der Freigabe durch den Service bestellen",
    tableReserved: "Dieser Tisch ist für {time} reserviert und kann nicht bestellt werden; als Gast der Reservierung mit deinem Konto den Tisch-Code scannen oder den Service fragen",
    tableCheckedIn: "Eingecheckt – willkommen, du kannst jetzt bestellen",
    reviewTitle: "Hat es geschmeckt?", reviewBody: "Eine kurze Bewertung auf Google hilft uns sehr.", reviewGo: "Jetzt bewerten", reviewLater: "Später",
    suggestDrinks: "Etwas zu trinken dazu?",
    accountsOff: "Kundenkonten sind derzeit nicht verfügbar",  welcome: "Hallo, {name}",
    points: "Punkte", pointsLead: "{n} Punkte je € {e}, gutgeschrieben nach dem Bezahlen", pointsLeadOne: "{n} Punkt je € {e}, gutgeschrieben nach dem Bezahlen", rewards: "Prämien", redeem: "Einlösen", notEnoughPoints: "Zu wenig Punkte", rewardAdded: "Im Warenkorb: {name} ({points} Punkte)",
    pointsHistory: "Punkteverlauf", reasonEarn: "Gesammelt", reasonReverse: "Storniert", reasonRedeem: "Eingelöst", reasonRefund: "Zurückgebucht", reasonAdjust: "Vom Restaurant", reasonWelcome: "Erster Besuch", reasonNoShow: "Reservierung versäumt", reasonNoShowBack: "Versäumt, zurückgebucht", reasonSignup: "Registrierung", reasonBooking: "Reservierung", reasonBookingBack: "Reservierung storniert",
    myTier: "Mitgliedsstufe", memberPriceOff: "Mitgliedspreis {percent}% Rabatt",
    tierLevelLabel: "Stufe {n}", 
    soundOn: "Eintrittston: an", soundOff: "Eintrittston: aus",
    showMemberCode: "Mitgliedscode zeigen", hideMemberCode: "Mitgliedscode ausblenden", memberQrAlt: "Mitglieds-QR-Code", preferences: "Einstellungen & Konto",
    memberCodeFailed: "Code konnte nicht geladen werden", memberCodeRetry: "Erneut versuchen", memberCodeLoading: "Code wird geladen …",
    myBirthday: "Mein Geburtstag", birthMonth: "Monat", birthDay: "Tag", birthdaySave: "Speichern", birthdayClear: "Löschen", birthdaySaved: "Geburtstag gespeichert", birthdayCleared: "Geburtstag gelöscht", birthdayEmailNote: "Am Geburtstag schicken wir Ihnen eine Glückwunsch-E-Mail; Geburtstag löschen beendet das.",
    leaveTable: "Tisch verlassen", tableCleared: "Tischnummer entfernt",
    birthdayHint: "Geburtstag eintragen (Monat/Tag, ohne Jahr) — im Geburtstagsmonat {percent}% Mitgliedspreis", birthdayMonthNote: "🎂 Alles Gute! Diesen Monat {percent}% Mitgliedspreis",
    myBalance: "Mein Guthaben", topUpHistory: "Guthaben-Verlauf", topUpAtCounter: "Aufladen an der Kassa im Lokal (bar / Karte)", noTopUps: "Noch kein Guthaben-Verlauf", balTopup: "Aufladung", balBonus: "Bonus", balSpend: "Ausgegeben", balRefund: "Rückerstattung", balAdjust: "Vom Restaurant", balReverse: "Aufladung storniert",
    myOrders: "Meine Bestellungen", noOrders: "Noch keine Bestellungen", favorites: "Favoriten", favorite: "Merken", unfavorite: "Nicht mehr merken", favoritesPage: "♥ Favoriten", signInToFavorite: "Zum Merken bitte anmelden",
    profile: "Konto-Einstellungen", currentPassword: "Aktuelles Passwort", newPassword: "Neues Passwort (leer lassen = unverändert)", save: "Speichern", saved: "Gespeichert", deleteAccount: "Konto löschen", deleteConfirm: "Punkte und Favoriten werden endgültig gelöscht. Zum Bestätigen Passwort eingeben.", deleted: "Konto gelöscht", callButton: "Personal rufen", callPill: "Service", bookTable: "Tisch reservieren", callTitle: "Personal rufen · Tisch {table}", callWaiter: "Bitte an den Tisch kommen", callPay: "Zahlen", callWater: "Wasser", callUtensils: "Besteck", callNapkin: "Servietten", callTakeaway: "Box zum Mitnehmen", callClear: "Abräumen",
    callSent: "Das Personal ist informiert – einen Moment bitte", callRepeated: "Schon angekommen – es kommt gleich jemand", callFailed: "Nicht gesendet – bitte dem Personal Bescheid geben", downloadData: "Meine Daten herunterladen", dataDownloaded: "Deine Daten wurden heruntergeladen",
    marketingTitle: "Aktions-E-Mails", marketingHint: "Sie erhalten Mitglieder-Angebote und Aktionen per E-Mail – jederzeit abbestellbar", marketingLabel: "Aktions-E-Mails erhalten", marketingSaved: "Einstellung gespeichert",
    privacy: "Datenschutzhinweis", registerConsent: "Mit der Registrierung bestätigst du den {privacy}.",
    privacyBody: "{restaurant} speichert für dein Konto nur: E-Mail, Namen, Passwort (verschlüsselt, niemand sieht es im Klartext), Favoriten, Punktebuchungen und die Bestellungen mit deinem Konto. Nur für Anmeldung, Abholung, Punkte und Favoriten – keine Werbung, keine Weitergabe an Dritte. Unter „Konto-Einstellungen“ kannst du jederzeit alle Daten herunterladen oder das Konto löschen. Dann werden E-Mail, Name, Passwort, Punkte und Favoriten sofort gelöscht; Bestellungen und Belege bleiben nach der BAO 7 Jahre aufbewahrt, aber nicht mehr mit dir verknüpft. Fragen beantwortet das Personal.",
    forgot: "Passwort vergessen? Das Personal kann es an der Kasse neu setzen.",
    fewLeft: "Heute nur noch {n}",
    modRequired: "Pflicht", modMax: "max. {n}", modComplete: "Bitte zuerst „{name}“ auswählen",
    cart: "Warenkorb", addToCart: "In den Warenkorb", added: "Hinzugefügt: {name}", cartEmpty: "Der Warenkorb ist leer", total: "Gesamt", note: "Notiz", notePlaceholder: "z. B. weniger scharf, ohne Koriander", lineNote: "Notiz", lineNotePlaceholder: "Wunsch zu diesem Gericht, z. B. wenig Salz", placeOrder: "Bestellen", placing: "Wird bestellt …",
    dineIn: "Hier essen · Tisch {table}", pickup: "Zum Abholen", channel: "Wie?", noTable: "Bitte den QR-Code am Tisch scannen", pickupNeedsAccount: "Zum Abholen bitte anmelden", orderNeedsAccount: "Zum Bestellen bitte anmelden oder registrieren – Ihr Warenkorb bleibt erhalten", payInStore: "Bezahlung im Restaurant",
    limits: "Pro Bestellung höchstens {items} Stück, {amount}", reward: "Prämie", rewardCost: "{points} Punkte", pointsNeeded: "{points} Punkte nötig",
    orderPlaced: "Bestellt – die Küche hat es", awaitingToast: "Gesendet – wartet auf das Personal", awaitingStatus: "Wartet auf das Personal – noch nicht in der Küche", awaitingDish: "{dish}: {qty}× bestellt, mehr als {limit} vom selben Gericht braucht eine Bestätigung", awaitingTable: "Dieser Tisch hat viel bestellt (zusammen {total}, über {max}) – das Personal bestätigt zuerst", rejectedStatus: "Das Personal hat die Bestellung nicht angenommen – nicht in der Küche", rejectedHint: "Bitte das Personal rufen", orderNo: "Bestellung {no}", pickupNo: "Abholnummer", table: "Tisch", closedNow: "Derzeit keine Online-Bestellungen",
    statusNew: "In der Küche", statusPreparing: "In Zubereitung", statusReady: "Fertig", statusCompleted: "Erledigt", statusCancelled: "Storniert", paid: "Bezahlt",
    refused: {
      ORDERING_OFF: "Online-Bestellung ist nicht verfügbar – bitte Service rufen", ORDERING_CLOSED: "Derzeit keine Online-Bestellungen", TABLE_NOT_OPEN: "Der Tisch ist noch nicht freigegeben – bitte den Service fragen",
     TABLE_RESERVED: "Dieser Tisch ist reserviert und kann derzeit nicht bestellen – bitte den Service fragen",
      TABLE_LOCKED: "Der Tisch wird gerade abgerechnet", TOO_SOON: "Gerade bestellt – bitte in {seconds} Sekunden noch einmal", ORDER_TOO_LARGE: "Zu groß für eine Online-Bestellung – bitte aufteilen oder den Service fragen",
      SIGN_IN_REQUIRED: "Bitte zuerst anmelden", TOO_MANY_PICKUPS: "Es warten noch Bestellungen auf Abholung", NOT_ENOUGH_POINTS: "Zu wenig Punkte für diese Prämie", PAYMENT_UNAVAILABLE: "Online-Zahlung noch nicht möglich – bitte im Restaurant bezahlen", BAD_CHANNEL: "Bitte hier essen oder abholen wählen",
      SOLD_OUT: "{dish}: heute nur noch {left} Portionen – bitte Menge ändern oder etwas anderes wählen"
    } as Record<GuestOrderRefusal, string>,
    failed: "Nicht bestellt: {message}", offline: "Keine Verbindung – die Bestellung wurde nicht gesendet, bitte gleich noch einmal"
  },
  en: {
    account: "My account", signIn: "Sign in", register: "Register", signOut: "Sign out", email: "Email", phone: "Mobile number", phoneEither: "Mobile number (or email)", emailEither: "Email (or mobile number)", login: "Email or mobile number", password: "Password", showPassword: "Show password", hidePassword: "Hide password", memberNumbered: "Member {n}", fillPrefix: "Please fill in: ", missContact: "mobile number or email", missPassword: "password", missRepeat: "repeat password", listJoin: ", ", passwordRepeat: "Repeat password",
    name: "Name (optional)", passwordHint: "At least 8 characters, not 12345678 and the like", passwordMismatch: "The passwords differ", wrongLogin: "Wrong account or password", emailTaken: "This email or number is registered already – please sign in",
    signupBonusHintVerify: "New here? Sign up and confirm your email for {n} points on us", signupBonusLater: "{n} points are yours", signupLimited: "This device has used up today's welcome points. They arrive automatically the next time you sign in tomorrow – or ask at the counter.", signupBonusVerified: "Email confirmed – {n} points are yours", acctVerifyTitle: "Confirm your email", acctVerifyLead: "Confirm {email} to get your sign-up points", acctCodeSent: "Code sent to {email} – please enter it", acctCode: "6-digit code", acctVerify: "Confirm", acctSend: "Send code", acctResend: "Send again", acctResendIn: "Send again in {s} s", acctVerifyFailed: "Wrong or expired code – please ask for a new one", acctVerifyOff: "The restaurant cannot send email right now – please try later", signupBonusHint: "New here? Sign up for {n} points on us", signupBonusGot: "Welcome! {n} points are already yours", loginInvalid: "Please enter a valid email or mobile number", emailInvalid: "Please enter a valid email address (e.g. name@example.com)", phoneInvalid: "Please enter a valid mobile number", phoneNotMobile: "Please enter a mobile number, not a landline", contactRequired: "Please enter at least a mobile number or an email address",  dialCode: "Country code",
    passwordTooShort: "Password needs at least {n} characters", passwordCommon: "That password is too common – please pick another", forgotLink: "Forgot your password?", forgotTitle: "Reset your password by email", forgotEmail: "The email you signed up with", forgotSend: "Send code", forgotSent: "If that address is registered, a code is on its way – check spam too.", forgotCode: "6-digit code", forgotPassword: "New password (8+ characters)", forgotSave: "Save new password", forgotDone: "Password reset – please sign in with the new one.", forgotOff: "Reset by email is not available yet – the staff can help at the counter.", forgotWrong: "Wrong code", forgotExpired: "The code is wrong or has expired – please ask for a new one", forgotResend: "Nothing yet? Send again", forgotResendIn: "Send again in {n} s", forgotWait: "Too many requests – please try again later", forgotFailed: "That did not work – please try again later", forgotBack: "Back", 
    tooManyTries: "Too many attempts – please wait a moment", accountFailed: "That did not work – please check your details and try again",
    tableNotOpenYet: "Your table is not open yet: pick your dishes now, then order once a waiter has opened it",
    tableReserved: "This table is reserved for {time} and cannot order yet; if the booking is yours, scan the table code signed in, or ask a waiter",
    tableCheckedIn: "Checked in — welcome, you can order now",
    reviewTitle: "Did you enjoy it?", reviewBody: "Half a minute on Google helps a small restaurant a lot.", reviewGo: "Rate us", reviewLater: "Maybe later",
    suggestDrinks: "Something to drink?",
    accountsOff: "Guest accounts are not available right now",  welcome: "Hello, {name}",
    points: "Points", pointsLead: "{n} points for every €{e}, credited once paid", pointsLeadOne: "{n} point for every €{e}, credited once paid", rewards: "Rewards", redeem: "Redeem", notEnoughPoints: "Not enough points", rewardAdded: "In your cart: {name} ({points} points)",
    pointsHistory: "Points history", reasonEarn: "Earned", reasonReverse: "Refunded receipt", reasonRedeem: "Redeemed", reasonRefund: "Returned", reasonAdjust: "By the restaurant", reasonWelcome: "First visit", reasonNoShow: "Booking missed", reasonNoShowBack: "Booking missed, given back", reasonSignup: "Signed up", reasonBooking: "Booking", reasonBookingBack: "Booking cancelled",
    myTier: "Member tier", memberPriceOff: "member price {percent}% off",
    tierLevelLabel: "Level {n}", 
    soundOn: "Entry sound: on", soundOff: "Entry sound: off",
    showMemberCode: "Show member code", hideMemberCode: "Hide member code", memberQrAlt: "Member QR code", preferences: "Preferences & account",
    memberCodeFailed: "Could not load the code", memberCodeRetry: "Try again", memberCodeLoading: "Loading code…",
    myBirthday: "My birthday", birthMonth: "Month", birthDay: "Day", birthdaySave: "Save", birthdayClear: "Clear", birthdaySaved: "Birthday saved", birthdayCleared: "Birthday cleared", birthdayEmailNote: "We will send you a greeting email on your birthday; clearing your birthday stops it.",
    leaveTable: "Leave table", tableCleared: "Table cleared",
    birthdayHint: "Add your birthday (month/day, no year) for {percent}% member price in your birthday month", birthdayMonthNote: "🎂 Happy birthday month! {percent}% member price this month",
    myBalance: "My balance", topUpHistory: "Stored-value history", topUpAtCounter: "Top up at the counter in the restaurant (cash / card)", noTopUps: "No stored-value history yet", balTopup: "Top-up", balBonus: "Bonus", balSpend: "Spent", balRefund: "Refund", balAdjust: "By the restaurant", balReverse: "Top-up reversed",
    myOrders: "My orders", noOrders: "No orders yet", favorites: "Favourites", favorite: "Save", unfavorite: "Remove from favourites", favoritesPage: "♥ Favourites", signInToFavorite: "Sign in to keep favourites",
    profile: "Account settings", currentPassword: "Current password", newPassword: "New password (leave empty to keep)", save: "Save", saved: "Saved", deleteAccount: "Delete account", deleteConfirm: "Your points and favourites are deleted for good. Enter your password to confirm.", deleted: "Account deleted", callButton: "Call a waiter", callPill: "Waiter", bookTable: "Book a table", callTitle: "Call a waiter · table {table}", callWaiter: "Please come to the table", callPay: "The bill", callWater: "Water", callUtensils: "Cutlery", callNapkin: "Napkins", callTakeaway: "Takeaway box", callClear: "Clear the table",
    callSent: "The staff know – someone is on the way", callRepeated: "Already received – someone is coming", callFailed: "Not sent – please wave to the staff", downloadData: "Download my data", dataDownloaded: "Your data was downloaded",
    marketingTitle: "Marketing emails", marketingHint: "Member offers and news by email – unsubscribe any time", marketingLabel: "Receive marketing emails", marketingSaved: "Preference saved",
    privacy: "privacy notice", registerConsent: "By registering you confirm you have read the {privacy}.",
    privacyBody: "{restaurant} keeps only this for your account: your e-mail, name, password (encrypted — nobody can read it), favourites, points history and the orders placed with your account. It is used for signing in, pickup, points and favourites only — no advertising, never passed on. Under Account settings you can download all of it or delete the account at any time. Deleting removes your e-mail, name, password, points and favourites at once; orders and receipts are kept for 7 years under Austrian tax law, no longer linked to you. For anything else, ask the staff.",
    forgot: "Forgot your password? The staff can set a new one at the counter.",
    fewLeft: "Only {n} left today",
    modRequired: "Required", modMax: "up to {n}", modComplete: "Please choose “{name}” first",
    cart: "Cart", addToCart: "Add to cart", added: "Added: {name}", cartEmpty: "Your cart is empty", total: "Total", note: "Note", notePlaceholder: "e.g. less spicy, no coriander", lineNote: "Note", lineNotePlaceholder: "Request for this dish, e.g. less salt", placeOrder: "Place order", placing: "Placing order…",
    dineIn: "Eat in · table {table}", pickup: "Pickup", channel: "How?", noTable: "Scan the QR code on your table to order", pickupNeedsAccount: "Sign in to order for pickup", orderNeedsAccount: "Sign in or register to order – your cart is kept", payInStore: "Pay at the restaurant",
    limits: "Up to {items} items, {amount} per order", reward: "Reward", rewardCost: "{points} points", pointsNeeded: "{points} points needed",
    orderPlaced: "Ordered – it is with the kitchen", awaitingToast: "Sent – waiting for staff", awaitingStatus: "Waiting for staff – not in the kitchen yet", awaitingDish: "{dish}: {qty} ordered; more than {limit} of one dish needs a confirmation", awaitingTable: "This table has ordered a lot (together {total}, over {max}) – staff confirm first", rejectedStatus: "The staff did not accept this order – it is not in the kitchen", rejectedHint: "Please call a waiter", orderNo: "Order {no}", pickupNo: "Pickup number", table: "Table", closedNow: "Not taking orders right now",
    statusNew: "With the kitchen", statusPreparing: "Being prepared", statusReady: "Ready", statusCompleted: "Done", statusCancelled: "Cancelled", paid: "Paid",
    refused: {
      ORDERING_OFF: "Ordering from the menu is not available – please call a waiter", ORDERING_CLOSED: "Not taking orders right now", TABLE_NOT_OPEN: "Your table is not open for ordering yet – please ask a waiter",
     TABLE_RESERVED: "This table is reserved and cannot order right now – please ask a waiter",
      TABLE_LOCKED: "Your table's bill is being settled", TOO_SOON: "You just ordered – please try again in {seconds} seconds", ORDER_TOO_LARGE: "Too large for an order from the menu – split it or ask a waiter",
      SIGN_IN_REQUIRED: "Please sign in first", TOO_MANY_PICKUPS: "You have pickups waiting – please collect them first", NOT_ENOUGH_POINTS: "Not enough points for this reward", PAYMENT_UNAVAILABLE: "Online payment is not available yet – please pay at the restaurant", BAD_CHANNEL: "Please choose eat in or pickup",
      SOLD_OUT: "{dish}: only {left} left today – please change the quantity or pick another dish"
    } as Record<GuestOrderRefusal, string>,
    failed: "Not ordered: {message}", offline: "No connection – the order was not sent, please try again"
  }
} as const;

export type GuestKey = Exclude<keyof typeof copy.zh, "refused">;

export function g(language: Language, key: GuestKey, values: Record<string, string | number> = {}): string {
  return copy[language][key].replace(/\{(\w+)\}/g, (match, name: string) => (values[name] === undefined ? match : String(values[name])));
}

/** What to tell a guest whose order was refused; `code` is the server's (shared/ordering.mjs). */
export function refusal(language: Language, code: string | undefined, values: Record<string, string | number> = {}): string | null {
  const text = code ? (copy[language].refused as Record<string, string>)[code] : undefined;
  return text ? text.replace(/\{(\w+)\}/g, (match, name: string) => (values[name] === undefined ? match : String(values[name]))) : null;
}

/** A level's neutral label ("Lv3" / "Stufe 3" / "Level 3") — the card shows the badge, never a level name. */
export function tierLabel(language: Language, level: number): string {
  return g(language, "tierLevelLabel", { n: level });
}

const STATUS: Record<ApiOrder["status"], GuestKey> = {
  new: "statusNew", preparing: "statusPreparing", ready: "statusReady", completed: "statusCompleted", cancelled: "statusCancelled"
};

export function statusLabel(language: Language, order: Pick<ApiOrder, "status" | "billedAt">): string {
  return order.billedAt && order.status !== "cancelled" ? `${g(language, STATUS[order.status])} · ${g(language, "paid")}` : g(language, STATUS[order.status]);
}

const REASON: Record<PointsReason, GuestKey> = {
  earn: "reasonEarn", reverse: "reasonReverse", redeem: "reasonRedeem", refund: "reasonRefund", adjust: "reasonAdjust"
};

const KIND: Record<PointsKind, GuestKey> = { welcome: "reasonWelcome", no_show: "reasonNoShow", no_show_back: "reasonNoShowBack", signup: "reasonSignup", booking: "reasonBooking", booking_back: "reasonBookingBack" };

/** What a line of the guest's points is: the booking membership's own lines by their kind, the rest by their reason. */
export function pointsReason(language: Language, reason: PointsReason, kind?: PointsKind): string {
  return g(language, kind ? KIND[kind] : REASON[reason]);
}

const BALANCE_REASON: Record<BalanceReason, GuestKey> = {
  topup: "balTopup", bonus: "balBonus", spend: "balSpend", refund: "balRefund", adjust: "balAdjust", reverse: "balReverse"
};

/** What a line of the guest's stored-value ledger is. */
export function balanceReason(language: Language, reason: BalanceReason): string {
  return g(language, BALANCE_REASON[reason]);
}
