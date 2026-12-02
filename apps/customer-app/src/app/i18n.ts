import { services } from "@zhaoyun/domain";
import type { OrderStatus, Product, ServiceRequest } from "@zhaoyun/domain";
import type { CustomerState } from "./model";

export type Language = CustomerState["language"];

const copy = {
  zh: {
    start: "开始点餐", orders: "订单状态", service: "呼叫服务员", staff: "员工看板",
    menu: "菜单", cart: "购物车", search: "搜索菜品", clear: "清除", empty: "没有找到商品", noResults: "没有找到「{query}」", noResultsHint: "换个词试试，或者看看全部菜品", showAll: "查看全部", unavailable: "菜单暂时不可用，请呼叫服务员",
    add: "加入购物车", customize: "口味与加料", bundleIncludes: "套餐包含", close: "关闭详情", flip: "点击卡片翻转查看详情", flipHint: "轻触翻看食材拆解与说明", back: "返回正面",
    ingredients: "主要食材", allergens: "过敏原", time: "制作时间", portion: "份量 / 难度",
    submit: "确认下单", total: "合计", note: "订单备注", emptyCart: "购物车还是空的",
    backMenu: "返回菜单", noOrders: "还没有已提交订单", order: "订单", serviceSent: "请求已发送",
    table: "桌号", dish: "菜品", category: "分类",
    detailRegion: "菜品详细信息", goBack: "返回",

    statusPendingSync: "等待同步", statusSyncFailed: "同步失败", statusNew: "新订单",
    statusPreparing: "制作中", statusReady: "可上菜", statusCompleted: "已完成", statusCancelled: "已取消",

    orderPlaced: "订单已提交",
    orderQueued: "服务器离线，订单已保存并等待自动重试",
    offlineMenu: "没有网络 · 显示的是上次保存的菜单",
    orderRejected: "订单未被接受，请检查菜品或购物车",
    orderTableLocked: "这桌正在结账，暂时不能下单，请呼叫服务员",
    orderUnconfirmed: "订单尚未被餐厅服务器确认",
    clearCart: "清空购物车",
    notePlaceholder: "例如：少盐、不要香菜",

    servicePrompt: "请选择需要的服务",
    serviceQueued: "服务请求等待同步",
    serviceOnTheWay: "{name}请求已发送，服务员马上过来",

    staffLocalNote: "本机订单与呼叫，离线也可查看；全店订单看板在管理台。",
    staffLocalOrders: "本机订单", staffServiceCalls: "服务呼叫",
    staffNoOrders: "暂无订单", staffNoRequests: "暂无服务请求",
    staffAdvanceTo: "更新为", staffHandled: "已处理", staffPending: "待同步",
    setTable: "设置桌号", tablePrompt: "请输入本设备所在的桌号（1-8 位字母或数字）", tableInvalid: "桌号无效，请使用 1-8 位字母或数字",
    tableUnset: "本设备还没有分配桌号，订单会记到默认桌号",
    breakdown: "拆解", parts: "组成", alsoContains: "另含（未标注到具体食材）", portionOf: "规格",
    language: "语言", lightMode: "切换到浅色", darkMode: "切换到深色",
    allCategories: "全部", searchPlaceholder: "搜索菜名或编号", tableLabel: "桌 {table}",
    nextPage: "下一页", prevPage: "上一页", releaseToTurn: "松手翻页", pullForNext: "上拉或轻点翻页", endOfMenu: "菜单到底了", photo: "照片", featuredDefault: "精选推荐", featuredEyebrow: "主厨精选", featuredView: "查看详情", setsPage: "套餐", drinksPage: "酒水", setsEyebrow: "精心搭配", backToTop: "回到顶部",
    installTitle: "把菜单装到桌面", installText: "下次一点就打开，不用再扫码或输入网址", installAction: "安装", installLater: "以后再说", installStepsIos: "点底部的分享按钮 ⎋，再选「添加到主屏幕」", installStepsSafari: "在菜单栏选「文件」→「添加到程序坞」",
    announceTitle: "公告", announceOk: "我知道了", announceClose: "关闭",
    elderMode: "长辈大字版", elderShort: "大字", standardMode: "标准版", elderShowDetails: "查看配料与过敏原",
    appUpdateReady: "菜单已更新，轻触刷新获取最新版本", soldOutToday: "今日售罄"
  },
  de: {
    start: "Bestellen", orders: "Bestellstatus", service: "Service rufen", staff: "Mitarbeiter",
    menu: "Speisekarte", cart: "Warenkorb", search: "Gericht suchen", clear: "Löschen", empty: "Keine Gerichte gefunden", noResults: "Nichts gefunden für „{query}“", noResultsHint: "Ein anderes Wort versuchen oder die ganze Karte ansehen", showAll: "Ganze Karte", unavailable: "Speisekarte nicht verfügbar, bitte Service rufen",
    add: "In den Warenkorb", customize: "Geschmack & Extras", bundleIncludes: "Im Set enthalten", close: "Details schließen", flip: "Karte für Details antippen", flipHint: "Karte für Rezept & Hinweise drehen", back: "Vorderseite",
    ingredients: "Zutaten", allergens: "Allergene", time: "Zubereitungszeit", portion: "Portion / Schärfe",
    submit: "Bestellung bestätigen", total: "Gesamt", note: "Bestellnotiz", emptyCart: "Der Warenkorb ist leer",
    backMenu: "Zur Speisekarte", noOrders: "Noch keine Bestellung", order: "Bestellung", serviceSent: "Anfrage gesendet",
    table: "Tisch", dish: "Gericht", category: "Kategorie",
    detailRegion: "Gerichtdetails", goBack: "Zurück",

    statusPendingSync: "Wird übertragen", statusSyncFailed: "Übertragung fehlgeschlagen", statusNew: "Neu",
    statusPreparing: "In Zubereitung", statusReady: "Fertig zum Servieren", statusCompleted: "Abgeschlossen", statusCancelled: "Storniert",

    orderPlaced: "Bestellung übermittelt",
    offlineMenu: "Offline · die zuletzt geladene Speisekarte",
    orderQueued: "Server offline — die Bestellung ist gespeichert und wird automatisch erneut gesendet",
    orderRejected: "Bestellung nicht angenommen, bitte Gerichte und Warenkorb prüfen",
    orderTableLocked: "Dieser Tisch wird gerade abgerechnet — bitte den Service rufen",
    orderUnconfirmed: "Vom Restaurant noch nicht bestätigt",
    clearCart: "Warenkorb leeren",
    notePlaceholder: "z. B. wenig Salz, ohne Koriander",

    servicePrompt: "Bitte gewünschten Service wählen",
    serviceQueued: "Service-Anfrage wartet auf Übertragung",
    serviceOnTheWay: "{name}: Anfrage gesendet, der Service kommt gleich",

    staffLocalNote: "Bestellungen und Rufe dieses Geräts, auch offline sichtbar. Die Übersicht für das ganze Lokal liegt in der Verwaltung.",
    staffLocalOrders: "Bestellungen dieses Geräts", staffServiceCalls: "Service-Rufe",
    staffNoOrders: "Keine Bestellungen", staffNoRequests: "Keine Service-Rufe",
    staffAdvanceTo: "Ändern auf", staffHandled: "Erledigt", staffPending: "Wird übertragen",
    setTable: "Tisch einstellen", tablePrompt: "Tischnummer dieses Geräts eingeben (1-8 Zeichen)", tableInvalid: "Ungültige Tischnummer: 1-8 Buchstaben oder Ziffern",
    tableUnset: "Diesem Gerät ist noch kein Tisch zugewiesen",
    breakdown: "Aufgeschlüsselt", parts: "Bestandteile", alsoContains: "Außerdem enthalten (keiner Zutat zugeordnet)", portionOf: "Menge",
    language: "Sprache", lightMode: "Helles Design", darkMode: "Dunkles Design",
    allCategories: "Alle", searchPlaceholder: "Gericht oder Nummer suchen", tableLabel: "Tisch {table}",
    nextPage: "Weiter", prevPage: "Zurück", releaseToTurn: "Loslassen zum Blättern", pullForNext: "Hochziehen oder tippen", endOfMenu: "Ende der Karte", photo: "Foto", featuredDefault: "Empfehlungen", featuredEyebrow: "Vom Küchenchef", featuredView: "Details", setsPage: "Menüs", drinksPage: "Getränke", setsEyebrow: "Zusammengestellt", backToTop: "Nach oben",
    installTitle: "Karte auf den Startbildschirm", installText: "Beim nächsten Mal mit einem Tipp offen, ohne Scannen", installAction: "Installieren", installLater: "Später", installStepsIos: "Teilen-Taste ⎋ unten tippen, dann „Zum Home-Bildschirm“", installStepsSafari: "In der Menüleiste Ablage → „Zum Dock hinzufügen“",
    announceTitle: "Hinweis", announceOk: "Verstanden", announceClose: "Schließen",
    elderMode: "Große Schrift", elderShort: "Groß", standardMode: "Normale Schrift", elderShowDetails: "Zutaten & Allergene ansehen",
    appUpdateReady: "Neue Version verfügbar — zum Aktualisieren tippen", soldOutToday: "Heute ausverkauft"
  },
  en: {
    start: "Start order", orders: "Order status", service: "Call service", staff: "Staff board",
    menu: "Menu", cart: "Cart", search: "Search dishes", clear: "Clear", empty: "No dishes found", noResults: "Nothing found for “{query}”", noResultsHint: "Try another word, or browse the whole menu", showAll: "Whole menu", unavailable: "Menu unavailable, please call service",
    add: "Add to cart", customize: "Flavors & extras", bundleIncludes: "Included in this set", close: "Close details", flip: "Tap card to see details", flipHint: "Tap card for breakdown & info", back: "Front side",
    ingredients: "Ingredients", allergens: "Allergens", time: "Preparation time", portion: "Portion / level",
    submit: "Place order", total: "Total", note: "Order note", emptyCart: "Your cart is empty",
    backMenu: "Back to menu", noOrders: "No orders yet", order: "Order", serviceSent: "Request sent",
    table: "Table", dish: "Dish", category: "Category",
    detailRegion: "Dish details", goBack: "Back",

    statusPendingSync: "Sending", statusSyncFailed: "Send failed", statusNew: "New",
    statusPreparing: "Being prepared", statusReady: "Ready to serve", statusCompleted: "Completed", statusCancelled: "Cancelled",

    orderPlaced: "Order submitted",
    offlineMenu: "Offline · showing the menu as last loaded",
    orderQueued: "Server offline — your order is saved and will be resent automatically",
    orderRejected: "Order was not accepted, please check the dishes in your cart",
    orderTableLocked: "This table is being settled — please ask a waiter",
    orderUnconfirmed: "Not yet confirmed by the restaurant",
    clearCart: "Clear cart",
    notePlaceholder: "e.g. less salt, no cilantro",

    servicePrompt: "Choose the service you need",
    serviceQueued: "Service request waiting to send",
    serviceOnTheWay: "{name}: request sent, someone is on the way",

    staffLocalNote: "Orders and calls from this device, visible offline. The board for the whole restaurant is in the admin console.",
    staffLocalOrders: "Orders from this device", staffServiceCalls: "Service calls",
    staffNoOrders: "No orders yet", staffNoRequests: "No service calls",
    staffAdvanceTo: "Change to", staffHandled: "Done", staffPending: "sending",
    setTable: "Set table", tablePrompt: "Enter the table number of this device (1-8 characters)", tableInvalid: "Invalid table number: use 1-8 letters or digits",
    tableUnset: "This device has no table assigned yet",
    breakdown: "Taken apart", parts: "Components", alsoContains: "Also contains (not tied to one ingredient)", portionOf: "Serving",
    language: "Language", lightMode: "Switch to light", darkMode: "Switch to dark",
    allCategories: "All", searchPlaceholder: "Search dish or number", tableLabel: "Table {table}",
    nextPage: "Next", prevPage: "Previous", releaseToTurn: "Release to turn the page", pullForNext: "Pull up or tap", endOfMenu: "End of the menu", photo: "Photo", featuredDefault: "Signature", featuredEyebrow: "Chef's selection", featuredView: "View", setsPage: "Set menus", drinksPage: "Drinks", setsEyebrow: "Put together", backToTop: "Back to top",
    installTitle: "Put the menu on your home screen", installText: "One tap to open it next time, no scanning", installAction: "Install", installLater: "Not now", installStepsIos: "Tap the Share button ⎋ below, then “Add to Home Screen”", installStepsSafari: "In the menu bar, File → “Add to Dock”",
    announceTitle: "Notice", announceOk: "Got it", announceClose: "Close",
    elderMode: "Large text", elderShort: "Large", standardMode: "Normal text", elderShowDetails: "Ingredients & allergens",
    appUpdateReady: "Menu updated — tap to refresh", soldOutToday: "Sold out today"
  }
} as const;

