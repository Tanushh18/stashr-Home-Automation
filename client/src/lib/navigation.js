/* One navigation model for the sidebar, the mobile "More" sheet and the bottom bar.
   Feature flags follow the server's profile.features; a missing flag means "on",
   except Photos and admin entries, which need an explicit grant. */

const on = (features, key) => features?.[key] !== false;

export function navGroups(profile) {
  const f = profile?.features || {};
  const admin = Boolean(profile?.isAdmin);
  const infra = ["servers", "services", "cron"].some((k) => on(f, k));
  const groups = [
    {
      id: "vault",
      label: "Vault",
      items: [
        { to: "/dashboard", label: "Overview", icon: "home" },
        { to: "/passwords", label: "Passwords", icon: "key" },
        { to: "/security-center", label: "Security", icon: "shield" },
      ],
    },
    {
      id: "workspace",
      label: "Workspace",
      items: [
        ...(f.photos !== false ? [{ to: "/photos", label: "Photos", icon: "image" }] : []),
        // Stashr Chat: a ChatGPT-style chat on the account's own API key (also installable on its own at /chat-app)
        ...(on(f, "chat") ? [{ to: "/chat", label: "Chat", icon: "chat" }] : []),
        ...(on(f, "projects") ? [{ to: "/projects", label: "Projects", icon: "folder" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/jarvis", label: "Jarvis", icon: "jarvis" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/smart-home", label: "Smart home", icon: "tv" }, { to: "/places", label: "Places by phone", icon: "pin" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/services", label: "Services", icon: "send", children: [
          { to: "/whatsapp", label: "WhatsApp sender", icon: "send" },
          { to: "/sms", label: "SMS sender", icon: "sms" }
        ] }] : []),
        ...(on(f, "smartHome") ? [{ to: "/linkedin", label: "Job auto-apply", icon: "work", children: [
          { to: "/linkedin", label: "Auto-apply", icon: "work", end: true },
          { to: "/linkedin/company-sites", label: "Company-site jobs", icon: "work" },
          { to: "/job-agent-test", label: "Visual form lab", icon: "work" }
        ] }] : []),
        ...(on(f, "money") ? [{ to: "/money", label: "Money", icon: "rupee" }] : []),
        ...(on(f, "money") ? [{ to: "/reminders", label: "Reminders", icon: "bell" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/tablet-queue", label: "Live Tablet Queue", icon: "activity" }] : []),
        ...(on(f, "money") ? [{ to: "/bills", label: "My bills", icon: "clock" }] : []),
        ...(on(f, "money") ? [{ to: "/vehicles", label: "My vehicles", icon: "car" }] : []),
        // An administrator has the full AI Infrastructure page in the Infrastructure group; everyone else reaches their own API keys here (the page says so if no access was granted).
        ...(!admin ? [{ to: "/ai", label: "AI API", icon: "jarvis" }] : []),
      ],
    },
    {
      // The products Tanush runs: each keeps its own admin pages here instead of being spread over Workspace and Admin.
      id: "products",
      label: "Products",
      items: [
        ...(admin ? [{ to: "/media", label: "ShineOne Estate", icon: "image", children: [{ to: "/media", label: "Manager", icon: "image" }, { to: "/shine/crm", label: "Leads", icon: "users" }] }] : []),
        ...(admin ? [{ to: "/deal-model", label: "Deal Radar", icon: "chart" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/ggnhome-admin", label: "ggnHome", icon: "folder" }] : []),
      ],
    },
    {
      id: "infra",
      label: "Infrastructure",
      items: [
        ...(infra
          ? [
              ...(on(f, "servers") ? [{ to: "/render", label: "Control Center", icon: "tower" }] : []),
              ...(on(f, "services") ? [{ to: "/services", label: "Usage", icon: "chart", end: true }, { to: "/services/map", label: "Service map", icon: "map" }] : []),
              ...(on(f, "cron") ? [{ to: "/cron", label: "Cron & alerts", icon: "clock" }] : []),
            ]
          : []),
        // Groq keys counted from the environment: who may use which, limits per service, usage
        ...(admin ? [{ to: "/ai", label: "AI Infrastructure", icon: "jarvis" }, { to: "/groq", label: "Groq pool", icon: "chart" }] : []),
        // every server set up from a project's Servers tab, in one place
        ...(on(f, "projects") ? [{ to: "/project-servers", label: "Project servers", icon: "server" }] : []),
      ],
    },
    {
      id: "admin",
      label: "Admin",
      items: admin
        ? [
            ...(f.adminPanel ? [{ to: "/admin", label: "Admin panel", icon: "users" }] : []),
            { to: "/servers", label: "Server URLs", icon: "server" },
            { to: "/server-manager", label: "Server Manager", icon: "server" },
            { to: "/shine/ids", label: "IDs", icon: "folder" },
            { to: "/shine/leads-app-users", label: "Leads app users", icon: "users" },
            { to: "/security", label: "Security scans", icon: "scan" },
          ]
        : [],
    },
  ];
  return groups.filter((g) => g.items.length);
}

/* Thumb-reach destinations for the phone bottom bar (the rest live under "More"). */
export function bottomItems(profile) {
  const f = profile?.features || {};
  return [
    { to: "/dashboard", label: "Home", icon: "home" },
    { to: "/passwords", label: "Passwords", icon: "key" },
    ...(on(f, "projects") ? [{ to: "/projects", label: "Projects", icon: "folder" }] : [{ to: "/security-center", label: "Security", icon: "shield" }]),
  ];
}

/* Is `pathname` inside this nav entry? Exact for `end` entries, prefix otherwise. */
export function isActivePath(entry, pathname) {
  if (!entry?.to || !pathname) return false;
  if (pathname === entry.to) return true;
  if (entry.end) return false;
  return pathname.startsWith(entry.to + "/");
}

/* The most specific entry wins, so /services/map lights "Service map", not "Usage". */
export function activeEntry(groups, pathname) {
  let best = null;
  for (const g of groups) for (const it of g.items) {
    if (isActivePath(it, pathname) && (!best || it.to.length > best.to.length)) best = it;
    for (const child of it.children || []) if (isActivePath(child, pathname) && (!best || child.to.length > best.to.length)) best = child;
  }
  return best;
}
