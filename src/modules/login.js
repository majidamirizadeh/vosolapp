/** صفحه ورود */
import { h } from "../core/utils.js";
import { login, userCount } from "./auth.js";
import { CONFIG } from "../../config/app.config.js";

export function showLogin(host) {
  return new Promise((resolve) => {
    const code = h("input", { type: "text", id: "loginCode", inputmode: "numeric", autocomplete: "username", placeholder: "مثال: 01", dir: "ltr", class: "ltr-in" });
    const pass = h("input", { type: "password", id: "loginPass", autocomplete: "current-password", placeholder: "رمز عبور", dir: "ltr", class: "ltr-in" });
    // دکمهٔ چشم فقط نوع نمایش فیلد را عوض می‌کند و مقدار رمز را دست‌کاری نمی‌کند.
    const eyeOpen = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
    const eyeClosed = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a16 16 0 0 1-3.1 3.8M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7c1.3 0 2.5-.3 3.6-.8"/></svg>';
    const passToggle = h("button", {
      type: "button", class: "login-pass-toggle", "aria-label": "نمایش رمز عبور", "aria-pressed": "false",
      onclick: () => {
        const visible = pass.type === "password";
        pass.type = visible ? "text" : "password";
        passToggle.setAttribute("aria-label", visible ? "مخفی کردن رمز عبور" : "نمایش رمز عبور");
        passToggle.setAttribute("aria-pressed", String(visible));
        passToggle.innerHTML = visible ? eyeClosed : eyeOpen;
        pass.focus({ preventScroll: true });
      },
    }, h("span", { html: eyeOpen }));
    // جلوگیری از انتقال فوکوس به دکمه هنگام لمس چشم.
    passToggle.addEventListener("pointerdown", (e) => e.preventDefault());
    const passWrap = h("div", { class: "login-pass-wrap" }, pass, passToggle);
    const err = h("div", { class: "login-err", role: "alert" });
    const btn = h("button", { type: "button", class: "btn btn-primary btn-lg", id: "loginBtn" }, "ورود");

    async function submit() {
      err.textContent = "";
      if (!userCount()) { err.textContent = "فهرست کاربران بارگذاری نشده است. یک بار با اینترنت برنامه را باز کنید."; return; }
      btn.disabled = true;
      const s = await login(code.value, pass.value);
      btn.disabled = false;
      if (!s) { err.textContent = "کد کاربری یا رمز عبور اشتباه است"; pass.select(); return; }
      el.remove();
      resolve(s);
    }
    btn.addEventListener("click", submit);
    pass.addEventListener("keydown", (e) => e.key === "Enter" && submit());

    const el = h("div", { class: "login-overlay", id: "loginOverlay" },
      h("div", { class: "login-box" },
        h("img", { src: "assets/icons/icon-192.png", alt: "", class: "login-logo", width: 72, height: 72 }),
        h("h2", {}, "ورود به برنامه"),
        h("p", { class: "info-text center" }, CONFIG.appName),
        h("label", { for: "loginCode" }, "کد کاربری"), code,
        h("label", { for: "loginPass" }, "رمز عبور"), passWrap,
        err, btn,
        h("p", { class: "info-text center" }, "رمز را از مسئول دریافت کنید. ورود بدون اینترنت هم کار می‌کند.")
      ),
      h("div", { class: "login-credit" }, "تهیه کننده: مجید امیری زاده ، کارشناس مسئول سیستمهای مشترکین")
    );
    host.append(el);
    code.focus();
  });
}
