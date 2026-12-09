/* One navigation model for the sidebar, the mobile "More" sheet and the bottom bar.
   Feature flags follow the server's profile.features; a missing flag means "on",
   except Photos and admin entries, which need an explicit grant. */

const on = (features, key) => features?.[key] !== false;

export function navGroups(profile) {
  const f = profile?.features || {};
  const admin = Boolean(profile?.isAdmin);
  const personalItems = on(f, "money") ? [{
    to: "/personal-operations",
    label: "Personal operations",
    icon: "wallet",
    children: [
      { to: "/money", label: "My money", icon: "rupee", end: true },
      { to: "/reminders", label: "My reminders", icon: "bell", end: true },
      { to: "/bills", label: "My bills", icon: "clock", end: true },
      { to: "/vehicles", label: "My vehicles", icon: "car", end: true },
    ],
  }] : [];

  const infrastructureItems = [
    ...(on(f, "projects") ? [{ to: "/projects", label: "Projects", icon: "folder", end: true }] : []),
    ...(on(f, "servers") ? [{ to: "/render", label: "Control Center", icon: "tower", end: true }] : []),
    ...(on(f, "services") ? [
      { to: "/services", label: "Usage", icon: "chart", end: true },
      { to: "/services/map", label: "Service map", icon: "map", end: true },
    ] : []),
    ...(on(f, "cron") ? [{ to: "/cron", label: "Cron & alerts", icon: "clock", end: true }] : []),
    ...(admin ? [
      { to: "/ai", label: "AI Infrastructure", icon: "jarvis", end: true },
      { to: "/groq", label: "Groq pool", icon: "chart", end: true },
    ] : []),
    ...(on(f, "projects") ? [{ to: "/project-servers", label: "Project server", icon: "server", end: true }] : []),
  ];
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
        ...(on(f, "chat") ? [{ to: "/chat", label: "Chat", icon: "chat" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/smart-home", label: "Smart home", icon: "tv" }, { to: "/places", label: "Places by phone", icon: "pin" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/messaging", label: "Messaging", icon: "send", children: [
          { to: "/whatsapp", label: "WhatsApp sender", icon: "send" },
          { to: "/sms", label: "SMS sender", icon: "sms" }
        ] }] : []),
        ...(on(f, "smartHome") ? [{ to: "/linkedin", label: "Job auto-apply", icon: "work", children: [
          { to: "/linkedin", label: "Auto-apply", icon: "work", end: true },
          { to: "/linkedin/company-sites", label: "Company-site jobs", icon: "work" },
          { to: "/job-agent-test", label: "Visual form lab", icon: "work" }
        ] }] : []),
        ...(!admin ? [{ to: "/ai", label: "AI API", icon: "jarvis" }] : []),
      ],
    },
    ...(personalItems.length ? [{ id: "personal", label: "Personal", items: personalItems }] : []),
    {
      id: "products",
      label: "Products",
      items: [
        ...(admin ? [{ to: "/media", label: "ShineOne Estate", icon: "image", children: [{ to: "/media", label: "Manager", icon: "image" }, { to: "/shine/crm", label: "Leads", icon: "users" }] }] : []),
        ...(admin ? [{ to: "/deal-model", label: "Deal Radar", icon: "chart" }] : []),
        ...(on(f, "smartHome") ? [{ to: "/ggnhome-admin", label: "ggnHome", icon: "folder" }] : []),
      ],
    },
    ...(infrastructureItems.length ? [{
      id: "infra",
      label: "Infrastructure & AI",
      items: [{
        to: "/infrastructure",
        label: "Infrastructure",
        icon: "tower",
        children: infrastructureItems,
      }],
    }] : []),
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
  return groups.filter((group) => group.items.length);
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

/* The most specific entry is active, including a child in a dropdown. */
export function activeEntry(groups, pathname) {
  let best = null;
  for (const group of groups) for (const item of group.items) {
    if (isActivePath(item, pathname) && (!best || item.to.length > best.to.length)) best = item;
    for (const child of item.children || []) {
      if (isActivePath(child, pathname) && (!best || child.to.length > best.to.length)) best = child;
    }
  }
  return best;
}
