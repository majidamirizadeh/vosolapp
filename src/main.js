/**
 * نقطه شروع برنامه — فقط ماژول‌ها را به‌هم وصل می‌کند.
 */
import { CONFIG } from "../config/app.config.js";
import { openDB, kv } from "./core/db.js";
import { bus, EV } from "./core/bus.js";
import { loadPrefs, getPref, setPrefsLocked } from "./core/prefs.js";
import { createRouter } from "./core/router.js";
import { toast, alertBox, confirmBox } from "./core/ui.js";
import { h } from "./core/utils.js";
import { ICONS } from "./core/icons.js";
import { loadUsers, currentUser, logout, canSend, isAdmin, isTestUser } from "./modules/auth.js";
import { showLogin } from "./modules/login.js";
import { migrateLegacy, listFor, pendingResolutionFor } from "./modules/records.js";
import { mountUnsentBar, watchWarnings } from "./modules/unsentbar.js";
import { startAutoSender } from "./modules/autosend.js";
import { feedback, unlockAudio } from "./core/feedback.js";
import { runRestore } from "./modules/settings.js";
import { loadHandle, requestPersistence, status as folderStatus, folderApiSupported } from "./modules/storage.js";
import { showWelcome } from "./modules/welcome.js";
import { ensureFonts } from "./modules/photos.js";
import { sendMany, serverConfigured } from "./modules/sync.js";
import { createFormModule } from "./modules/form.js";
import { createArchiveModule } from "./modules/archive.js";
import { createReportsModule } from "./modules/reports.js";
import { createDownloadsModule } from "./modules/downloads.js";
import { createSettingsModule } from "./modules/settings.js";
import { createAdminModule } from "./modules/admin.js";

let user = null;
const getUser = () => user;
let swReg = null;

/* ───────── نصب برنامه (PWA) ─────────
 * رویداد نصب مرورگر ممکن است خیلی زود (قبل از ورود کاربر) بیاید؛ پس همین‌جا در ابتدای ماژول گرفته می‌شود.
 */
let deferredInstall = null;
let installEventSeen;
const installEventPromise = new Promise((r) => (installEventSeen = r));
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstall = e;
  installEventSeen();
});
window.addEventListener("appinstalled", () => {
  deferredInstall = null;
  toast("برنامه نصب شد ✓ از این به بعد از آیکون صفحهٔ اصلی گوشی باز کنید", "success", { ms: 8000 });
});

function isAppInstalled() {
  // وقتی از آیکون صفحهٔ اصلی باز شده باشد (تمام‌صفحه / standalone)
  const dm = (q) => window.matchMedia(`(display-mode: ${q})`).matches;
  if (dm("fullscreen") || dm("standalone") || dm("minimal-ui")) return true;
  // iOS Safari
  if (window.navigator.standalone === true) return true;
  // اندروید TWA
  if (document.referrer.startsWith("android-app://")) return true;
  return false;
}

const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** وقتی برنامه نصب است ولی در تب مرورگر باز شده، با این روش نصب بودن تشخیص داده می‌شود (کروم) */
async function hasInstalledCopy() {
  try {
    if (!navigator.getInstalledRelatedApps) return false;
    return (await navigator.getInstalledRelatedApps()).length > 0;
  } catch (_) {
    return false;
  }
}

async function offerInstall() {
  const ok = await confirmBox(
    "برنامه هنوز روی گوشی شما نصب نشده است.\nبا نصب، برنامه تمام‌صفحه و بدون نوار آدرس باز می‌شود و آفلاین هم کار می‌کند.",
    { yes: "نصب", no: "بعداً", title: "نصب برنامه" }
  );
  if (!ok) return; // «بعداً» → دفعهٔ بعد که برنامه باز شد دوباره پیشنهاد می‌شود

  if (deferredInstall) {
    const ev = deferredInstall;
    deferredInstall = null; // هر رویداد فقط یک بار قابل استفاده است
    try {
      await ev.prompt();
      await ev.userChoice;
    } catch (_) {
      /* کاربر ممکن است لغو کند */
    }
    return;
  }
  // مرورگر نصب خودکار نمی‌دهد (مثل iOS) → راهنمای دستی
  await alertBox(
    isIOS()
      ? "۱) در مرورگر Safari دکمهٔ اشتراک‌گذاری (□↑) را بزنید\n۲) گزینهٔ «Add to Home Screen» (افزودن به صفحهٔ آغاز) را انتخاب کنید\n۳) «Add» را بزنید و از آیکون باز کنید"
      : "۱) منوی مرورگر (⋮ بالا-گوشه) را باز کنید\n۲) «Install app» (نصب برنامه) یا «Add to Home screen» را بزنید\n۳) بعد از نصب، از آیکون صفحهٔ اصلی باز کنید",
    "راهنمای نصب"
  );
}

