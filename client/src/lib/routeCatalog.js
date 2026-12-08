/**
 * Route index for the Stashr web app.
 * Keep every route path from App.jsx here. Dynamic patterns link to their parent
 * list; in-page destinations use the page's existing query parameters or anchors.
 */
const entry = (path, title, category, description, access = "Sign in", kind = "route", openTo = path, keywords = "") =>
  ({ path, title, category, description, access, kind, openTo, keywords });

export const ROUTE_CATALOG = [
  // Overview and navigation
  entry("/", "Home / landing", "Overview", "Public Stashr landing page; signed-in accounts are sent to the overview.", "Public", "route", "/", "welcome marketing"),
  entry("/dashboard", "Stashr Overview", "Overview", "Cross-product command centre for home, work, money, security, messaging and infrastructure.", "Sign in", "route", "/dashboard", "overview dashboard command centre summary"),
  entry("/index", "All routes & functions", "Overview", "Search every registered screen, route pattern, redirect and major in-page destination.", "Sign in", "route", "/index", "directory sitemap navigation"),
  entry("/apps", "Apps & downloads", "Overview", "Browse Stashr apps and available downloads.", "Public", "route", "/apps", "install downloads android hub"),

  // Vault and account routes
  entry("/passwords", "Password Vault", "Vault & account", "Passwords, secure notes, cards, identities, folders, favourites and trash.", "Sign in", "route", "/passwords", "vault logins secrets credentials"),
  entry("/security-center", "Security Centre", "Vault & account", "Vault strength, weak or reused passwords, breach checks and security recommendations.", "Sign in", "route", "/security-center", "security health breach weak reused"),
  entry("/generator", "Password Generator", "Vault & account", "Generate strong passwords for new accounts.", "Sign in", "route", "/generator", "generate password"),
  entry("/settings", "Settings", "Vault & account", "Account, security, devices, appearance, integrations, chat, data and danger-zone controls.", "Sign in", "route", "/settings", "profile account preferences theme backup"),
  entry("/signin", "Sign in", "Vault & account", "Sign in to Stashr.", "Public", "route", "/signin", "login authentication"),
  entry("/forgot-password", "Forgot password", "Vault & account", "Recover access to an account.", "Public", "route", "/forgot-password", "reset password recovery"),
  entry("/signup", "Sign-up redirect", "Vault & account", "Redirects to the sign-in page; public self-sign-up is not enabled on this route.", "Public", "alias", "/signup", "register redirect"),
  entry("/logout", "Sign out", "Vault & account", "End the current Stashr session.", "Sign in", "route", "/logout", "signout session"),

  // Vault sections and in-page workflows (these are real query-string destinations)
  entry("/passwords?section=__all", "All vault items", "Vault & account", "Show every saved vault item.", "Sign in", "section", "/passwords?section=__all", "all items"),
  entry("/passwords?section=__logins", "Logins", "Vault & account", "Only website and app login records.", "Sign in", "section", "/passwords?section=__logins", "credentials usernames"),
  entry("/passwords?section=__fav", "Favourites", "Vault & account", "Your starred vault items.", "Sign in", "section", "/passwords?section=__fav", "starred favourites"),
  entry("/passwords?section=__note", "Secure notes", "Vault & account", "Private notes stored in the vault.", "Sign in", "section", "/passwords?section=__note", "notes private"),
  entry("/passwords?section=__card", "Cards", "Vault & account", "Saved payment and identity cards.", "Sign in", "section", "/passwords?section=__card", "cards payment"),
  entry("/passwords?section=__identity", "Identities", "Vault & account", "Saved identity records.", "Sign in", "section", "/passwords?section=__identity", "identity personal details"),
  entry("/passwords?section=__trash", "Trash", "Vault & account", "Items removed from the live vault.", "Sign in", "section", "/passwords?section=__trash", "deleted restore"),
  entry("/passwords?new=1", "Create a vault item", "Vault & account", "Open the new-item editor in the vault.", "Sign in", "section", "/passwords?new=1", "add create login note"),
  entry("/passwords?import=1", "Import vault items", "Vault & account", "Open the vault import workflow.", "Sign in", "section", "/passwords?import=1", "csv import"),

  // Home and automation
  entry("/smart-home", "Smart Home", "Home & automation", "Home dashboard, linked devices, camera, alerts, automations, insights, media and health.", "Sign in", "route", "/smart-home", "home control tablet tv wifi family"),
  entry("/places", "Places by phone", "Home & automation", "Family location and saved-place activity view.", "Sign in", "route", "/places", "location places geofence map family"),
  entry("/smart-home?tab=overview", "Smart Home · Overview", "Home & automation", "Home snapshot, features and recent events.", "Sign in", "section", "/smart-home?tab=overview", "home snapshot status events"),
  entry("/smart-home?tab=devices", "Smart Home · Devices", "Home & automation", "People at home, linked tablets, TVs and phones, device linking and health details.", "Sign in", "section", "/smart-home?tab=devices", "devices pair tablet tv phones wifi"),
  entry("/smart-home?tab=security", "Smart Home · Camera & alerts", "Home & automation", "Tablet camera, Telegram checks, alerts and daily or weekly briefs.", "Sign in", "section", "/smart-home?tab=security", "camera security telegram alerts briefs"),
  entry("/smart-home?tab=automations", "Smart Home · Automations", "Home & automation", "Scenes, schedules, geofenced places, arrival time and TV limits.", "Sign in", "section", "/smart-home?tab=automations", "scenes schedules triggers automation"),
  entry("/smart-home?tab=insights", "Smart Home · Insights", "Home & automation", "House map, room model, trails, learned places and family insights.", "Sign in", "section", "/smart-home?tab=insights", "room lab map 3d insights trips"),
  entry("/smart-home?tab=media", "Smart Home · Media & network", "Home & automation", "Internet speed, TV movie sync and the tablet photo frame.", "Sign in", "section", "/smart-home?tab=media", "network speed internet movies slideshow media"),
  entry("/smart-home?tab=health", "Smart Home · Health", "Home & automation", "Device permissions, app versions, connectivity and repair guidance.", "Sign in", "section", "/smart-home?tab=health", "health diagnostics permissions tablet phone"),

  // Projects, Photo Cloud and Chat
  entry("/projects", "Projects", "Workspace", "Project portfolio, status, hosting and deployment records.", "Sign in", "route", "/projects", "projects portfolio hosting"),
  entry("/projects/new", "New project", "Workspace", "Create a project record.", "Sign in", "route", "/projects/new", "create project"),
  entry("/projects/deploy", "Project deployment", "Workspace", "Open the project deployment workflow.", "Sign in", "route", "/projects/deploy", "deploy deployment"),
  entry("/projects/:id", "Project detail · /projects/:id", "Workspace", "A single project record. Requires a real project ID; open Projects to choose one.", "Sign in", "dynamic", "/projects", "project detail id record"),
  entry("/projects/:id/edit", "Edit project · /projects/:id/edit", "Workspace", "Edit a specific project. Requires its real project ID; open Projects and choose Edit.", "Sign in", "dynamic", "/projects", "project edit id record"),
  entry("/photos", "Photo Cloud", "Workspace", "Unified media library, Google Drive accounts, folders, sharing and backup policy.", "Sign in · Photos", "route", "/photos", "photo cloud drive videos library backup"),
  entry("/photos/import", "Photo Cloud import", "Workspace", "Import existing media from Google Photos into connected storage.", "Sign in · Photo import", "route", "/photos/import", "photos import google"),
  entry("/photos/shared/:id", "Shared folder · /photos/shared/:id", "Workspace", "A folder shared with this account. Requires a real shared-folder ID; choose it from Photo Cloud.", "Sign in · Photos", "dynamic", "/photos", "shared folder id photos"),
  entry("/share/photos/:token", "Public photo-share link · /share/photos/:token", "Workspace", "Read-only public collection link. Requires its actual share token.", "Public · token required", "dynamic", "/photos", "share token public link photos"),
  entry("/chat", "Stashr Chat", "Workspace", "Chat interface with text, files, images, dictation and hands-free talk.", "Public route · account features may vary", "route", "/chat", "chat ai talk voice files images"),
  entry("/chat-app/*", "Stashr Chat · installable app", "Workspace", "Standalone installable Chat app route; all paths under /chat-app are handled by Chat.", "Standalone route", "wildcard", "/chat-app/", "chat pwa install mobile"),

  // Photo Cloud views - linked to the view query parameter by PhotoCloud.jsx
  entry("/photos?view=photos", "Photo Cloud · Photos", "Workspace", "Show images from connected photo storage.", "Sign in · Photos", "section", "/photos?view=photos", "photos pictures images"),
  entry("/photos?view=videos", "Photo Cloud · Videos", "Workspace", "Show videos in the connected library.", "Sign in · Photos", "section", "/photos?view=videos", "videos clips"),
  entry("/photos?view=drive", "Photo Cloud · Drive files", "Workspace", "Show non-photo files indexed from Drive.", "Sign in · Photos", "section", "/photos?view=drive", "drive documents files"),
  entry("/photos?view=all", "Photo Cloud · All media", "Workspace", "Show every indexed media item.", "Sign in · Photos", "section", "/photos?view=all", "all media library"),
  entry("/photos?view=sync", "Photo Cloud · Sync monitor", "Workspace", "View the current browser sync timer and index counts.", "Sign in · Photos", "section", "/photos?view=sync", "sync monitor timer"),

  // Messaging and work
  entry("/whatsapp", "WhatsApp sender", "Messaging & work", "Manage scheduled and manual WhatsApp sending through linked devices.", "Sign in", "route", "/whatsapp", "whatsapp messages automation"),
  entry("/sms", "SMS sender", "Messaging & work", "Manage linked SMS devices and message sending.", "Sign in", "route", "/sms", "sms text message"),
  entry("/tablet-queue", "Tablet queue", "Messaging & work", "Inspect tablet command/task queue activity.", "Sign in", "route", "/tablet-queue", "tablet hub queue tasks"),
  entry("/linkedin", "Job auto-apply", "Messaging & work", "Manage LinkedIn and Naukri job discovery, applications, questions and logs.", "Sign in", "route", "/linkedin", "linkedin naukri jobs auto apply"),
  entry("/linkedin/company-sites", "Company-site jobs", "Messaging & work", "Track and apply to jobs hosted on company career sites.", "Sign in", "route", "/linkedin/company-sites", "company career sites jobs"),
  entry("/job-agent-test", "Visual form lab", "Messaging & work", "Test the AI-assisted visual job-application form flow.", "Sign in", "route", "/job-agent-test", "job form agent visual test"),

  // Personal operations
  entry("/money", "Money & expenses", "Personal operations", "Income, spending, transactions, categories and Gmail-assisted statement data.", "Sign in", "route", "/money", "money expense income spending transactions"),
  entry("/bills", "Bills", "Personal operations", "Recurring bills, due dates, amounts and payment reminders.", "Sign in", "route", "/bills", "bills payments due recurring"),
  entry("/reminders", "Reminders", "Personal operations", "Scheduled personal reminders and delivery status.", "Sign in", "route", "/reminders", "remind schedule alerts"),
  entry("/vehicles", "Vehicles", "Personal operations", "Vehicle records and document renewal tracking.", "Sign in", "route", "/vehicles", "vehicle car insurance puc rc"),

  // AI and infrastructure
  entry("/ai", "AI API / AI Infrastructure", "Infrastructure & AI", "Personal AI API settings for members; infrastructure controls for administrators.", "Sign in", "route", "/ai", "ai api models keys providers"),
  entry("/groq", "Groq pool", "Infrastructure & AI", "Administrator controls for the shared Groq model pool and service usage.", "Admin", "route", "/groq", "groq pool model limits"),
  entry("/deal-model", "Deal Radar", "Infrastructure & AI", "Administrator deal-analysis and model console.", "Admin", "route", "/deal-model", "deal model radar analysis"),
  entry("/deal-model/groq", "Deal Radar · Groq redirect", "Infrastructure & AI", "Legacy route that redirects to the Groq pool page.", "Admin", "alias", "/deal-model/groq", "groq redirect legacy"),
  entry("/project-servers", "Project servers", "Infrastructure & AI", "Servers attached to project records.", "Sign in", "route", "/project-servers", "project server hosts"),
  entry("/render", "Render Control Center", "Infrastructure & AI", "Render services, deployments, logs and operational controls.", "Sign in", "route", "/render", "render services deploy logs"),
  entry("/services", "Services usage", "Infrastructure & AI", "Usage, status and connected service health.", "Sign in", "route", "/services", "services usage integrations"),
  entry("/services/map", "Service map", "Infrastructure & AI", "Visual dependency map of configured services.", "Sign in", "route", "/services/map", "service map dependencies"),
  entry("/cron", "Cron & alerts", "Infrastructure & AI", "Scheduled server jobs and alert controls.", "Sign in", "route", "/cron", "cron scheduled tasks alerts"),
  entry("/servers", "Server URLs", "Infrastructure & AI", "Administrator server URL and infrastructure inventory.", "Admin", "route", "/servers", "server urls inventory"),
  entry("/server-manager", "Server Manager", "Infrastructure & AI", "Administrator server monitoring, runtime and environment management.", "Admin", "route", "/server-manager", "server manager monitoring runtime"),
  entry("/app-updates", "App Updates", "Infrastructure & AI", "Administrator rollout and app-update management.", "Admin", "route", "/app-updates", "apk app update rollout release"),
  entry("/security", "Security scans", "Infrastructure & AI", "Administrator security scanning and review tools.", "Admin", "route", "/security", "security scans admin"),

  // Product workspaces and administration
  entry("/ggnhome-admin", "ggnHome admin", "Products & admin", "ggnHome property-search administration and operational tools.", "Sign in · page may enforce additional access", "route", "/ggnhome-admin", "ggnhome property real estate"),
  entry("/media", "ShineOne Estate manager", "Products & admin", "Administrator media and marketing asset manager for ShineOne Estate.", "Admin", "route", "/media", "shine one estate media creatives"),
  entry("/shine/crm", "ShineOne Estate CRM", "Products & admin", "Administrator CRM and lead-management workspace.", "Admin", "route", "/shine/crm", "shine leads crm"),
  entry("/shine/ids", "ShineOne Estate IDs", "Products & admin", "ID document library and tablet-assisted WhatsApp document sending.", "Admin", "route", "/shine/ids", "ids documents google drive whatsapp"),
  entry("/shine/leads-app-users", "Leads app users", "Products & admin", "Manage users of the ShineOne Estate Leads app.", "Admin", "route", "/shine/leads-app-users", "leads users accounts"),
  entry("/admin", "Admin panel", "Products & admin", "Administrator account and feature management panel.", "Admin · feature enabled", "route", "/admin", "admin panel users features"),
  entry("/leads-app/*", "Leads mobile app", "Products & admin", "Standalone Leads app route; paths under /leads-app are handled outside the main Stashr shell.", "Standalone route", "wildcard", "/leads-app/", "leads app mobile pwa"),

  // Public and legacy routes
  entry("/privacy", "Privacy", "Public & system", "Stashr privacy information.", "Public", "route", "/privacy", "privacy policy"),
  entry("/jarvis", "Jarvis legacy redirect", "Public & system", "Legacy Jarvis URL redirects to Smart Home.", "Sign in", "alias", "/jarvis", "jarvis assistant redirect legacy"),
  entry("*", "Unknown route fallback", "Public & system", "Any URL not matched above redirects to the home page.", "System", "system", "/index", "404 fallback not found"),

  // Deep links into Settings sections (all IDs exist in Settings.jsx)
  entry("/settings#account", "Settings · Account", "In-page destinations", "Account profile and identity settings.", "Sign in", "section", "/settings#account", "profile name email"),
  entry("/settings#security", "Settings · Security", "In-page destinations", "Authentication and account-security controls.", "Sign in", "section", "/settings#security", "2fa passkeys password"),
  entry("/settings#devices", "Settings · Devices & activity", "In-page destinations", "Connected sessions and device activity.", "Sign in", "section", "/settings#devices", "sessions device activity"),
  entry("/settings#appearance", "Settings · Appearance", "In-page destinations", "Theme and appearance preferences.", "Sign in", "section", "/settings#appearance", "theme appearance dark light"),
  entry("/settings#integrations", "Settings · Integrations", "In-page destinations", "Connected integrations and external services.", "Sign in", "section", "/settings#integrations", "integrations apps"),
  entry("/settings#chat", "Settings · Chat & AI key", "In-page destinations", "Stashr Chat preferences and AI key.", "Sign in", "section", "/settings#chat", "chat api key ai"),
  entry("/settings#data", "Settings · Your data", "In-page destinations", "Backup, import/export and personal data controls.", "Sign in", "section", "/settings#data", "backup export import data"),
  entry("/settings#danger", "Settings · Danger zone", "In-page destinations", "Sensitive account actions and deletion controls.", "Sign in", "section", "/settings#danger", "delete account danger"),

  // Smart Home card-level destinations: each anchor is rendered by the matching card.
  entry("/smart-home?tab=devices#sh-link-home-device", "Smart Home · Link a tablet or TV", "Home & automation", "Pair a Hub tablet or TV, manage linked devices and merge or disconnect them.", "Sign in", "section", "/smart-home?tab=devices#sh-link-home-device", "pair hub tablet tv code"),
  entry("/smart-home?tab=devices#sh-who-is-home", "Smart Home · Who is home", "Home & automation", "See household presence from the home Wi-Fi and assigned people.", "Sign in", "section", "/smart-home?tab=devices#sh-who-is-home", "people presence home wifi"),
  entry("/smart-home?tab=devices#sh-family-phones", "Smart Home · Family phones", "Home & automation", "Manage paired family phones and their connectivity.", "Sign in", "section", "/smart-home?tab=devices#sh-family-phones", "family phone pairing"),
  entry("/smart-home?tab=security#sh-alerts-daily-briefs", "Smart Home · Alerts and daily briefs", "Home & automation", "Configure Telegram alerts and daily or weekly brief delivery.", "Sign in", "section", "/smart-home?tab=security#sh-alerts-daily-briefs", "telegram alerts brief"),
  entry("/smart-home?tab=automations#sh-tv-time-limit", "Smart Home · TV time limits", "Home & automation", "Review TV usage and configure daily screen-time limits.", "Sign in", "section", "/smart-home?tab=automations#sh-tv-time-limit", "tv time screen limit"),
  entry("/smart-home?tab=automations#sh-scenes", "Smart Home · Scenes", "Home & automation", "Create and run multi-step home scenes.", "Sign in", "section", "/smart-home?tab=automations#sh-scenes", "scene run automation"),
  entry("/smart-home?tab=automations#sh-schedules", "Smart Home · Schedules", "Home & automation", "Create and manage time-based device commands and schedules.", "Sign in", "section", "/smart-home?tab=automations#sh-schedules", "schedule time command"),
  entry("/smart-home?tab=automations#sh-saved-places", "Smart Home · Saved places", "Home & automation", "Configure geofences, arrival and departure rules, and WhatsApp or Telegram messages.", "Sign in", "section", "/smart-home?tab=automations#sh-saved-places", "geofence office school location"),
  entry("/smart-home?tab=media#sh-internet-speed", "Smart Home · Internet speed", "Home & automation", "Review internet speed tests reported by the Hub tablet.", "Sign in", "section", "/smart-home?tab=media#sh-internet-speed", "speed internet wifi"),
  entry("/smart-home?tab=security#sh-security-camera", "Smart Home · Security camera", "Home & automation", "Control the tablet camera, live view, snapshots and recordings.", "Sign in", "section", "/smart-home?tab=security#sh-security-camera", "camera live snapshot recording"),
  entry("/smart-home?tab=media#sh-tablet-photo-frame", "Smart Home · Tablet photo frame", "Home & automation", "Choose the Google Drive folder used by the tablet slideshow.", "Sign in", "section", "/smart-home?tab=media#sh-tablet-photo-frame", "slideshow photo frame drive"),
  entry("/smart-home?tab=overview#sh-home-screen", "Smart Home · Home screen", "Home & automation", "Preview the live household and TV state shown on the tablet home screen.", "Sign in", "section", "/smart-home?tab=overview#sh-home-screen", "home screen tablet dashboard"),
  entry("/smart-home?tab=overview#sh-enabled-features", "Smart Home · Feature status", "Home & automation", "See which Smart Home capabilities are enabled and their current state.", "Sign in", "section", "/smart-home?tab=overview#sh-enabled-features", "feature status switches"),
  entry("/smart-home?tab=devices#sh-family-locations", "Smart Home · Family locations", "Home & automation", "View family phone locations, refresh positions and manage location sharing.", "Sign in", "section", "/smart-home?tab=devices#sh-family-locations", "family location tracking"),
  entry("/smart-home?tab=insights#sh-battery-accuracy", "Smart Home · Battery and accuracy", "Home & automation", "Inspect location-app battery use, GPS accuracy and daily phone reports.", "Sign in", "section", "/smart-home?tab=insights#sh-battery-accuracy", "battery gps accuracy"),
  entry("/smart-home?tab=insights#sh-family-insights", "Smart Home · Family insights", "Home & automation", "Review place activity, commute patterns and family location insights.", "Sign in", "section", "/smart-home?tab=insights#sh-family-insights", "family commute insights"),
  entry("/smart-home?tab=health#sh-health-check", "Smart Home · Health check", "Home & automation", "Diagnose device permissions, app versions, connectivity and repair steps.", "Sign in", "section", "/smart-home?tab=health#sh-health-check", "device health diagnostics"),
  entry("/smart-home?tab=media#sh-google-drive-movies", "Smart Home · Google Drive movies", "Home & automation", "Configure TV movie sync from connected Google Drive storage.", "Sign in", "section", "/smart-home?tab=media#sh-google-drive-movies", "google drive tv movies"),
  entry("/smart-home?tab=overview#sh-home-events", "Smart Home · Home events", "Home & automation", "Browse and paginate the recent home activity event feed.", "Sign in", "section", "/smart-home?tab=overview#sh-home-events", "home events activity history"),

];

export const DIRECTORY_CATEGORIES = [
  "Overview", "Vault & account", "Home & automation", "Workspace",
  "Messaging & work", "Personal operations", "Infrastructure & AI",
  "Products & admin", "Public & system", "In-page destinations",
];

export const ROUTE_KIND_LABEL = {
  route: "Page", section: "In-page", dynamic: "Needs ID / token",
  alias: "Redirect", wildcard: "App route", system: "System",
};
