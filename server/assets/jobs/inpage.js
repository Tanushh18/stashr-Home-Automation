/*
 * Universal form detection, run INSIDE the page (page.evaluate). Plain JavaScript on purpose: it is sent to the browser as text, so no
 * build tool may rewrite it. It finds every fillable control under `root`, works out its label, kind, options and whether it is required,
 * and marks it with data-sja-key so the worker can find it again. It reads the page; it never changes a value.
 *
 * Labels, in order: aria-labelledby, <label for>, a wrapping <label>, aria-label, the group's <legend> / role=group label, the nearest
 * label-like text before the control in its own question container, placeholder, name.
 * Bot traps: text inputs hidden with CSS (off-screen, zero size, invisible) or named like a trap ("beecatcher", "honeypot") are reported
 * as honeypot fields so they are never filled.
 */
(function detectFields(opts) {
    opts = opts || {};
    var root = (opts.root && document.querySelector(opts.root)) || document.body;
    var clean = function (s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); };
    var textOf = function (el) { return el ? clean(el.innerText != null && el.innerText !== "" ? el.innerText : el.textContent) : ""; };
    var TRAP = /beecatcher|honeypot|honey_pot|hp[_-]|bot[_-]?trap|leave[_-]?(this[_-]?)?blank|do[_-]?not[_-]?fill/i;
    var PLACEHOLDER_OPTION = /^(select|choose|please select|please choose|--|—|select one|select\.\.\.|none selected)/i;

    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        var r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        if (r.right + window.scrollX < 0 || r.bottom + window.scrollY < 0) return false;
        return true;
    }
    /** A control styled away but still usable (custom radios / checkboxes / file buttons): visible if its label is. */
    function proxyVisible(el) {
        if (isVisible(el)) return true;
        var lab = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest("label");
        if (lab && isVisible(lab)) return true;
        var box = el.parentElement;
        for (var i = 0; i < 3 && box; i++, box = box.parentElement) if (isVisible(box) && box.querySelectorAll("input,select,textarea").length <= 3) return true;
        return false;
    }
    /** The label's VISIBLE words only, without its controls: hidden helper texts ("No location found", "Loading") are not the question. */
    function textWithout(container, el) {
        var skip = "input,select,textarea,button,option,[role=listbox],[aria-hidden=true],.sr-only-skip";
        var parts = [];
        var w = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        for (var n = w.nextNode(); n; n = w.nextNode()) {
            var p = n.parentElement;
            if (!p || !clean(n.textContent)) continue;
            if (p.closest(skip) && container.contains(p.closest(skip))) continue;
            if (typeof p.checkVisibility === "function" && !p.checkVisibility({ checkVisibilityCSS: true })) continue;
            parts.push(n.textContent);
        }
        return clean(parts.join(" "));
    }
    // Ashby keeps a hidden checkbox (tabindex -1) inside its Yes/No buttons for its own state: that one does not count as an input.
    function helperInput(x) { return x.type === "checkbox" && (x.tabIndex < 0 || x.getClientRects().length === 0 || getComputedStyle(x).opacity === "0"); }
    function hasRealInput(p) { return Array.prototype.some.call(p.querySelectorAll("input,select,textarea"), function (x) { return !helperInput(x); }); }
    var CONTROL_SEL = "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),select,textarea,[role=combobox],button[aria-haspopup=listbox]";
    function controlsIn(el) { return Array.prototype.filter.call(el.querySelectorAll(CONTROL_SEL), function (x) { return proxyVisible(x); }); }

    // Button words used as labels of file inputs ("Attach", "Upload"): they say nothing about which document is wanted.
    var GENERIC = /^(attach|attach file|upload|upload file|browse|choose( a)? file|select files?|add( a)? file|dropbox|google drive|enter manually|paste|or)$/i;
    function containerLabel(el, groupMembers) {
        var node = el.parentElement;
        for (var depth = 0; depth < 6 && node && node !== root.parentElement; depth++, node = node.parentElement) {
            var ctrls = controlsIn(node).filter(function (x) { return groupMembers.indexOf(x) < 0; });
            if (ctrls.length > 0) return "";      // this container already holds another question: its text is not ours
            var cands = node.querySelectorAll("label, legend, [class*=label], [class*=Label], [data-automation-id*=label], h3, h4, h5, p, span, div");
            var best = "", bestEl = null;
            for (var i = 0; i < cands.length; i++) {
                var c = cands[i];
                if (bestEl && bestEl.contains(c)) continue;                     // a part of the label already chosen ("*", an icon)
                if (c.contains(el) || groupMembers.some(function (m) { return c.contains(m); })) continue;
                if (!(c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
                if (c.querySelector("input,select,textarea")) continue;
                var t = textOf(c);
                if (t && !GENERIC.test(t) && /[A-Za-z\u00C0-\u024F\u0900-\u097F]/.test(t) && t.length <= 300 && c.children.length <= 4) { best = t; bestEl = c; }   // the last label-like text before the control
            }
            if (best) return best;
        }
        return "";
    }
    function labelFor(el, groupMembers) {
        groupMembers = groupMembers || [el];
        var by = clean(el.getAttribute("aria-labelledby"));
        if (by) { var t = clean(by.split(" ").map(function (id) { return textOf(document.getElementById(id)); }).join(" ")); if (t) return t; }
        if (el.id) { var l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) { var lt = textWithout(l, el); if (lt && !GENERIC.test(lt)) return lt; } }
        var wrap = el.closest("label");
        if (wrap) { var wt = textWithout(wrap, el); if (wt && !GENERIC.test(wt)) return wt; }
        var aria = clean(el.getAttribute("aria-label"));
        if (aria && !GENERIC.test(aria)) return aria;
        var t2 = containerLabel(el, groupMembers);
        if (t2) return t2;
        // Last resort for file inputs named like the document: id="resume" / name="cover_letter".
        var idn = (el.id || el.getAttribute("name") || "").toLowerCase();
        if (el.type === "file" && /resume|cv\b/.test(idn)) return "Resume/CV";
        if (el.type === "file" && /cover/.test(idn)) return "Cover letter";
        return clean(el.getAttribute("placeholder")) || clean(el.getAttribute("name")) || clean(el.id);
    }
    function groupLabel(members) {
        var first = members[0];
        var group = first.closest("fieldset, [role=radiogroup], [role=group]");
        if (group) {
            var lg = group.querySelector("legend");
            if (lg && textOf(lg)) return textOf(lg);
            var by = clean(group.getAttribute("aria-labelledby"));
            if (by) { var t = clean(by.split(" ").map(function (id) { return textOf(document.getElementById(id)); }).join(" ")); if (t) return t; }
            var al = clean(group.getAttribute("aria-label"));
            if (al) return al;
        }
        return containerLabel(first, members) || clean(first.getAttribute("name"));
    }
    function optionLabel(el) {
        if (el.id) { var l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l && textOf(l)) return textOf(l); }
        var wrap = el.closest("label");
        if (wrap) { var t = textWithout(wrap, el); if (t) return t; }
        var al = clean(el.getAttribute("aria-label"));
        if (al) return al;
        var sib = el.nextSibling;
        while (sib && sib.nodeType === 3 && !clean(sib.textContent)) sib = sib.nextSibling;
        if (sib) return clean(sib.textContent);
        return clean(el.value);
    }
    function sectionOf(el) {
        var fs = el.closest("fieldset");
        if (fs) { var lg = fs.querySelector("legend"); if (lg && textOf(lg)) return textOf(lg).slice(0, 120); }
        var heads = root.querySelectorAll("h1,h2,h3,[role=heading]");
        var last = "";
        for (var i = 0; i < heads.length; i++) if (heads[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) last = textOf(heads[i]);
        return last.slice(0, 120);
    }
    function isRequired(el, label, members) {
        members = members || [el];
        if (members.some(function (m) { return m.required || m.getAttribute("aria-required") === "true"; })) return true;
        var g = el.closest("[role=radiogroup],[role=group],fieldset");
        if (g && g.getAttribute("aria-required") === "true") return true;
        if (/[*✱]\s*$|^[*✱]|\(required\)|\brequired\b/i.test(label)) return true;
        // Ashby marks only the question's title (a class "…required…"), not the control or a box around it.
        var entry = el.closest("[class*=ashby-application-form-field-entry], [data-field-path]");
        if (entry && entry.querySelector("label[class*=required], [class*=question-title][class*=required]")) return true;
        var box = el.closest("[class*=required], [data-required=true]");
        return Boolean(box && box !== document.body && box.contains(el) && controlsIn(box).length <= members.length + 1);
    }
    var used = {};
    var seq = 0;
    function keyFor(el, prefix) {
        var existing = clean(el.getAttribute("data-sja-key"));
        if (existing && !used[existing]) { used[existing] = true; return existing; }      // detected before on this page: same key
        var auto = clean(el.getAttribute("data-automation-id"));
        var base = el.id || el.getAttribute("name") || (auto && !/^(textInputBox|textAreaField|checkboxPanel|radioBtn)$/.test(auto) ? auto : "") || ("f" + (seq++));
        var k = (prefix || "") + String(base).replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
        var n = 1, kk = k;
        while (used[kk]) kk = k + "_" + (++n);
        used[kk] = true;
        return kk;
    }
    function wdFieldKey(el) {
        var ff = el.closest("[data-automation-id^=formField-]");
        return ff ? ff.getAttribute("data-automation-id") : "";
    }

    var out = [];
    var doneGroups = {};
    var all = Array.prototype.slice.call(root.querySelectorAll(CONTROL_SEL + ",[data-sja-buttons]"));
    // Yes/No button pairs (Ashby-style): a container whose only controls are 2-4 plain buttons with short answers.
    // (Ashby's buttons have no type attribute at all, so every button that is not a submit / reset button is considered.)
    Array.prototype.forEach.call(root.querySelectorAll("button:not([type=submit]):not([type=reset])"), function (b) {
        var parent = b.parentElement;
        if (!parent || parent.hasAttribute("data-sja-buttons-done")) return;
        var btns = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === "BUTTON"; });
        var texts = btns.map(textOf);
        if (btns.length >= 2 && btns.length <= 4 && texts.every(function (t) { return t && t.length <= 20; }) && texts.some(function (t) { return /^(yes|no)$/i.test(t); }) && !hasRealInput(parent)) {
            parent.setAttribute("data-sja-buttons-done", "1");
            all.push(parent);
            parent.__sjaButtons = btns;
        }
    });
    all.sort(function (a, b) { return a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1); });

    all.forEach(function (el) {
        var tag = el.tagName.toLowerCase();
        var type = (el.getAttribute("type") || "").toLowerCase();
        var f = { key: "", kind: "text", inputType: type || (tag === "textarea" ? "textarea" : ""), label: "", required: false, options: [], placeholder: clean(el.getAttribute("placeholder")),
            maxLength: Number(el.getAttribute("maxlength")) > 0 ? Number(el.getAttribute("maxlength")) : 0, section: "", honeypot: false, value: "", disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
            readOnly: Boolean(el.readOnly), accept: clean(el.getAttribute("accept")), multiple: Boolean(el.multiple), widget: "native" };

        if (el.__sjaButtons) {
            var btns = el.__sjaButtons;
            f.kind = "buttons"; f.widget = "yes-no";
            f.options = btns.map(textOf);
            var members = btns.concat(Array.prototype.slice.call(el.querySelectorAll("input")));
            f.label = containerLabel(btns[0], members) || clean(el.getAttribute("aria-label"));
            f.key = keyFor(el, "btn:");
            el.setAttribute("data-sja-key", f.key);
            var pressed = btns.filter(function (b) { return b.getAttribute("aria-pressed") === "true" || /selected|active|isSelected|_active/i.test(b.className); });
            f.value = pressed.length ? textOf(pressed[0]) : "";
            f.required = isRequired(btns[0], f.label, btns);
            f.section = sectionOf(el);
            out.push(f);
            return;
        }
        if (type === "password") return;            // never: sign-in walls are a blocker, not a field
        if (type === "checkbox" && el.closest("[data-sja-buttons-done]")) return;   // the Yes/No buttons stand for it
        if (type === "radio" || type === "checkbox") {
            if (el.__sjaGrouped) return;
            var name = el.getAttribute("name");
            var members = name ? Array.prototype.filter.call(root.querySelectorAll('input[name="' + CSS.escape(name) + '"]'), function (x) { return x.type === type; }) : [el];
            if (name && doneGroups[type + ":" + name]) return;
            if (name) doneGroups[type + ":" + name] = true;
            // "Select all that apply" lists whose boxes each carry their own name (Ashby: name="LinkedIn", name="Glassdoor"…):
            // the fieldset / group around them, holding nothing but these boxes, is one question.
            if (type === "checkbox" && members.length === 1) {
                var grp = el.closest("fieldset, [role=group]");
                if (grp && root.contains(grp)) {
                    var boxes = Array.prototype.filter.call(grp.querySelectorAll("input[type=checkbox]"), function (x) { return !helperInput(x) || proxyVisible(x); });
                    var others = Array.prototype.filter.call(grp.querySelectorAll("input,select,textarea"), function (x) { return x.type !== "checkbox" && x.type !== "hidden"; });
                    if (boxes.length > 1 && !others.length) { members = boxes; members.forEach(function (m) { m.__sjaGrouped = true; }); }
                }
            }
            if (!members.some(proxyVisible)) return;
            if (type === "radio" || members.length > 1) {
                f.kind = type === "radio" ? "radio" : "checkboxes";
                f.options = members.map(optionLabel);
                f.label = groupLabel(members);
                f.key = keyFor(members[0], type === "radio" ? "radio:" : "checks:");
                members.forEach(function (m) { m.setAttribute("data-sja-key", f.key); });
                f.value = members.filter(function (m) { return m.checked; }).map(optionLabel).join(", ");
                f.required = isRequired(members[0], f.label, members);
                f.disabled = members.every(function (m) { return m.disabled; });
            } else {
                f.kind = "checkbox";
                f.label = labelFor(el);
                // A lone checkbox whose own label is short ("Yes", "I agree") takes the question text before it as context.
                var ctx = containerLabel(el, [el]);
                if (ctx && ctx !== f.label && f.label.length < 40) f.label = clean(ctx + " " + f.label);
                f.options = ["Yes", "No"];
                f.key = keyFor(el, "check:");
                el.setAttribute("data-sja-key", f.key);
                f.value = el.checked ? "Yes" : "";
                f.required = isRequired(el, f.label);
            }
            f.section = sectionOf(members[0]);
            out.push(f);
            return;
        }
        if (type === "file") {
            // File inputs are often hidden behind a styled button; they count when their container is rendered (not a hidden step).
            var host = el.parentElement;
            if (!host || host.getClientRects().length === 0 || getComputedStyle(host).visibility === "hidden") return;
            // "Autofill from resume" uploaders re-fill the form from the site's own parse: never used (the resume goes in its own field).
            var box = el.closest("[class*=autofill], [class*=Autofill], [data-testid*=autofill]");
            if (box || /autofill|auto-fill/i.test(containerLabel(el, [el]) || "")) return;
            f.kind = "file";
            f.label = labelFor(el);
            if (!f.label || f.label === clean(el.getAttribute("name"))) { var ctxF = containerLabel(el, [el]); if (ctxF) f.label = ctxF; }
            f.key = keyFor(el, "file:");
            el.setAttribute("data-sja-key", f.key);
            f.value = el.files && el.files.length ? Array.prototype.map.call(el.files, function (x) { return x.name; }).join(", ") : "";
            f.required = isRequired(el, f.label);
            f.section = sectionOf(el);
            out.push(f);
            return;
        }
        var visible = isVisible(el);
        var trapName = TRAP.test([el.getAttribute("name"), el.id, el.className, el.getAttribute("data-automation-id"), el.getAttribute("autocomplete")].join(" "));
        var inWidget = el.closest("[class*=select__], [role=listbox]") || el.getAttribute("aria-hidden") === "true";
        if (!visible) {
            // A bot trap is rendered but styled away (off-screen, zero size, transparent) or named like one. A control inside a
            // display:none block is a question not shown yet (e.g. "If yes, specify"): not a field now, and not a trap.
            var cs = getComputedStyle(el), rr = el.getBoundingClientRect();
            var rendered = el.getClientRects().length > 0 && cs.visibility !== "hidden";
            var styledAway = rendered && (rr.width < 2 || rr.height < 2 || rr.right + window.scrollX < 0 || rr.bottom + window.scrollY < 0 || Number(cs.opacity) === 0);
            if (trapName || (!inWidget && tag === "input" && styledAway && !el.disabled)) {
                f.honeypot = true; f.kind = "text"; f.label = labelFor(el) || clean(el.getAttribute("name")); f.key = keyFor(el, "trap:");
                el.setAttribute("data-sja-key", f.key); f.section = sectionOf(el); out.push(f);
            }
            return;
        }
        if (trapName) f.honeypot = true;
        if (tag === "select") {
            f.kind = "select";
            // Placeholders are not answers: an empty-valued "Select…" / "--", or an empty-valued FIRST option whatever it says
            // ("Click Here (If you encounter an issue…)").
            var isPh = function (o, i) { return o.value === "" && (PLACEHOLDER_OPTION.test(clean(o.text)) || !clean(o.text) || i === 0) || o.disabled && i === 0; };
            f.options = Array.prototype.filter.call(el.options, function (o, i) { return !isPh(o, i); }).map(function (o) { return clean(o.text); });
            var sel = el.options[el.selectedIndex];
            f.value = sel && !isPh(sel, el.selectedIndex) && sel.value !== "" ? clean(sel.text) : "";
        } else if (tag === "button") {
            f.kind = "combobox"; f.widget = "workday-listbox";
            var bt = textOf(el);
            f.value = /^select one$|^select$/i.test(bt) ? "" : bt;
        } else if (el.getAttribute("role") === "combobox" || el.closest("[class*=select__control]")) {
            f.kind = "combobox";
            f.widget = el.closest("[class*=select__control]") ? "react-select" : el.closest("[data-automation-id=multiselectInputContainer]") ? "workday-multiselect" : "aria-combobox";
            var ctl = el.closest("[class*=select__control]");
            var single = ctl && ctl.querySelector("[class*=single-value], [class*=multi-value__label]");
            f.value = single ? textOf(single) : clean(el.value);
            var lb = el.getAttribute("aria-controls") && document.getElementById(el.getAttribute("aria-controls"));
            if (lb) f.options = Array.prototype.map.call(lb.querySelectorAll("[role=option]"), textOf).filter(Boolean);
            if (!f.options.length && el.getAttribute("list")) { var dl = document.getElementById(el.getAttribute("list")); if (dl) f.options = Array.prototype.map.call(dl.options, function (o) { return clean(o.value); }); }
        } else if (tag === "textarea") {
            f.kind = "textarea"; f.value = el.value;
        } else {
            f.kind = type === "number" ? "number" : type === "date" ? "date" : "text";
            f.inputType = type || "text";
            f.value = el.value;
            // A date picker drawn on a text box (react-datepicker on Ashby, "Pick date…", "MM/DD/YYYY"): a date, typed in its format.
            var ph = clean(el.getAttribute("placeholder"));
            if ((!type || type === "text") && (el.closest(".react-datepicker-wrapper, .react-datepicker__input-container") || /(^|[-_ ])(input-date|datepicker|date-picker)([-_ ]|$)/i.test(el.className) || /^(pick|select|choose|enter) (a )?date|^(mm|dd)[\/.-](dd|mm)[\/.-](yyyy|yy)$|^yyyy-mm-dd$/i.test(ph))) { f.kind = "date"; f.widget = "text-date"; }
            // Lever's location search: a text box whose results list sits beside it; only a picked result counts.
            if (el.classList.contains("location-input") && el.parentElement && el.parentElement.querySelector(".dropdown-results")) { f.kind = "combobox"; f.widget = "lever-location"; }
            if (el.getAttribute("list")) { var dl2 = document.getElementById(el.getAttribute("list")); if (dl2) { f.kind = "combobox"; f.widget = "datalist"; f.options = Array.prototype.map.call(dl2.options, function (o) { return clean(o.value); }); } }
        }
        var wd = wdFieldKey(el);
        f.label = labelFor(el);
        if (wd && (!f.label || f.label === clean(el.getAttribute("name")))) { var wl = el.closest("[data-automation-id^=formField-]").querySelector("label"); if (wl) f.label = textOf(wl); }
        f.key = keyFor(el, wd ? "wd:" : "");
        el.setAttribute("data-sja-key", f.key);
        f.required = isRequired(el, f.label);
        f.section = sectionOf(el);
        out.push(f);
    });
    out.forEach(function (f) { f.label = f.label.replace(/\s*[*✱]+\s*$/, "").replace(/^[*✱]\s*/, "").replace(/\s*\(required\)\s*$/i, "").slice(0, 400); });
    return out;
})