/**
 * در هر بار باز شدن بررسی می‌کند برنامه نصب است یا نه؛ اگر نصب نبود پیام نصب نشان می‌دهد.
 * (کروم وقتی برنامه نصب باشد رویداد نصب نمی‌دهد؛ برای iOS هم راهنمای دستی نشان داده می‌شود.)
 */
async function setupInstallPrompt() {
  if (isAppInstalled()) return;
  if (!isIOS()) {
    // تا ۳ ثانیه منتظر رویداد نصب مرورگر می‌مانیم
    await Promise.race([installEventPromise, new Promise((r) => setTimeout(r, 3000))]);
    if (!deferredInstall && (await hasInstalledCopy())) return;
  }
  if (isAppInstalled()) return;
  await offerInstall();
}

/* ───────── به‌روزرسانی برنامه (Service Worker) ───────── */
async function registerSW() {
  if (!("serviceWorker" in navigator)) return;
  try {
    // وضعیت کنترل صفحه را پیش از ثبت سرویس‌ورکر نگه می‌داریم تا نصب اولیه باعث رفرش نشود.
    const wasControlled = !!navigator.serviceWorker.controller;
    let updateRequested = false;
    let reloading = false;
    swReg = await navigator.serviceWorker.register("sw.js");
    const offer = (worker) =>
      toast("نسخه جدید برنامه آماده است", "info", {
        sticky: true,
        action: {
          label: "به‌روزرسانی",
          run: () => {
            // فقط با درخواست صریح کاربر، سرویس‌ورکر جدید فعال می‌شود.
            updateRequested = true;
            worker.postMessage({ type: "SKIP_WAITING" });
          },
        },
      });
    if (swReg.waiting && navigator.serviceWorker.controller) offer(swReg.waiting);
    swReg.addEventListener("updatefound", () => {
      const w = swReg.installing;
      w?.addEventListener("statechange", () => w.state === "installed" && navigator.serviceWorker.controller && offer(w));
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // نصب اول یا تغییر کنترل‌کننده بدون درخواست کاربر نباید صفحه را رفرش کند.
      if (!wasControlled || !updateRequested || reloading) return;

      const reloadPage = () => {
        if (reloading) return;
        reloading = true;
        location.reload();
      };

      // اگر فرم ورود باز است، تا پایان ورود صبر می‌کنیم تا اطلاعات تایپ‌شده پاک نشود.
      if (document.getElementById("loginOverlay")) {
        const loginObserver = new MutationObserver(() => {
          if (!document.getElementById("loginOverlay")) {
            loginObserver.disconnect();
            reloadPage();
          }
        });
        loginObserver.observe(document.body, { childList: true, subtree: true });
        return;
      }
      reloadPage();
    });
  } catch (e) {
    console.warn("SW", e);
  }
}

async function checkUpdate() {
  if (!swReg) return toast("به‌روزرسانی در این مرورگر پشتیبانی نمی‌شود", "error");
  if (!navigator.onLine) return toast("آنلاین نیستید", "error");
  await swReg.update();
  toast(swReg.waiting || swReg.installing ? "نسخه جدید پیدا شد" : "برنامه به‌روز است ✓", "success");
}

/* ───────── وضعیت شبکه و ارسال خودکار ───────── */
function setupNetwork() {
  const el = document.getElementById("netStatus");
  const update = () => {
    const on = navigator.onLine;
    // چراغ گوشهٔ راست هدر: سبز + «آنلاین» / قرمز + «آفلاین»
    el.classList.toggle("online", on);
    el.classList.toggle("offline", !on);
    el.querySelector(".net-lbl").textContent = on ? "آنلاین" : "آفلاین";
    el.title = on ? "آنلاین" : "آفلاین — اطلاعات فقط روی گوشی ذخیره می‌شوند";
    bus.emit(EV.NET, on);
  };
  window.addEventListener("online", async () => {
    update();
    feedback("online");
    // ارسال خودکار (با تأخیر ۱۰ دقیقه‌ای بعد از ذخیره) را autosend.js بعد از آنلاین شدن انجام می‌دهد
  });
  window.addEventListener("offline", () => { update(); feedback("alert"); });
  update();
}