export type CopyKey = keyof typeof copy.zh;

export function t(language: Language, key: CopyKey): string {
  return copy[language][key];
}

const statusKey: Record<OrderStatus, CopyKey> = {
  "pending-sync": "statusPendingSync",
  "sync-failed": "statusSyncFailed",
  new: "statusNew",
  preparing: "statusPreparing",
  ready: "statusReady",
  completed: "statusCompleted",
  cancelled: "statusCancelled"
};

/** Fills `{name}`-style slots so word order and separators stay per-language. */
export function format(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

export function orderStatusLabel(status: OrderStatus, language: Language): string {
  return t(language, statusKey[status]);
}

const serviceNames: Record<string, Record<Language, string>> =
  Object.fromEntries(services.map((service) => [service.id, service.names]));

/** Falls back across languages so an unnamed service still shows something. */
export function serviceName(serviceType: ServiceRequest["serviceType"], language: Language): string {
  const names = serviceNames[serviceType];
  if (!names) return serviceType;
  return names[language] || names.en || names.de || names.zh;
}

export function productName(product: Product, language: Language): string {
  return product.names[language] || product.names.en || product.names.de || product.names.zh;
}

const priceLocale: Record<Language, string> = { zh: "zh-CN", de: "de-AT", en: "en-GB" };

/** A price the way each language writes one: "€ 12,50" in Austrian German,
 *  "€12.50" in English and Chinese — not "EUR 12.50", which is how nobody
 *  writes it. */
export function formatPrice(cents: number, language: Language): string {
  return new Intl.NumberFormat(priceLocale[language], { style: "currency", currency: "EUR" }).format(cents / 100);
}

/**
 * The line under a dish's name: its name in another language, for the guest
 * who wants to point at it for the waiter. German under everything except
 * German, which gets English — and nothing when the two are the same, rather
 * than the same name twice.
 */
export function secondaryName(product: Product, language: Language): string {
  const primary = productName(product, language);
  const secondary = language === "de" ? product.names.en : product.names.de;
  return secondary && secondary !== primary ? secondary : "";
}
