/*
 * The tablet's form helper, run INSIDE the page by the Stashr Hub (its own WebView: hub-app jobs/JobFormRunner.kt). Plain JavaScript,
 * one file, no build step: the Hub ships a byte-identical copy in its assets (a test checks they never drift), next to inpage.js
 * (the form reader, installed as window.__sjaDetect before this file runs).
 *
 * It is the in-page half of the laptop worker (src/fill, src/adapters, src/validation): it reads the page and makes the simple,
 * provable changes itself (a text value, a native <select>, a checkbox), and it tells the Hub WHERE to tap or type when a field
 * needs a real touch or real keystrokes (React-Select, Lever's location search, date pickers, React forms that ignore scripted
 * values). Every value is read back afterwards; nothing here clicks a button that could submit (the Hub taps Submit itself, once,
 * after the server's fence).
 *
 * Page content is untrusted: it is only ever read and matched, never followed as instructions.
 */
(function () {
    if (window.__sja && window.__sja.v === 3) return "ready";
    var S = window.__sja = { v: 3 };
    var clean = function (s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); };
    var norm = function (s) { return clean(s).toLowerCase(); };
    var digits = function (s) { return String(s == null ? "" : s).replace(/\D/g, ""); };
    var esc = function (s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); };
    var textOf = function (el) { return el ? clean(el.innerText != null && el.innerText !== "" ? el.innerText : el.textContent) : ""; };
    var vis = function (el) {
        if (!el || !el.isConnected) return false;
        var r = el.getBoundingClientRect(), cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
    };
    var all = function (sel, scope) { try { return Array.prototype.slice.call((scope || document).querySelectorAll(sel)); } catch (e) { return []; } };
    var byKey = function (key) { return all('[data-sja-key="' + CSS.escape(key) + '"]'); };
    var docs = function () {                      // the page and its same-origin frames (bot checks are often drawn in a frame)
        var out = [document];
        all("iframe").slice(0, 12).forEach(function (f) { try { if (f.contentDocument && f.contentDocument.body) out.push(f.contentDocument); } catch (e) { /* cross-origin */ } });
        return out;
    };
    var bodyText = function (d) { return clean(d && d.body ? d.body.innerText : ""); };
    /** Visible text matching re in the page or a same-origin frame: line by line, like Playwright's getByText. */
    var visibleText = function (re) {
        return docs().some(function (d) {
            var text = d.body ? d.body.innerText || "" : "";
            return text.split(/\n+/).some(function (line) { return re.test(clean(line)); });
        });
    };

    /* ───────── where to tap ───────── */
    /** Scrolls the element to the middle of the screen and returns its centre in screen-independent units (the Hub scales by vw). */
    S.at = function (sel) {
        var el = typeof sel === "string" ? document.querySelector(sel) : sel;
        if (!el) return null;
        try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch (e) { el.scrollIntoView(); }
        var r = el.getBoundingClientRect(), vv = window.visualViewport;
        if (r.width < 1 || r.height < 1) return null;
        var top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        var hit = !top || top === el || el.contains(top) || top.contains(el);
        return { hit: hit, cover: hit ? "" : (top.tagName + " " + String(top.className || "").slice(0, 60) + " " + clean(top.textContent || "").slice(0, 60)),
            x: r.left + r.width / 2 - (vv ? vv.offsetLeft : 0), y: r.top + r.height / 2 - (vv ? vv.offsetTop : 0), w: r.width, h: r.height, vw: vv ? vv.width : innerWidth, vh: vv ? vv.height : innerHeight };
    };
    /** Marks the one element the Hub is to tap next under this name (an older element with the same mark loses it). */
    var mark = function (el, name) {
        if (!el) return null;
        all('[data-sja-tap="' + name + '"]').forEach(function (x) { if (x !== el) x.removeAttribute("data-sja-tap"); });
        el.setAttribute("data-sja-tap", name);
        return '[data-sja-tap="' + name + '"]';
    };

    /** Every button and link a person could press, top to bottom, for the model to choose from. -> [{sel, text}] */
    S.candidates = function () {
        all("[data-sja-nav]").forEach(function (x) { x.removeAttribute("data-sja-nav"); });
        // Buttons and links, and also what only looks like a button: a div or span with a click handler, a tab stop or a pointer cursor ("Apply Now" in a div).
        var found = all("button, input[type=submit], input[type=button], [role=button], a, [onclick], [tabindex]:not([tabindex='-1'])").filter(vis);
        all("div, span, li, p, h2, h3, h4, label").filter(vis).forEach(function (x) {
            if (found.indexOf(x) >= 0 || x.children.length > 2) return;
            var t = clean(textOf(x));
            if (!t || t.length > 40 || !/apply|interested|submit|continue|next|proceed/i.test(t)) return;
            var cs = window.getComputedStyle(x);
            if (cs.cursor === "pointer") found.push(x);
        });
        return found.map(function (b) {
            return { el: b, text: clean(textOf(b) || b.value || b.getAttribute("aria-label") || "") };
        }).filter(function (b) { return b.text && b.text.length <= 80; }).slice(0, 60).map(function (b, i) {
            b.el.setAttribute("data-sja-nav", String(i));
            return { sel: '[data-sja-nav="' + i + '"]', text: b.text };
        });
    };
    /** Does the page ask for a resume or CV anywhere (a file box, an upload button, or the words)? A form that never mentions one has nothing to upload. */
    S.mentionsResume = function () {
        if (all("input[type=file]").length) return true;
        var t = (document.body ? document.body.innerText : "") || "";
        return /resume|\bcv\b|curriculum vitae|upload (your )?(file|document)|attach/i.test(t);
    };
    /** Scrolls to a part of the page (0 top, 1 bottom), so what loads only when seen is there. */
    S.scrollPage = function (part) { window.scrollTo(0, Math.round((document.body ? document.body.scrollHeight : 0) * part)); return true; };

    /* ───────── reading the form ───────── */
    S.detect = function (root) { return window.__sjaDetect({ root: root || null }); };

    /** What a field shows now (the laptop worker's shownText). */
    S.shown = function (key, kind) {
        var el = byKey(key)[0];
        if (!el) return "";
        if (kind === "select") { var o = el.options[el.selectedIndex]; return o && o.value !== "" ? clean(o.text) : ""; }
        if (kind === "combobox") {
            var ctl = el.closest("[class*=select__control]");
            var v = ctl && ctl.querySelector("[class*=single-value], [class*=multi-value__label]");
            if (v) return clean(v.textContent);
            if (el.tagName === "BUTTON") return textOf(el);
            var wdc = el.closest("[data-automation-id=multiselectInputContainer]");
            var wd = wdc && wdc.parentElement && wdc.parentElement.querySelector("[data-automation-id=selectedItem]");
            if (wd) return clean(wd.textContent);
            return clean(el.value);
        }
        return el.value == null ? "" : String(el.value);
    };

    /** The ATS from the address and the page's markers (the laptop worker's adapterFor). */
    S.ats = function () {
        var h = location.hostname.toLowerCase();
        if (/myworkdayjobs\.com$|myworkdaysite\.com$|workday\.com$/.test(h) || document.querySelector("[data-automation-id=jobPostingHeader], [data-automation-id=applyFlowPage]")) return "workday";
        if (/(^|\.)lever\.co$/.test(h) || document.querySelector(".application-question, form[action*='lever']")) return "lever";
        if (/ashbyhq\.com$/.test(h) || document.querySelector("[class*=ashby-application-form]")) return "ashby";
        if (/smartrecruiters\.com$/.test(h) || document.querySelector("oc-oneclick-form")) return "smartrecruiters";
        if (/greenhouse\.io$/.test(h) || /[?&]gh_jid=/.test(location.href) || document.querySelector("#application-form, #application_form, iframe#grnhse_iframe")) return "greenhouse";
        return "generic";
    };

    var APPLY_TEXT = /^\s*(apply( now| for this job)?|i['’]?m interested)\s*$/i;
    // A lone search or subscribe box is not the application form (BambooHR shows the form only after "Apply for This Job").
    var hasForm = function () { return all("form input:not([type=hidden]):not([type=search]), form textarea, form select").filter(vis).length >= 2 || all("form input[type=file]").length > 0; };
    /**
     * One step from the posting towards its form (the adapters' open()): -> {goto: url} to load, {tap: selector} to tap, or
     * {ready: true}. The Hub calls it again after each move, a few times at most.
     */
    S.prepare = function (ats) {
        var href = location.href;
        if (ats === "greenhouse" && !/greenhouse\.io$/.test(location.hostname)) {
            var fr = all("iframe").find(function (f) { return /greenhouse\.io\/(embed\/job_app|[^/]+\/jobs\/\d+)/.test(f.src || ""); });
            if (fr) return { goto: fr.src };
        }
        if (ats === "lever" && /jobs\.lever\.co\/[^/]+\/[0-9a-f-]{36}\/?$/i.test(location.origin + location.pathname)) return { goto: location.origin + location.pathname.replace(/\/?$/, "/apply") };
        if (ats === "ashby" && /jobs\.ashbyhq\.com\/[^/]+\/[0-9a-f-]{36}\/?$/i.test(location.origin + location.pathname)) return { goto: location.origin + location.pathname.replace(/\/?$/, "/application") };
        if (ats === "ashby") {
            var tab = all("[role=tab]").find(function (t) { return /application/i.test(textOf(t)) && t.getAttribute("aria-selected") !== "true" && vis(t); });
            if (tab) return { tap: mark(tab, "prep") };
        }
        if (ats === "workday") {
            var adv = all("[data-automation-id=adventureButton], a[data-uxi-element-id*=Apply_adventureButton]").find(vis);
            if (adv) return { tap: mark(adv, "prep") };
            var manual = all("[data-automation-id=applyManually]").find(vis);
            if (manual) return { tap: mark(manual, "prep") };
            return { ready: true };
        }
        if (ats === "greenhouse" && document.querySelector("#application-form, #application_form")) return { ready: true };
        if (hasForm()) return { ready: true };
        var framed = all("iframe").find(function (f) {
            return vis(f) && /^https:/.test(f.src || "") && /apply|application|career|job|recruit/i.test(f.src) && !/captcha|recaptcha|turnstile|youtube|vimeo|google\.com\/maps/i.test(f.src) && f.getBoundingClientRect().height > 300 && f.src !== href;
        });
        if (framed) return { goto: framed.src };
        var apply = all("a, button").find(function (b) { return vis(b) && APPLY_TEXT.test(textOf(b)); });
        if (apply) {
            if (apply.tagName === "A" && /^https?:/.test(apply.href) && apply.href.split("#")[0] !== href.split("#")[0]) return { goto: apply.href };
            return { tap: mark(apply, "prep") };
        }
        return { ready: true };
    };

    /** The element holding the form (the adapters' formTarget): a selector, or "" for the whole page. */
    S.root = function (ats) {
        var first = function (list) { for (var i = 0; i < list.length; i++) if (document.querySelector(list[i])) return list[i]; return ""; };
        if (ats === "greenhouse") return first(["#application-form", "#application_form"]);
        if (ats === "lever") return first(["form#application-form", ".application-form form", "form.application-form"]);
        if (ats === "workday") return first(["[data-automation-id=applyFlowPage]"]);
        if (ats === "ashby") {
            var best = "", n = 0;
            ["[class*=ashby-application-form-container]", "form", "[class*=ashby-application-form]"].forEach(function (r) {
                var el = document.querySelector(r);
                var c = el ? el.querySelectorAll("input:not([type=hidden]),textarea,select,[role=combobox]").length : 0;
                if (c > n) { n = c; best = r; }
            });
            return best;
        }
        var forms = all("form").filter(vis);
        if (forms.length === 1) { forms[0].setAttribute("data-sja-form", "1"); return "[data-sja-form='1']"; }
        return "";
    };

    S.stepName = function (ats) {
        if (ats === "workday") {
            var a = document.querySelector("[data-automation-id=progressBarActiveStep]");
            var t = a ? textOf(a).replace(/^current step \d+ of \d+\s*/i, "") : "";
            if (t) return t;
        }
        var h = all("h1, h2").find(vis);
        return (h && textOf(h)) || "Application";
    };

    /* ───────── buttons: next step vs FINAL submit ───────── */
    var FINAL_TEXT = /^\s*(submit( (my |your )?application)?|apply( now)?|send( (my )?application)?|finish|complete( application)?|confirm( and submit)?)\s*$/i;
    var LOOSE_FINAL = /^\s*(submit|apply|send|finish)\b[\w\s'&-]{0,30}$/i;
    var NOT_SUBMIT = /search|subscribe|sign ?in|sign ?up|log ?in|register|upload|attach|with (linkedin|indeed|google|seek|xing)|later|code|otp|verif|save|share|refer|alert|filter|cookie|chat|message/i;
    var NEXT_TEXT = /^\s*(next|continue|save (and|&) continue|next step|proceed|review( application)?)\s*(›|>|→)?\s*$/i;
    var SUCCESS_TEXT = /(thank(s| you) for (applying|your application|your interest)|application (has been |was )?(submitted|received|sent|complete)|we('ve| have) received your application|your application (is|has been) (in|submitted)|successfully (applied|submitted))/i;
    var btnText = function (b) { return clean(textOf(b) || b.value || b.getAttribute("aria-label") || ""); };
    var buttonsIn = function (root) {
        var scope = root ? document.querySelector(root) : document.body;
        if (!scope) return [];
        return all("button, input[type=submit], input[type=button], [role=button], a.button, a[class*=btn]", scope).filter(vis).slice(0, 60).map(function (b) { return { el: b, text: btnText(b) }; });
    };
    /** -> { next: {sel, text} | null, submit: {sel, text} | null }. A button whose text means submit is never "next". */
    S.buttons = function (ats, root) {
        var out = { next: null, submit: null };
        var pick = function (el, which) { return el ? { sel: mark(el, which), text: btnText(el) } : null; };
        if (ats === "workday") {
            var f = all("[data-automation-id=pageFooterNextButton], [data-automation-id=bottom-navigation-next-button]").find(vis);
            if (f) { var t = btnText(f); if (FINAL_TEXT.test(t)) out.submit = pick(f, "submit"); else if (NEXT_TEXT.test(t) || /continue|next|save/i.test(t)) out.next = pick(f, "next"); }
            return out;
        }
        var btns = buttonsIn(ats === "generic" ? root : "").filter(function (b) { return b.text && !/^(back|previous|cancel|remove|delete|upload|attach|clear|add( another)?|edit|×|x)$/i.test(b.text); });
        if (ats === "greenhouse") {
            var g = all("#submit_app, button[type=submit], input[type=submit]").filter(vis);
            var gs = g.find(function (b) { return /submit|apply/i.test(btnText(b)); }) || all("#submit_app, input[type=submit]").find(vis);
            out.submit = pick(gs || (btns.find(function (b) { return FINAL_TEXT.test(b.text); }) || {}).el, "submit");
            return out;                                        // one page
        }
        if (ats === "lever") {
            out.submit = pick(all("#btn-submit, button[type=submit], [data-qa=btn-submit]").find(vis) || (btns.find(function (b) { return FINAL_TEXT.test(b.text); }) || {}).el, "submit");
            return out;
        }
        if (ats === "ashby") {
            out.submit = pick(all("button").find(function (b) { return vis(b) && /^\s*submit application\s*$/i.test(btnText(b)); }) || (btns.find(function (b) { return FINAL_TEXT.test(b.text); }) || {}).el, "submit");
            return out;
        }
        var nx = btns.find(function (b) { return NEXT_TEXT.test(b.text); });
        var sb = btns.find(function (b) { return FINAL_TEXT.test(b.text); });
        // No exact wording and no next step: a button that starts "Submit / Apply / Send / Finish", or the form's own type=submit.
        if (!sb && !nx) {
            var pool = btns.length ? btns : buttonsIn("").filter(function (b) { return b.text; });
            var usable = pool.filter(function (b) { return !NOT_SUBMIT.test(b.text); });
            sb = usable.find(function (b) { return LOOSE_FINAL.test(b.text); }) ||
                usable.find(function (b) { return root && b.el.type === "submit" && b.el.closest("form") && b.el.closest("form").querySelector("input[type=file], input[type=email], textarea"); });
        }
        out.next = pick(nx && nx.el, "next");
        out.submit = pick(sb && sb.el, "submit");
        return out;
    };

    /** After the one Submit tap: proof the site took it (the adapters' confirmation), or null. */
    /** How many "application received" phrases the page already shows. Taken before the tap: only a NEW one is proof. */
    S.successCount = function () { return (bodyText(document).match(new RegExp(SUCCESS_TEXT.source, "gi")) || []).length; };
    S.confirmation = function (ats, beforeUrl, beforeCount) {
        var url = location.href, text = bodyText(document);
        var formGone = !all("form input, form textarea").some(vis);
        if (ats === "greenhouse" && /\/confirmation\b/.test(url)) return { kind: "url", url: url, text: text.slice(0, 200), applicationId: "" };
        if (ats === "lever" && /\/thanks\b/.test(url)) return { kind: "url", url: url, text: text.slice(0, 200), applicationId: "" };
        if (ats === "workday") {
            var wd = document.querySelector("[data-automation-id=applicationSubmittedPage], [data-automation-id=congratulationsPopup]");
            var wt = wd ? textOf(wd) : text;
            if (/application submitted|congratulations|successfully submitted/i.test(wt)) return { kind: "text", url: url, text: wt.slice(0, 200), applicationId: "" };
        }
        // A posting that already says "thank you for your interest" proves nothing while its form is still there unchanged.
        var fresh = S.successCount() > (beforeCount || 0) || formGone || url !== beforeUrl;
        var m = fresh ? SUCCESS_TEXT.exec(text) : null;
        var appId = /(application|reference|confirmation)\s*(id|number|no\.?|#)\s*[:#]?\s*([A-Z0-9-]{4,})/i.exec(text);
        if (ats === "ashby") {
            var ashbyGone = !all("[class*=ashby-application-form] input").some(vis);
            if (ashbyGone && m) return { kind: "unmounted", url: url, text: text.slice(Math.max(0, m.index - 20), m.index + 160), applicationId: "" };
        }
        if (m) return { kind: url !== beforeUrl ? "url" : "text", url: url, text: text.slice(Math.max(0, m.index - 40), m.index + 160), applicationId: appId ? appId[3] : "" };
        if (formGone && url !== beforeUrl && /(thank|confirm|success|submitted|complete)/i.test(url)) return { kind: "url", url: url, text: text.slice(0, 160), applicationId: appId ? appId[3] : "" };
        return null;
    };
    // Ashby draws its form without a <form> element, so its own container counts too: an error there must not be lost.
    /** For the log, shortly after the Submit tap: whether the button reacted. */
    S.afterTap = function (sel) {
        var el = document.querySelector(sel);
        if (!el) return "the button is gone";
        return "button \"" + clean(el.textContent || el.value || "").slice(0, 40) + "\"" + (el.disabled || el.getAttribute("aria-disabled") === "true" ? " (disabled)" : "") + ", page " + location.pathname.slice(0, 60);
    };
    S.formStill = function () { return all("form input, form textarea, [class*=ashby-application-form] input, [class*=ashby-application-form] textarea").filter(vis).length; };
    /** What the page says after a tap that brought no confirmation: its alerts and error boxes, for the record. */
    S.pageSays = function () {
        var seen = [];
        // Some sites (Greenhouse) email a code to check a person is applying: that is for you, never for the tablet.
        var code = /[^.\n]*(verification|security) code was (sent|emailed)[^.\n]*(\.[a-z]+)*[^.\n]*/i.exec(document.body ? document.body.innerText : "");
        if (code) seen.push(clean(code[0]));
        all("[role=alert], [role=status], [aria-live=assertive], [class*=error], [class*=Error], [class*=failure], [class*=blocked]").filter(vis).forEach(function (el) {
            var t = clean(el.innerText || "");
            if (t.length > 3 && t.length < 400 && seen.indexOf(t) < 0) seen.push(t);
        });
        return seen.slice(0, 3).join(" | ");
    };

    /* ───────── what stops a run (the laptop worker's pageChecks) ───────── */
    var AUTH_HOST = /^(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|www\.facebook\.com|secure\.indeed\.com|[^/]*\.okta\.com|[^/]*\.auth0\.com|login\.[^/]+)$/i;
    var AUTH_PATH = /(^|\/)(login|log-in|signin|sign-in|sign_in|authwall|checkpoint|uas\/login|nlogin|oauth2?|sso|auth\/(login|signin)|account\/(login|signin|create|register)|candidate\/(login|register)|register)(\/|$|\?|\.)/i;
    var loginWall = function () {
        if (AUTH_HOST.test(location.host)) return "the sign-in page of " + location.host;
        if (/linkedin\.com$/i.test(location.host) && /^\/(authwall|login|checkpoint|uas|signup)/i.test(location.pathname)) return "LinkedIn sign-in";
        var SIGN_ACTION = /^(sign ?in|log ?in|login|sign in to (apply|continue)|log ?in to (apply|continue)|login to apply|create (an |your )?account|create account to apply|register( now)?|register to apply|sign up( to apply)?|(continue|sign in|log in|sign up|login) with (google|linkedin|microsoft|apple|facebook|github|email|indeed|seek|your email)|use (my |your )?email( instead)?|forgot( your)? password\??|send (me )?(a )?(magic|login|sign[- ]in) link)$/i;
        var SIGN_HEAD = /^(sign ?in|log ?in|login|welcome back|create (an |your )?account|sign up|register|candidate (login|sign ?in|portal)|sign in to (apply|continue|your account)|log ?in to (apply|continue|your account)|already have an account\??|your session (has )?expired|session expired)\b/i;
        var EXPIRED = /(your session (has )?(expired|timed out)|please (sign|log) ?in again|you (have been|were) (signed|logged) out)/i;
        var label = function (el) { return clean(el.innerText || el.value || el.getAttribute("aria-label") || ""); };
        var fieldsIn = function (scope) {
            return all("input, textarea, select", scope).filter(function (x) {
                var t = (x.type || "").toLowerCase();
                return (["hidden", "submit", "button", "image", "reset", "search"].indexOf(t) < 0 && vis(x)) || (t === "file" && x.closest("label, div") && vis(x.closest("label, div")));
            });
        };
        var identity = function (x) { return /(e-?mail|user ?name|login|phone|mobile)/i.test([x.getAttribute("type"), x.getAttribute("name"), x.id, x.getAttribute("autocomplete"), x.getAttribute("placeholder"), x.getAttribute("aria-label"), x.labels && x.labels[0] ? x.labels[0].textContent : ""].join(" ")); };
        var judge = function (scope, where) {
            var actions = all("button, a, [role=button], input[type=submit]", scope).filter(vis).map(label).filter(function (t) { return t && t.length < 60; });
            var heads = all("h1, h2, h3, legend, [role=heading], [class*=title i]", scope).filter(vis).map(label).filter(function (t) { return t && t.length < 80; });
            var signActions = actions.filter(function (t) { return SIGN_ACTION.test(t); });
            var signHead = heads.find(function (t) { return SIGN_HEAD.test(t); });
            if (!signActions.length && !signHead) return "";
            var fields = fieldsIn(scope);
            var appFields = fields.filter(function (x) { return !identity(x) && ["checkbox", "radio"].indexOf((x.type || "").toLowerCase()) < 0; });
            if (appFields.length) return "";
            if (signHead) return where + '"' + signHead.slice(0, 40) + '"';
            if (fields.length || /with (google|linkedin|microsoft|apple|facebook|github|indeed|email|your email)/i.test(signActions.join(" ")) || /to apply|magic|password/i.test(signActions.join(" "))) return where + '"' + signActions[0] + '"';
            return "";
        };
        var dialogs = all("[role=dialog], [aria-modal=true], dialog[open], .modal.show, .modal.in, [class*=modal][class*=open]").filter(vis);
        for (var i = 0; i < dialogs.length; i++) {
            var w = judge(dialogs[i], "a sign-in pop-up: ");
            if (w) return w;
            if (EXPIRED.test(clean(dialogs[i].innerText))) return "the session expired";
        }
        if (EXPIRED.test(bodyText(document)) && fieldsIn(document).filter(function (x) { return !identity(x); }).length === 0) return "the session expired";
        var why = judge(document, "");
        if (why) return why;
        var f = fieldsIn(document);
        if (AUTH_PATH.test(location.pathname + location.search) && f.every(identity) && f.length <= 2 && !document.querySelector("input[type=file]")) return "a sign-in address (" + location.pathname.slice(0, 40) + ")";
        return "";
    };
    S.blockers = function () {
        var out = [];
        var add = function (kind, text, fatal) { out.push({ kind: kind, text: text, fatal: fatal }); };
        var challenge = all("iframe[src*='hcaptcha.com'], iframe[title*='hCaptcha' i], iframe[src*='recaptcha'][src*='bframe'], iframe[title='reCAPTCHA'], iframe[src*='challenges.cloudflare.com'], .cf-turnstile, #px-captcha, [data-sja-test=captcha]").some(function (el) {
            if (!vis(el)) return false;
            if (el.closest(".grecaptcha-badge") || /[?&]size=invisible/.test(el.getAttribute("src") || "")) return false;
            var r = el.getBoundingClientRect();
            return r.right > 0 && r.bottom > 0 && r.width > 60 && r.height > 50;
        });
        if (challenge || visibleText(/(verify you are human|i'?m not a robot|complete the security check|^\s*security check\s*$|checking (if the site connection is secure|your browser)|press (and|&) hold)/i)) add("captcha", "A CAPTCHA / human check is on the page: only you can complete it.", true);
        else if (document.querySelector(".grecaptcha-badge, iframe[src*='recaptcha/enterprise'], script[src*='recaptcha']")) add("captcha_invisible", "The site uses an invisible CAPTCHA: Submit may ask you to solve a challenge.", false);
        var pw = all("input[type=password]").some(vis);
        var wall = pw ? "a password box" : all("[data-automation-id=signInContent], [data-automation-id=createAccountLink], [data-automation-id=signInLink]").some(vis) ? "Workday sign-in" : loginWall();
        if (wall) add("login_required", "The site asks you to sign in or create an account first (" + wall + "). Sign in yourself, or apply on the site.", true);
        if (visibleText(/(two[- ]factor|2-step verification|two[- ]step verification|multi[- ]factor|authenticator app|security key|approve (the )?sign[- ]in request)/i)) add("mfa", "The site asks for two-step verification: only you can complete it.", true);
        if (all("input[autocomplete=one-time-code]").some(vis) || visibleText(/(enter (the )?(\d-digit )?(verification|security|one[- ]time|otp) code|we('ve| have) (sent|emailed|texted) (you )?(a|an) (\d-digit )?(code|otp|verification|link)|(verification|security|one[- ]time|otp) code (was|has been) (sent|emailed)|check your (email|inbox) for (a|the) (code|link)|verify your email( address)? to continue|enter (the )?otp)/i)) add("email_code", "The site wants a code or link sent to your email or phone.", true);
        if (visibleText(/(access (is )?(temporarily )?(restricted|denied|blocked)|unusual (activity|traffic) from your (device|network|computer)|automated (\(bot\) )?(activity|queries|requests)|request (was )?blocked|you have been blocked)/i)) add("access_denied", "The site's bot protection blocked the browser: apply yourself on the site.", true);
        if (visibleText(/(you('ve| have) already applied|already submitted an application|duplicate application|application already exists)/i)) add("already_applied", "The site says you already applied.", true);
        if (visibleText(/(you('ve| have)? (reached|exceeded|hit) (the |your )?(maximum|max|limit)|(application )?limit (has been |was )?reached|maximum number of applications (has been |was )?reached|you cannot (submit|apply)( to| for)? (any )?more|no (more|further) applications (can|may) be (submitted|accepted)|you have already (submitted|applied (to|for)) \d+)/i)) add("application_cap", "The site's application limit was reached.", true);
        else if (visibleText(/(application limits?\s*:|(no more than|maximum of|up to|limit of) \d+ (applications|roles|positions)|limits the number (and frequency )?of applications)/i)) add("application_policy", "The company limits how many applications you may send (see its note on the form): prefer your best-matching role there.", false);
        if (visibleText(/(no longer (accepting applications|available|open)|this (job|position|posting) (has been )?(closed|filled|expired)|job not found|posting (is )?closed)/i)) add("closed", "The posting is closed.", true);
        if (visibleText(/^(404|page not found|something went wrong|an error (has )?occurred)\b/i)) add("error_page", "The site shows an error page.", true);
        return out;
    };
    /** Brings the code box or the CAPTCHA into view, for the picture you are shown. */
    S.showHelp = function () {
        var el = all("input[autocomplete=one-time-code], iframe[src*='recaptcha'][src*='bframe'], iframe[title='reCAPTCHA'], iframe[src*='hcaptcha.com'], iframe[src*='challenges.cloudflare.com'], .cf-turnstile, #px-captcha, input[name*=code i], input[id*=code i], input[id*=otp i]").filter(vis)[0];
        if (el) try { el.scrollIntoView({ block: "center" }); } catch (e) { el.scrollIntoView(); }
        return Boolean(el);
    };
    // Things a site puts in the way of Submit: a cookie banner over the button, and a "Country code" box left empty (Keka forms).
    S.dismissCookies = function () {
        var n = 0, tap = function (el) { if (el && vis(el)) { try { el.click(); n++; } catch (e) {} } };
        tap(document.querySelector("#onetrust-reject-all-handler"));
        if (!n) all("button, a, [role=button]").filter(vis).some(function (b) {
            var t = clean(b.textContent || b.value || "");
            if (/^(reject all|reject|decline|decline all|deny|only necessary|necessary only|use necessary cookies only|continue without accepting)$/i.test(t)) { tap(b); return true; }
            return false;
        });
        if (!n) tap(document.querySelector("#onetrust-accept-btn-handler, #accept-recommended-btn-handler, .cookie-accept, [id*=cookie][id*=accept]"));
        all(".onetrust-pc-dark-filter, #onetrust-consent-sdk .ot-fade-in").forEach(function (el) { if (el.className && /dark-filter/.test(String(el.className))) { try { el.style.display = "none"; n++; } catch (e) {} } });
        return n;
    };
    var DIAL_LABEL = /(country|dial(l)?ing|phone|mobile|isd|std)\s*code|calling code/i;
    var INDIA = /(\+\s?91\b|\(\s?\+?91\s?\)|\bindia\b)/i;
    var labelText = function (el) {
        var t = [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("name"), el.id].join(" ");
        if (el.labels && el.labels[0]) t += " " + textOf(el.labels[0]);
        var up = el.closest("label"); if (up) t += " " + textOf(up);
        var p = el.parentElement;
        for (var i = 0; p && i < 3; i++, p = p.parentElement) { var l = p.querySelector("label"); if (l) { t += " " + textOf(l); break; } }
        return t;
    };
    var dialTargets = function () {
        return all("select, input, [role=combobox], [aria-haspopup=listbox], button").filter(function (el) {
            return DIAL_LABEL.test(labelText(el)) && !/mobile number|phone number|^tel$/i.test(String(el.type || "")) && el.type !== "tel";
        });
    };
    /** "ok" nothing to do, "set" a <select> was set to India (+91), "opened" a custom list was opened (then pickDialCode), "none" no such box. */
    S.fixDialCode = function () {
        var t = dialTargets();
        for (var i = 0; i < t.length; i++) {
            var el = t[i];
            if (el.tagName === "SELECT") {
                var cur = el.options[el.selectedIndex];
                if (cur && INDIA.test(cur.text) && el.value) return "ok";
                for (var j = 0; j < el.options.length; j++) if (INDIA.test(el.options[j].text)) {
                    el.value = el.options[j].value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "set";
                }
                continue;
            }
            if (!vis(el)) continue;
            var shown = clean((el.value || "") + " " + (el.textContent || ""));
            if (INDIA.test(shown)) return "ok";
            try { el.scrollIntoView({ block: "center" }); el.focus(); el.click(); } catch (e) {}
            window.__sjaDial = el;
            return "opened";
        }
        return "none";
    };
    S.pickDialCode = function () {
        var items = all("[role=option], li, [class*=option], [class*=item]").filter(vis).filter(function (e) { return INDIA.test(clean(e.textContent || "")) && clean(e.textContent || "").length < 60; });
        if (!items.length && window.__sjaDial) { try { window.__sjaDial.value = "India"; window.__sjaDial.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) {} return false; }
        try { items[0].click(); return true; } catch (e) { return false; }
    };
    S.errors = function () {
        var out = [];
        var push = function (t) { if (t && t.length < 300 && !/^\s*(show|see|read|view)\s+(more|less|all)\b/i.test(t) && out.indexOf(t) < 0) out.push(t); };   // "Show more" / "See more" links are not errors
        all("[role=alert], [aria-live=assertive], .error, .error-message, .field-error, .invalid-feedback, [class*=error-text], [class*=errorMessage], [data-automation-id=errorMessage], [id$=-error], [class*=_error]").forEach(function (el) {
            var r = el.getBoundingClientRect(), cs = getComputedStyle(el);
            if (r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none") push(textOf(el));
        });
        all("[aria-invalid=true]").forEach(function (el) {
            var r = el.getBoundingClientRect();
            if (!(r.width > 0 && r.height > 0)) return;
            var id = el.getAttribute("aria-describedby") || el.getAttribute("aria-errormessage");
            var d = id ? document.getElementById(id.split(" ")[0]) : null;
            var lab = el.labels && el.labels[0];
            push(textOf(d) || ((lab ? textOf(lab) : "") || el.getAttribute("name") || "A field") + " is invalid");
        });
        // What the page itself shows: a dialing code other than +91, a wrong country or a half-made self-description is an error.
        all(".iti__selected-dial-code, .iti__selected-flag, .iti__selected-country, .select__single-value, select, [class*=singleValue], [class*=dial-code], [class*=dialCode]").forEach(function (el) {
            if (!vis(el) && el.tagName !== "SELECT") return;
            var t = el.tagName === "SELECT" ? textOf(el.options[el.selectedIndex]) : (el.getAttribute("title") || textOf(el));
            var m = /\+\s?(\d{1,4})\b/.exec(t || "");
            if (m && m[1] !== "91") push("The form shows dialing code +" + m[1] + " instead of +91");
            if (/^afghanistan\b/i.test(t || "")) push("The form shows Afghanistan");
            if (/prefer to self.?describe/i.test(t || "")) push("The form shows a self-description you did not give");
        });
        return out.slice(0, 30);
    };

    /* ───────── choices: the form's own option for an answer (the laptop worker's options.ts) ───────── */
    S.rangeOf = function (option) {
        var o = norm(option), m = /(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/.exec(o);
        if (m) return { lo: Number(m[1]), hi: Number(m[2]), hiOpen: false };
        m = /(\d+(?:\.\d+)?)\s*\+|(?:more than|over|above|at least|greater than)\s*(\d+(?:\.\d+)?)/.exec(o);
        if (m) return { lo: Number(m[1] != null ? m[1] : m[2]), hi: Infinity, hiOpen: false };
        m = /(?:less than|under|below|fewer than|<)\s*(\d+(?:\.\d+)?)/.exec(o);
        if (m) return { lo: 0, hi: Number(m[1]), hiOpen: true };
        return null;
    };
    var DEGREES = [
        { re: /^(mba|m\.?\s?b\.?\s?a\.?|pgdm|master of business)/, want: [/m\.?b\.?a|business administration/, /master/], alt: ["Master of Business", "MBA", "Master"] },
        { re: /^(ph\.?\s?d|doctor(ate)? of philosophy|doctorate)/, want: [/ph\.?\s?d|doctor of philosophy|doctorate/], alt: ["Doctor of Philosophy", "PhD"] },
        { re: /^(b\.?\s?(tech|e|sc|s|a|com|ca|ba|arch|des|pharm|eng)\b\.?|btech|bsc|bca|bba|bcom|bachelor|undergraduate|graduate degree in)/, want: [/^bachelor'?s( degree)?$/, /bachelor/], alt: ["Bachelor"] },
        { re: /^(m\.?\s?(tech|e|sc|s|a|com|ca|phil|eng)\b\.?|mtech|msc|mca|master|postgraduate|post graduate)/, want: [/^master'?s( degree)?$/, /master/], alt: ["Master"] },
        { re: /^(diploma|polytechnic)/, want: [/diploma/], alt: ["Diploma"] },
        { re: /^(high school|12th|hsc|higher secondary|senior secondary|class xii)/, want: [/high school|secondary/], alt: ["High School"] }
    ];
    var CITY = { gurugram: "gurgaon", gurgaon: "gurugram", bengaluru: "bangalore", bangalore: "bengaluru" };
    var cityAlias = function (v) { var head = v.split(",")[0].trim(); return CITY[head] ? CITY[head] + v.slice(head.length) : ""; };
    S.matchOption = function (value, options, label) {
        // A nationality list may name countries: "Indian" is picked as "India", never as "British Indian Ocean Territory".
        if (/nationality|citizen/i.test(label || "") && norm(value) === "indian") {
            var country = (options || []).find(function (o) { return norm(o) === "india"; });
            if (country) return country;
        }
        var found = matchOne(value, options, label), other = found ? "" : cityAlias(norm(value));
        return other ? matchOne(other, options, label) : found;
    };
    var matchOne = function (value, options, label) {
        var v = norm(value);
        label = label || "";
        if (!v || !options || !options.length) return null;
        var opts = options.map(function (o) { return { raw: o, n: norm(o) }; }).filter(function (o) { return o.n; });
        var exact = opts.find(function (o) { return o.n === v; });
        if (exact) return exact.raw;
        var word = new RegExp("(^|[^a-z0-9])" + esc(v) + "([^a-z0-9]|$)");
        var starts = opts.find(function (o) { return o.n.indexOf(v) === 0 && word.test(o.n) && !/^\d/.test(v); }) || opts.find(function (o) { return v.indexOf(o.n) === 0 && new RegExp("^" + esc(o.n) + "([^a-z0-9]|$)").test(v); });
        if (starts) return starts.raw;
        if (/^\d+(\.\d+)?$/.test(v)) {
            var n = Number(v);
            var ranged = opts.map(function (o) { return { raw: o.raw, r: S.rangeOf(o.n) }; }).filter(function (o) { return o.r; });
            if (ranged.length >= 2) {
                var inside = ranged.filter(function (o) { return n >= o.r.lo && (o.r.hiOpen ? n < o.r.hi : n <= o.r.hi); });
                if (inside.length) return inside.sort(function (a, b) { return b.r.lo - a.r.lo; })[0].raw;
                return null;
            }
        }
        var deg = DEGREES.find(function (x) { return x.re.test(v); });
        if (deg) {
            for (var i = 0; i < deg.want.length; i++) { var w = deg.want[i]; var o = opts.find(function (x) { return w.test(x.n); }); if (o) return o.raw; }
        }
        if (/school|university|college|institut|alma mater/i.test(label)) {
            var close = opts.find(function (o) { return word.test(o.n) && v.length >= 6; });
            if (close) return close.raw;
            var other = opts.find(function (o) { return /^other\b/.test(o.n); });
            return other ? other.raw : null;
        }
        var contains = v.length >= 2 && !/^\d+$/.test(v) ? opts.find(function (o) { return word.test(o.n); }) : null;
        return contains ? contains.raw : null;
    };
    S.searchAlternatives = function (value, label) {
        var v = norm(value), out = [];
        var d = DEGREES.find(function (x) { return x.re.test(v); });
        if (d) out = out.concat(d.alt);
        if (cityAlias(v)) out.push(cityAlias(v).split(",")[0]);
        if (/school|university|college|institut|alma mater/i.test(label || "")) out.push("Other");
        if (/nationality|citizen/i.test(label || "") && v === "indian") out.push("India");
        return out;
    };

    /* ───────── changing a value (scripted; the Hub types for real when a field ignores this) ───────── */
    var nativeSet = function (el, value) {
        var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        var d = Object.getOwnPropertyDescriptor(proto, "value");
        if (d && d.set) d.set.call(el, value); else el.value = value;
    };
    var fire = function (el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); };
    /** A text / number / native date box: sets the value the way React notices, then reads it back. */
    S.setText = function (key, value) {
        var el = byKey(key)[0];
        if (!el) return null;
        el.focus();
        nativeSet(el, ""); fire(el, "input");
        nativeSet(el, value); fire(el, "input"); fire(el, "change");
        el.dispatchEvent(new FocusEvent("blur")); el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        return el.value == null ? "" : String(el.value);
    };
    /** Before real typing: focus the box and select what it holds (the Hub's Delete key then empties it). -> its selector. */
    S.focusKey = function (key) {
        var el = byKey(key)[0];
        if (!el) return null;
        try { el.scrollIntoView({ block: "center", behavior: "instant" }); } catch (e) { }
        el.focus();
        try { el.select(); } catch (e) { try { el.setSelectionRange(0, String(el.value || "").length); } catch (e2) { } }
        return '[data-sja-key="' + CSS.escape(key) + '"]';
    };
    S.blur = function (key) { var el = byKey(key)[0]; if (el) el.blur(); return true; };
    S.value = function (key) { var el = byKey(key)[0]; return el ? String(el.value == null ? "" : el.value) : ""; };
    /** A native <select>: the option with this text (or value), else the option that means the same. -> {ok, shown, alt} */
    S.setSelect = function (key, value, label) {
        var el = byKey(key)[0];
        if (!el) return { ok: false, shown: "", note: "the dropdown is gone" };
        var opts = Array.prototype.slice.call(el.options);
        var o = opts.find(function (x) { return norm(x.text) === norm(value) || x.value === value; });
        var alt = "";
        if (!o) {
            var texts = opts.filter(function (x, i) { return !(x.value === "" && i === 0); }).map(function (x) { return clean(x.text); });
            alt = S.matchOption(value, texts, label) || "";
            if (!alt) return { ok: false, shown: S.shown(key, "select"), note: 'no option "' + value + '"' };
            o = opts.find(function (x) { return clean(x.text) === alt; });
        }
        el.focus();
        nativeSet(el, o.value); o.selected = true;
        fire(el, "input"); fire(el, "change");
        el.blur();
        var shown = S.shown(key, "select");
        var want = alt || clean(o.text);
        return { ok: norm(shown) === norm(want), shown: shown, note: alt ? '"' + value + '" is listed as "' + alt + '"' : norm(shown) === norm(want) ? "" : 'selected "' + shown + '"' };
    };
    var labelEl = function (box) {
        if (box.id) { var l = document.querySelector('label[for="' + CSS.escape(box.id) + '"]'); if (l && vis(l)) return l; }
        return box.closest("label") || box.parentElement;
    };
    /**
     * Radio buttons / a list of checkboxes. Several choices are separated by commas, unless an option's own text has commas.
     * -> {ok, shown, taps: [selectors the Hub must tap because a scripted click did not stick]}
     */
    S.setChoice = function (key, kind, value, options) {
        var els = byKey(key), wanted;
        var whole = (options || []).filter(function (o) { return norm(o) && new RegExp("(^|[,;]\\s*)" + esc(norm(o)) + "(\\s*[,;]|$)").test(norm(value)); });
        wanted = kind === "radio" ? [value] : whole.length ? whole : value.split(/\s*[,;]\s*/).filter(Boolean);
        var taps = [], picked = 0;
        els.forEach(function (box, i) {
            var lab = norm((options || [])[i] || "");
            if (!wanted.some(function (w) { return norm(w) === lab; })) return;
            picked++;
            if (!box.checked) box.click();
            if (!box.checked) taps.push(mark(labelEl(box), "choice" + i));
        });
        var checked = els.map(function (b, i) { return b.checked ? (options || [])[i] : null; }).filter(function (x) { return x != null; });
        var ok = wanted.every(function (w) { return checked.some(function (c) { return norm(c) === norm(w); }); });
        return { ok: ok, shown: checked.join(", "), taps: taps, note: ok ? "" : picked ? "the page did not keep the choice" : 'no option "' + value + '"' };
    };
    S.choiceShown = function (key, options) {
        return byKey(key).map(function (b, i) { return b.checked ? (options || [])[i] : null; }).filter(function (x) { return x != null; }).join(", ");
    };
    /** One checkbox. -> {ok, shown, tap} */
    S.setCheckbox = function (key, on) {
        var el = byKey(key)[0];
        if (!el) return { ok: false, shown: "", tap: null };
        if (el.checked !== on) el.click();
        return { ok: el.checked === on, shown: el.checked ? "Yes" : "No", tap: el.checked === on ? null : mark(labelEl(el), "check") };
    };
    S.checked = function (key) { var el = byKey(key)[0]; return Boolean(el && el.checked); };
    /** Yes / No buttons (Ashby). -> {ok, shown, tap} */
    S.pressButton = function (key, value) {
        var box = byKey(key)[0];
        if (!box) return { ok: false, shown: "", tap: null };
        var btn = all("button", box).find(function (b) { return norm(textOf(b)) === norm(value); });
        if (!btn) return { ok: false, shown: "", tap: null, note: 'no button "' + value + '"' };
        var pressed = function () { return btn.getAttribute("aria-pressed") === "true" || /selected|active|isSelected|_active/i.test(btn.className); };
        if (pressed()) return { ok: true, shown: value, tap: null };
        // React redraws just after the click, not during it (seen on Ashby): the Hub's next look (buttonPressed) sees it.
        // No tap here: a second press on top of the click is what undid the choice.
        btn.click();
        return { ok: pressed(), shown: pressed() ? value : "", tap: null };
    };
    S.buttonPressed = function (key, value) {
        var box = byKey(key)[0];
        var btn = box && all("button", box).find(function (b) { return norm(textOf(b)) === norm(value); });
        return Boolean(btn && (btn.getAttribute("aria-pressed") === "true" || /selected|active|isSelected|_active/i.test(btn.className)));
    };

    /* ───────── dropdowns that only list their options while open ───────── */
    /** What the Hub taps to open a custom dropdown. */
    S.control = function (key, widget) {
        var el = byKey(key)[0];
        if (!el) return null;
        if (widget === "react-select") { var c = el.closest("[class*=select__control]"); if (c) return mark(c, "control"); }
        return '[data-sja-key="' + CSS.escape(key) + '"]';
    };
    var OPTION_SEL = "[role=listbox] [role=option], [data-automation-id=promptOption], [class*=select__option]";
    /** The open dropdown's options, marked for tapping. */
    S.options = function () {
        var out = [];
        all(OPTION_SEL).filter(vis).slice(0, 200).forEach(function (o, i) { o.setAttribute("data-sja-opt", String(i)); out.push(textOf(o)); });
        return out;
    };
    /** The best option of the open dropdown for an answer (exact, then "starts with" as a word, …, then the matcher). -> {sel, text} */
    S.best = function (value, label) {
        var opts = all(OPTION_SEL).filter(vis).slice(0, 200);
        var want = norm(value);
        var word = new RegExp("(^|[^a-z0-9])" + esc(want) + "([^a-z0-9]|$)");
        var best = null;
        opts.forEach(function (o, i) {
            if (best && best.score === 4) return;
            var raw = textOf(o), t = norm(raw);
            // "India" must pick "India +91", not "British Indian Ocean Territory +246".
            var score = t === want ? 4 : t.indexOf(want) === 0 && word.test(t) ? 3 : t.indexOf(want) === 0 ? 2 : word.test(t) ? 1.5 : want.length > 3 && t.indexOf(want) >= 0 ? 1 : 0;
            if (score && (!best || score > best.score)) best = { i: i, score: score, text: raw };
        });
        var other = cityAlias(want);
        if (!best && other) opts.forEach(function (o, i) { var raw = textOf(o); if (!best && norm(raw).indexOf(other.split(",")[0]) === 0) best = { i: i, score: 2, text: raw }; });
        if (!best && label && opts.length) {
            var texts = opts.map(textOf);
            var m = S.matchOption(value, texts, label);
            if (m) best = { i: texts.indexOf(m), score: 1, text: m };
        }
        if (!best) return null;
        opts.forEach(function (o, i) { o.setAttribute("data-sja-opt", String(i)); });
        return { sel: '[data-sja-opt="' + best.i + '"]', text: best.text };
    };
    S.clearCombo = function (key) {
        var el = byKey(key)[0];
        if (!el) return false;
        el.focus(); nativeSet(el, ""); fire(el, "input");
        return true;
    };

    /* ───────── Lever's location search ───────── */
    S.leverItems = function (key) {
        var el = byKey(key)[0];
        if (!el || !el.parentElement) return [];
        return all(".dropdown-location", el.parentElement).map(function (x, i) { x.setAttribute("data-sja-loc", String(i)); return clean(x.innerText); });
    };
    S.leverPicked = function (key) {
        var el = byKey(key)[0];
        if (!el) return { shown: "", picked: "" };
        var hidden = el.parentElement && el.parentElement.querySelector("input[name=selectedLocation]");
        return { shown: String(el.value || ""), picked: hidden ? String(hidden.value || "") : "" };
    };

    /* ───────── date pickers ───────── */
    S.calendarChoice = function () {
        var d = document.querySelector(".react-datepicker__day--selected, .react-datepicker__day[aria-selected=true]");
        return d ? d.getAttribute("aria-label") || "" : "";
    };

    /* ───────── the resume ───────── */
    /** Attaches the resume to a file input (like a file picked by hand) and tells the page. -> the file names the input holds. */
    S.upload = function (key, b64, name, mime) {
        var el = byKey(key)[0];
        if (!el) return [];
        var bin = atob(b64), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var dt = new DataTransfer();
        dt.items.add(new File([bytes], name, { type: mime || "application/pdf" }));
        el.files = dt.files;
        fire(el, "input"); fire(el, "change");
        return Array.prototype.map.call(el.files || [], function (f) { return f.name; });
    };
    S.held = function (key) { var el = byKey(key)[0]; return el ? Array.prototype.map.call(el.files || [], function (f) { return f.name; }) : []; };
    /** After the upload: is the file's name on the page, did the site refuse it, is it still uploading? */
    S.uploadState = function (name) {
        var stem = name.replace(/\.[a-z0-9]+$/i, "");
        var nodes = all("body *").filter(function (el) { return el.children.length === 0 && vis(el); });
        var shownEl = nodes.find(function (el) { var t = textOf(el); return t.indexOf(name) >= 0 || (stem.length >= 4 && t.indexOf(stem) >= 0); });
        var failed = visibleText(/(upload failed|file (is )?too large|unsupported file|invalid file type|could not upload)/i);
        var busy = false;
        if (shownEl) {
            var box = shownEl;
            for (var k = 0; k < 4 && box.parentElement; k++) box = box.parentElement;
            busy = all("[role=progressbar], [aria-busy=true], [class*=spinner], [class*=Spinner], [aria-label*=Loading i], [class*=uploading]", box).some(vis);
        } else busy = all("[aria-busy=true], [class*=uploading], [data-automation-id=loadingSpinner]").some(vis);
        return { shown: Boolean(shownEl), failed: failed, busy: busy };
    };

    return "ready";
})();