/* ───────── منوی همبرگری (بالا-چپ): نام کاربر، تنظیمات، دانلودها، خروج ───────── */
function setupMenu({ router, userLabel, doLogout }) {
  const btn = document.getElementById("menuBtn");
  const panel = document.getElementById("menuPanel");
  const backdrop = document.getElementById("menuBackdrop");
  const close = () => {
    panel.classList.add("hidden");
    backdrop.classList.add("hidden");
    btn.setAttribute("aria-expanded", "false");
  };
  const item = (icon, label, run, cls = "") =>
    h("button", { type: "button", class: "hdr-menu-item " + cls, role: "menuitem", onclick: () => { close(); run(); } },
      h("span", { class: "mi", html: icon }), h("span", {}, label));
  btn.innerHTML = ICONS.menu;
  panel.append(
    h("div", { class: "hdr-menu-user" }, h("span", { class: "mu-av", html: ICONS.user }), h("span", { class: "mu-name" }, userLabel)),
    item(ICONS.settings, "تنظیمات", () => router.show("settings")),
    item(ICONS.downloads, "دانلودها", () => router.show("downloads")),
    item(ICONS.logout, "خروج از حساب", doLogout, "danger")
  );
  btn.addEventListener("click", () => {
    const open = panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !open);
    backdrop.classList.toggle("hidden", !open);
    btn.setAttribute("aria-expanded", String(open));
  });
  backdrop.addEventListener("click", close);
  window.__closeMenu = close;
}

/* ───────── کلید برگشت گوشی: بستن پنجره/منو → رفتن به فرم → تأیید خروج ───────── */
function setupBackGuard(router) {
  let asking = false;
  const guard = () => history.pushState({ guard: true }, "");
  guard();
  const onPop = async () => {
    // ۱) پنجره بازِ پیام/تأیید → بسته شود
    const overlay = document.querySelector(".modal-overlay");
    if (overlay) { overlay.click(); guard(); return; }
    // ۲) منو باز است → بسته شود
    const menu = document.getElementById("menuPanel");
    if (menu && !menu.classList.contains("hidden")) { window.__closeMenu?.(); guard(); return; }
    // ۳) در حین کار (ارسال/ساخت فایل) کاری نکند
    if (document.querySelector(".busy-overlay")) { guard(); return; }
    // ۴) تب دیگر → برگشت به صفحه اصلی (فرم)
    if (router.current && router.current !== "form") { await router.show("form"); guard(); return; }
    // ۵) صفحه اصلی → تأیید خروج
    if (asking) return;
    asking = true;
    const ok = await confirmBox("از برنامه خارج می‌شوید؟", { yes: "خروج", no: "ماندن", title: "خروج از برنامه" });
    asking = false;
    if (ok) {
      window.removeEventListener("popstate", onPop);
      history.back();
      setTimeout(() => window.close(), 150);
    } else guard();
  };
  window.addEventListener("popstate", onPop);
}

/**
 * اگر روی این گوشی هیچ رکوردی برای این کاربر نیست (مثلاً بعد از پاک شدن اطلاعات برنامه) و اینترنت هست،
 * یک‌بار برای هر کاربر پیشنهاد بازیابی ۶۰ روز اخیر از سرور داده می‌شود (بعداً هم از «تنظیمات» قابل انجام است).
 */
async function offerRestore(u) {
  try {
    if (!canSend(u) || isAdmin(u) || !serverConfigured() || !navigator.onLine) return;
    const key = "restoreOffered:" + u.code;
    if (await kv.get(key)) return;
    const mine = await listFor(u, { allUsers: false });
    if (mine.length) { await kv.set(key, 1); return; } // گوشی داده دارد؛ پیشنهاد لازم نیست
    await kv.set(key, 1);
    if (await confirmBox("روی این گوشی هنوز اطلاعاتی از شما نیست.\nموارد ۶۰ روز اخیرِ ارسال‌شده از سرور بازیابی شود؟\n(عکس‌ها بازیابی نمی‌شوند)", { yes: "بازیابی", no: "فعلاً نه", title: "بازیابی از سرور" })) await runRestore(u);
  } catch { /* بی‌اثر */ }
}

