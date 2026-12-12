// Shared helpers for the local test forms. Each form counts submit clicks in sessionStorage ("sja-submits") so tests can prove
// that a dry run never clicked Submit and that a real run clicked it exactly once.
window.sja = {
    countSubmit() { const n = Number(sessionStorage.getItem("sja-submits") || 0) + 1; sessionStorage.setItem("sja-submits", String(n)); return n; },
    clearErrors(form) {
        form.querySelectorAll(".error").forEach((e) => e.remove());
        form.querySelectorAll("[aria-invalid=true]").forEach((e) => e.removeAttribute("aria-invalid"));
    },
    markError(el, msg) {
        el.setAttribute("aria-invalid", "true");
        const d = document.createElement("div");
        d.className = "error";
        d.id = (el.id || el.name || "f") + "-error";
        d.textContent = msg;
        el.setAttribute("aria-describedby", d.id);
        (el.closest(".field, .application-question, [data-automation-id^=formField-], fieldset") || el.parentElement).appendChild(d);
    },
    /** A React-Select-like dropdown: options exist only while it is open. */
    reactSelect(control) {
        const input = control.querySelector("input[role=combobox]");
        const list = document.getElementById(input.getAttribute("aria-controls"));
        const options = JSON.parse(control.dataset.options);
        const shown = control.querySelector(".select__value");
        const render = (filter) => {
            list.innerHTML = "";
            options.filter((o) => o.toLowerCase().includes((filter || "").toLowerCase())).forEach((o, i) => {
                const div = document.createElement("div");
                div.className = "select__option"; div.setAttribute("role", "option"); div.id = list.id + "-o" + i; div.textContent = o;
                div.addEventListener("mousedown", (e) => { e.preventDefault(); shown.className = "select__single-value select__value"; shown.textContent = o; control.dataset.value = o; input.value = ""; close(); });
                list.appendChild(div);
            });
        };
        const open = () => { list.hidden = false; input.setAttribute("aria-expanded", "true"); render(input.value); };
        const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); list.innerHTML = ""; };
        control.addEventListener("mousedown", (e) => { if (e.target !== input) e.preventDefault(); input.focus(); open(); });
        input.addEventListener("input", () => { open(); render(input.value); });
        input.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
        input.addEventListener("blur", () => setTimeout(close, 100));
    }
};