async function start() {
  document.title = CONFIG.appName;
  document.getElementById("appTitle").textContent = CONFIG.appName;

  try {
    await openDB();
    await migrateLegacy();
    await loadPrefs();
    await loadHandle();
    await loadUsers();
  } catch (e) {
    console.error(e);
    return alertBox("راه‌اندازی دیتابیس گوشی ممکن نشد:\n" + (e.message || e) + "\n\nاگر در حالت ناشناس (Incognito) هستید، خارج شوید.", "خطا");
  }
  registerSW();
  setupInstallPrompt(); // هر بار باز شدن: اگر نصب نشده بود پیام نصب (بدون انتظار برای ورود)
  ensureFonts();
  setupNetwork();
  unlockAudio(); // صدا بعد از اولین لمس کاربر آماده می‌شود

  user = currentUser();
  const justLoggedIn = !user;
  if (!user) user = await showLogin(document.body);
  // سربرگ: «گزارش میدانی fars01»
  document.getElementById("appTitle").replaceChildren(h("span", { class: "hdr-app" }, CONFIG.appName), h("span", { class: "hdr-user", dir: "ltr", title: user.name }, user.name));
  setPrefsLocked(!isAdmin(user)); // ذخیرهٔ خودکار عکس و ارسال خودکار: برای غیرادمین قفل (روشن)
  const userLabel = user.name + (isTestUser(user) ? " (تست)" : isAdmin(user) ? " (ادمین)" : "");
  requestPersistence();

  // صفحهٔ خوش‌آمدگویی: بعد از هر ورود؛ و تا وقتی پوشهٔ ذخیره‌سازی انتخاب نشده، در هر بار باز شدن برنامه
  const fst = await folderStatus();
  const needFolder = folderApiSupported() && fst.mode !== "folder";
  if (justLoggedIn || needFolder) await showWelcome(document.body, { userLabel });

  const doLogout = async () => {
    if (await confirmBox("از حساب خارج می‌شوید؟\n(اطلاعات ذخیره‌شده روی گوشی پاک نمی‌شود)", { yes: "خروج" })) {
      logout();
      location.reload();
    }
  };

  let router;
  // ویرایش از بایگانی → باز شدن فرم با اطلاعات همان رکورد؛ بعد از ذخیره/انصراف برگشت به بایگانی
  const form = createFormModule({ getUser, onEditDone: () => router.show("archive") });
  const onEdit = async (rec) => { if (await form.startEdit(rec)) router.show("form"); };
  // تعیین تکلیف اخطار در جریان: صفحهٔ اخطار در «فرم جدید» باز می‌شود و پیام «عملیات جدید را انتخاب کنید» می‌آید
  const onResolve = async (rec) => {
    const waiting = await pendingResolutionFor(rec.uid);
    if (waiting) return alertBox("برای این اخطار قبلاً یک تعیین تکلیف ذخیره شده و هنوز ارسال نشده است.\nاز بخش «بایگانی» آن را ارسال کنید.", "تعیین تکلیف ذخیره شده");
    if (await form.startResolve(rec)) { await router.show("form"); form.resolveHint(); }
  };

  const archiveMod = createArchiveModule({ getUser, onEdit, onResolve });
  const modules = [
    form,
    archiveMod,
    createReportsModule({ getUser }),
    ...(isAdmin(user) ? [createAdminModule({ getUser })] : []), // فقط ادمین
    createDownloadsModule(),
    createSettingsModule({ getUser, onLogout: doLogout, checkUpdate }),
  ];
  router = createRouter(modules, document.getElementById("nav"), document.getElementById("view"));
  await router.mountAll();
  document.getElementById("app").hidden = false;
  setupMenu({ router, userLabel, doLogout });
  setupBackGuard(router);
  mountUnsentBar({ anchor: document.getElementById("view"), getUser, goArchive: () => router.show("archive") });
  startAutoSender({ getUser });
  watchWarnings({ getUser, goWarnings: () => { archiveMod.openWarnings(); router.show("archive"); } });
  await router.show("form");
  router.refreshBadges();
  offerRestore(user); // گوشی خالی (بعد از پاک شدن اطلاعات یا گوشی جدید) → پیشنهاد بازیابی از سرور
  window.__app = { router, getUser };
}

start();
