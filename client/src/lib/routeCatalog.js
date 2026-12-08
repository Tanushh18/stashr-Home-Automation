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


  // Stashr Overview: first screen shortcuts, live system blocks and detailed breakdown.
  entry("/dashboard#dashboard-system-pulse", "Overview · System pulse", "In-page destinations", "Jump to the live module snapshot for home, automations, infrastructure, messages, jobs, spending and attention.", "Sign in", "section", "/dashboard#dashboard-system-pulse", "overview metrics status snapshot"),
  entry("/dashboard#dashboard-attention", "Overview · Needs attention", "In-page destinations", "Jump to loaded alerts and items that need review.", "Sign in", "section", "/dashboard#dashboard-attention", "overview attention alerts issues"),
  entry("/dashboard#dashboard-today-focus", "Overview · Today's focus", "In-page destinations", "Jump to the reminder, bill, work and messaging focus cards.", "Sign in", "section", "/dashboard#dashboard-today-focus", "today focus reminder bills jobs"),
  entry("/dashboard#dashboard-area-navigation", "Overview · Stashr by area", "In-page destinations", "Jump to the grouped area launcher and quick navigation links.", "Sign in", "section", "/dashboard#dashboard-area-navigation", "quick navigation workspaces"),
  entry("/dashboard#dashboard-operational-breakdown", "Overview · Detailed module breakdown", "In-page destinations", "Expand the grouped operational details for home, infrastructure, messaging, personal operations, projects and storage.", "Sign in", "section", "/dashboard#dashboard-operational-breakdown", "overview modules breakdown details"),
  entry("/dashboard#dashboard-recent-activity", "Overview · Recent home activity", "In-page destinations", "Jump to recent events reported by connected home devices.", "Sign in", "section", "/dashboard#dashboard-recent-activity", "home recent activity events"),

  // Password Vault: search, folder navigation, sorting and bulk actions.
  entry("/passwords#vault-tools", "Vault · Search and add tools", "In-page destinations", "Jump to vault search and the Add item action.", "Sign in", "section", "/passwords#vault-tools", "vault search add item"),
  entry("/passwords#vault-search", "Vault · Search", "In-page destinations", "Search names, usernames, websites and notes in the current vault.", "Sign in", "section", "/passwords#vault-search", "search username website note"),
  entry("/passwords#vault-folders", "Vault · Folder navigation", "In-page destinations", "Jump to built-in views, custom folders, favourites and trash navigation.", "Sign in", "section", "/passwords#vault-folders", "folders favourite trash"),
  entry("/passwords#vault-items", "Vault · Current item list", "In-page destinations", "Jump to the current folder's saved items and item count.", "Sign in", "section", "/passwords#vault-items", "vault list records"),
  entry("/passwords#vault-browse-controls", "Vault · Browse controls", "In-page destinations", "Jump to the selected folder title, health filter and item controls.", "Sign in", "section", "/passwords#vault-browse-controls", "filter browse controls"),
  entry("/passwords#vault-sort", "Vault · Sort items", "In-page destinations", "Choose recently updated, alphabetical or weakest-first ordering.", "Sign in", "section", "/passwords#vault-sort", "sort az weakest recent"),
  entry("/passwords#vault-bulk-actions", "Vault · Bulk actions", "In-page destinations", "When Select mode is on, favourite, move or delete several vault items together.", "Sign in", "section", "/passwords#vault-bulk-actions", "bulk select move delete favourite"),

  // WhatsApp sender: controls, account routing, limits, imports and logs.
  entry("/whatsapp#wa-send-control", "WhatsApp · Sending control", "In-page destinations", "Switch the sender on or off and check the tablet and next queued message.", "Sign in", "section", "/whatsapp#wa-send-control", "send switch queue tablet"),
  entry("/whatsapp#wa-account-selection", "WhatsApp · Sending accounts", "In-page destinations", "Choose WhatsApp Business and normal WhatsApp and set their daily share.", "Sign in", "section", "/whatsapp#wa-account-selection", "business normal account split"),
  entry("/whatsapp#wa-limits", "WhatsApp · Sending limits", "In-page destinations", "Set daily message limits, sending window and random gaps.", "Sign in", "section", "/whatsapp#wa-limits", "daily limit schedule gap"),
  entry("/whatsapp#wa-nightly-report", "WhatsApp · Nightly report", "In-page destinations", "Configure report recipients and send a delivery summary now.", "Sign in", "section", "/whatsapp#wa-nightly-report", "report numbers summary"),
  entry("/whatsapp#wa-test-flow", "WhatsApp · Test delivery", "In-page destinations", "Send a test message through the complete server-to-tablet delivery path.", "Sign in", "section", "/whatsapp#wa-test-flow", "test whatsapp tablet"),
  entry("/whatsapp#wa-custom-message", "WhatsApp · Custom message", "In-page destinations", "Send a one-off custom message to a number from the selected WhatsApp account.", "Sign in", "section", "/whatsapp#wa-custom-message", "custom message one off"),
  entry("/whatsapp#wa-sheets", "WhatsApp · Sending sheets", "In-page destinations", "Browse every sending sheet and its people, messages, media, status and per-sheet options.", "Sign in", "section", "/whatsapp#wa-sheets", "campaign sheets contacts messages"),
  entry("/whatsapp#wa-new-sheet", "WhatsApp · Create or import a sheet", "In-page destinations", "Create an empty sending sheet or turn Excel tabs into individual sheets.", "Sign in", "section", "/whatsapp#wa-new-sheet", "new sheet excel import"),
  entry("/whatsapp#wa-contacts-import", "WhatsApp · Import Google contacts", "In-page destinations", "Import a Google Contacts CSV or vCard and create a people sheet.", "Sign in", "section", "/whatsapp#wa-contacts-import", "google contacts csv vcard"),
  entry("/whatsapp#wa-latest-messages", "WhatsApp · Latest messages", "In-page destinations", "Filter message delivery history and inspect the tablet's individual send steps.", "Sign in", "section", "/whatsapp#wa-latest-messages", "delivery log sent failed queue"),

  // SMS sender: campaign settings, GGN Home login-code lane, phones and delivery history.
  entry("/sms#sms-send-control", "SMS · Sending control", "In-page destinations", "Pause or resume Shine One SMS campaigns and review today's totals.", "Sign in", "section", "/sms#sms-send-control", "sms campaigns pause resume"),
  entry("/sms#sms-limits-and-times", "SMS · Limits and sending times", "In-page destinations", "Set per-phone daily and hourly limits, gaps, allowed days and lunch/night windows.", "Sign in", "section", "/sms#sms-limits-and-times", "sms limits schedule"),
  entry("/sms#sms-ggnhome-codes", "SMS · ggnHome login codes", "In-page destinations", "Review the separate SMS lane for ggnHome login verification codes.", "Sign in", "section", "/sms#sms-ggnhome-codes", "otp login verification"),
  entry("/sms#sms-test-phone", "SMS · Test a phone", "In-page destinations", "Send a direct test SMS through a registered SIM phone.", "Sign in", "section", "/sms#sms-test-phone", "test phone sms"),
  entry("/sms#sms-we-three-sheets", "SMS · We Three sheets", "In-page destinations", "Show and configure the imported We Three message campaigns.", "Sign in", "section", "/sms#sms-we-three-sheets", "we three leads campaign sheets"),
  entry("/sms#sms-phones", "SMS · Registered phones", "In-page destinations", "Choose which SMS service each phone sends for and switch sending on or off.", "Sign in", "section", "/sms#sms-phones", "sim phones role enabled"),
  entry("/sms#sms-latest-messages", "SMS · Latest messages", "In-page destinations", "Inspect recent SMS delivery, phone and failure results.", "Sign in", "section", "/sms#sms-latest-messages", "sms logs delivery failed"),

  // Money: reconciliation, categorisation, SMS capture and searchable statements.
  entry("/money#money-bills-to-pay", "Money · Bills to pay", "In-page destinations", "See unpaid bills and mark a bill paid; the Bills page is updated too.", "Sign in", "section", "/money#money-bills-to-pay", "bill payment unpaid"),
  entry("/money#money-storage", "Money · Storage settings", "In-page destinations", "Choose encrypted Stashr storage or an optional Google Sheet copy.", "Sign in", "section", "/money#money-storage", "money storage google sheet"),
  entry("/money#money-sms-start-date", "Money · SMS import start date", "In-page destinations", "Set the earliest date from which Stashr may read bank SMS on the phone.", "Sign in", "dynamic", "/money", "bank sms date import"),
  entry("/money#money-needs-checking", "Money · Needs checking", "In-page destinations", "Review uncertain or unreconciled entries and mark genuine payments or remove mistakes.", "Sign in", "dynamic", "/money", "flagged suspicious unmatched payments"),
  entry("/money#money-quick-categorise", "Money · Quick categorisation", "In-page destinations", "Assign categories to uncategorised payments and reuse a counterparty rule.", "Sign in", "dynamic", "/money", "quick sort category merchant upi"),
  entry("/money#money-category-breakdown", "Money · Category breakdown", "In-page destinations", "Compare spending by category and switch between bars and a table.", "Sign in", "dynamic", "/money", "spend chart categories"),
  entry("/money#money-transactions", "Money · Transactions", "In-page destinations", "Browse, filter and paginate incoming and outgoing payments.", "Sign in", "dynamic", "/money", "transactions payments debit credit"),
  entry("/money#money-gmail-statements", "Money · Gmail statements", "In-page destinations", "Configure bank statement email reading and automatic PDF processing.", "Sign in", "dynamic", "/money", "gmail bank statement pdf"),
  entry("/money#money-reconcile-statement", "Money · Reconcile a bank statement", "In-page destinations", "Upload a bank statement and reconcile its records against captured payments.", "Sign in", "dynamic", "/money", "reconciliation bank pdf csv excel"),
  entry("/money#money-search-statements", "Money · Search saved statements", "In-page destinations", "Search stored statement records by merchant, amount or reference number.", "Sign in", "dynamic", "/money", "search archive statement reference"),
  entry("/money#money-paste-sms", "Money · Paste a bank SMS", "In-page destinations", "Manually add a bank SMS that the phone could not capture.", "Sign in", "dynamic", "/money", "paste bank sms add transaction"),

  // Bills and reminders.
  entry("/bills#bills-whatsapp-reminders", "Bills · WhatsApp group reminders", "In-page destinations", "Choose a WhatsApp group and steps for reminders before a bill is due.", "Sign in", "section", "/bills#bills-whatsapp-reminders", "bill due whatsapp group"),
  entry("/bills#bill-editor", "Bills · Add or edit a bill", "In-page destinations", "Open the bill editor directly to add a bill or update its provider, amount and due date.", "Sign in", "section", "/bills#bill-editor", "new bill edit consumer customer"),
  entry("/bills#bills-unpaid", "Bills · To pay", "In-page destinations", "Review unpaid bills sorted by the soonest due date.", "Sign in", "section", "/bills#bills-unpaid", "unpaid bills upcoming due"),
  entry("/bills#bills-paid", "Bills · Paid history", "In-page destinations", "Browse past paid bills and their dates.", "Sign in", "dynamic", "/bills", "paid history bills"),
  entry("/reminders?tab=mine", "Reminders · My reminders", "In-page destinations", "Open your personal reminders and tasks.", "Sign in", "section", "/reminders?tab=mine", "personal task reminders"),
  entry("/reminders?tab=all", "Reminders · All reminders", "In-page destinations", "Open the combined board for reminders, bills, vehicle expiry, place automations and shared leads.", "Sign in", "section", "/reminders?tab=all", "all board reminders"),
  entry("/reminders?tab=mine#reminder-editor", "Reminders · Create a reminder", "In-page destinations", "Open the reminder editor directly to create a new one-off or repeating task.", "Sign in", "section", "/reminders?tab=mine#reminder-editor", "new reminder task create"),
  entry("/reminders?tab=all#reminders-personal", "Reminders · Personal reminder records", "In-page destinations", "Browse delivery status for your own reminders and tasks.", "Sign in", "section", "/reminders?tab=all#reminders-personal", "my reminders delivery records"),
  entry("/reminders?tab=all#reminders-bills", "Reminders · Bill reminders", "In-page destinations", "Review notifications scheduled before bill due dates.", "Sign in", "section", "/reminders?tab=all#reminders-bills", "bill reminders"),
  entry("/reminders?tab=all#reminders-vehicles", "Reminders · Vehicle expiry reminders", "In-page destinations", "Review insurance, PUC and other vehicle document expiry reminders.", "Sign in", "section", "/reminders?tab=all#reminders-vehicles", "vehicle insurance puc expiry"),
  entry("/reminders?tab=all#reminders-place-automations", "Reminders · Place automations", "In-page destinations", "Review arrival and departure messages sent by place automations.", "Sign in", "section", "/reminders?tab=all#reminders-place-automations", "geofence arrival departure"),
  entry("/reminders?tab=all#reminders-leads-shared", "Reminders · Leads shared on WhatsApp", "In-page destinations", "Review reminders and follow-ups for leads shared from Shine CRM.", "Sign in", "dynamic", "/reminders?tab=all", "lead followup whatsapp share"),

  // Job automation: live controls, questions, jobs, answer bank, log and settings.
  entry("/linkedin#linkedin-send-control", "Job automation · Apply controls", "In-page destinations", "Switch the LinkedIn/Naukri automation on, choose dry-run or submit mode and trigger a search.", "Sign in", "section", "/linkedin#linkedin-send-control", "job apply automation dry run"),
  entry("/linkedin#naukri-settings", "Job automation · Naukri settings", "In-page destinations", "Configure Naukri separately, including dry-run and real-apply controls.", "Sign in", "dynamic", "/linkedin", "naukri search settings apply"),
  entry("/linkedin#linkedin-questions", "Job automation · Questions waiting", "In-page destinations", "Review AI-drafted answers to application questions before saving them.", "Sign in", "dynamic", "/linkedin", "job application questions review answers"),
  entry("/linkedin#linkedin-jobs", "Job automation · Jobs", "In-page destinations", "Filter found jobs and inspect every step taken by the tablet.", "Sign in", "section", "/linkedin#linkedin-jobs", "jobs applications scoring status"),
  entry("/linkedin#linkedin-answer-bank", "Job automation · Answer bank", "In-page destinations", "Review facts the model has learned from approved application answers.", "Sign in", "section", "/linkedin#linkedin-answer-bank", "ai answer bank learned questions"),
  entry("/linkedin#linkedin-run-log", "Job automation · Run log", "In-page destinations", "Filter server and tablet execution logs, including problem-only entries.", "Sign in", "section", "/linkedin#linkedin-run-log", "job automation logs server tablet"),
  entry("/linkedin#linkedin-settings", "Job automation · Settings", "In-page destinations", "Set job searches, locations, minimum match score, schedule, limits and exclusions.", "Sign in", "section", "/linkedin#linkedin-settings", "job search schedule filters"),

  // Photo Cloud: search/filter tools and storage / sharing controls.
  entry("/photos#photo-collection-tabs", "Photo Cloud · Collection views", "In-page destinations", "Switch between Photos, Videos, Drive files, All media and Sync monitor.", "Sign in · Photos", "section", "/photos#photo-collection-tabs", "photo video drive sync tabs"),
  entry("/photos#photo-search", "Photo Cloud · Search", "In-page destinations", "Find media by filename, account, type or source.", "Sign in · Photos", "section", "/photos#photo-search", "media search"),
  entry("/photos#photo-library-filters", "Photo Cloud · Library filters", "In-page destinations", "Filter screenshots and favourites, choose source and sort order.", "Sign in · Photos", "section", "/photos#photo-library-filters", "favorites screenshots sort source"),
  entry("/photos#photo-bulk-actions", "Photo Cloud · Bulk actions", "In-page destinations", "Select visible media to favourite, share or remove it from the Stashr index.", "Sign in · Photos", "dynamic", "/photos", "bulk select favourite share remove"),
  entry("/photos#photo-routing-policy", "Photo Cloud · Storage routing", "In-page destinations", "Manage connected Google accounts, upload priority and routing policy.", "Sign in · Photos", "section", "/photos#photo-routing-policy", "google drive capacity routing account"),
  entry("/photos#photo-backup-queue", "Photo Cloud · Android backup queue", "In-page destinations", "Review Android upload handoff and backup job state.", "Sign in · Photos", "section", "/photos#photo-backup-queue", "android uploads backup jobs"),
  entry("/photos#photo-folders", "Photo Cloud · Drive folders", "In-page destinations", "Create, share and remove folders in the Stashr Photos Drive structure.", "Sign in · Photos", "section", "/photos#photo-folders", "folders share create"),
  entry("/photos#photo-shared-with-me", "Photo Cloud · Shared with me", "In-page destinations", "Open folders shared by another Stashr account. Only appears when someone has shared a folder with you.", "Sign in · Photos", "dynamic", "/photos", "shared folder received"),
  entry("/photos#photo-active-links", "Photo Cloud · Active links", "In-page destinations", "Review and revoke public collection links.", "Sign in · Photos", "section", "/photos#photo-active-links", "share links revoke"),
  entry("/photos#photo-connected-logins", "Photo Cloud · Connected Google logins", "In-page destinations", "Use a Google login already saved in the vault when connecting Drive storage.", "Sign in · Photos", "section", "/photos#photo-connected-logins", "google login vault connect"),

  // Services and per-project details require choosing a project first.
  entry("/services#services-projects", "Services · Project inventory", "In-page destinations", "Choose a project to inspect its providers, usage and runtime dependencies.", "Sign in", "section", "/services#services-projects", "services project inventory"),
  entry("/services#services-deployments", "Services · Project deployments", "In-page destinations", "After selecting a project, inspect its Render deployments and service URLs.", "Sign in · select a project", "dynamic", "/services", "deployments render project"),
  entry("/services#services-usage-limits", "Services · Usage and limits", "In-page destinations", "After selecting a project, compare provider usage against configured limits.", "Sign in · select a project", "dynamic", "/services", "usage quota limit provider"),
  entry("/services#services-connected-services", "Services · Connected services", "In-page destinations", "After selecting a project, inspect connected services whose usage is not read automatically.", "Sign in · select a project", "dynamic", "/services", "connected dependencies integrations"),
  entry("/services#services-code-scan", "Services · Code scan", "In-page destinations", "After selecting a project, inspect repository scanning, missing environment variables and code findings.", "Sign in · select a project", "dynamic", "/services", "repository scan missing env"),
  entry("/services#services-environment-variables", "Services · Environment variables", "In-page destinations", "After selecting a project, inspect environment variable groups and deployment configuration.", "Sign in · select a project", "dynamic", "/services", "env vars configuration secrets"),

  // Render has five first-class views controlled by the URL hash.
  entry("/render#overview", "Render · Overview", "In-page destinations", "Fleet health, attention items, recent operations and connected Render accounts.", "Sign in", "section", "/render#overview", "render fleet overview"),
  entry("/render#services", "Render · Servers and services", "In-page destinations", "Search, filter, group, select and operate the connected Render services.", "Sign in", "section", "/render#services", "render services servers filters"),
  entry("/render#monitoring", "Render · Monitoring", "In-page destinations", "Review usage metrics and monitoring charts for selected services.", "Sign in", "section", "/render#monitoring", "render metrics monitoring charts"),
  entry("/render#incidents", "Render · Incidents", "In-page destinations", "Review active and resolved service incidents.", "Sign in", "section", "/render#incidents", "render incidents alerts"),
  entry("/render#settings", "Render · Settings", "In-page destinations", "Manage connected hosting provider accounts and service preferences.", "Sign in", "section", "/render#settings", "render settings connections"),


  // Overview module cards are individually addressable as well as grouped in the dashboard.
  entry("/dashboard#dashboard-card-home-family", "Overview · Home & family", "In-page destinations", "Jump to device presence, linked tablets, TVs, family phones and recent home state.", "Sign in", "section", "/dashboard#dashboard-card-home-family", "overview home devices family"),
  entry("/dashboard#dashboard-card-automation-jarvis", "Overview · Automation and Jarvis", "In-page destinations", "Jump to schedules, scenes, ETA automation and Jarvis assistant status.", "Sign in", "section", "/dashboard#dashboard-card-automation-jarvis", "jarvis scenes schedules automation"),
  entry("/dashboard#dashboard-card-infrastructure", "Overview · Infrastructure", "In-page destinations", "Jump to server fleet health, local AI runtime, Groq services and background scheduler status.", "Admin", "section", "/dashboard#dashboard-card-infrastructure", "servers vm ai runtime groq"),
  entry("/dashboard#dashboard-card-messaging", "Overview · Messaging", "In-page destinations", "Jump to WhatsApp, SMS and Telegram delivery status.", "Sign in", "section", "/dashboard#dashboard-card-messaging", "whatsapp sms telegram"),
  entry("/dashboard#dashboard-card-work-leads", "Overview · Work and leads", "In-page destinations", "Jump to LinkedIn and Naukri application status plus CRM lead-source sync.", "Sign in", "section", "/dashboard#dashboard-card-work-leads", "linkedin naukri crm leads"),
  entry("/dashboard#dashboard-card-money-bills", "Overview · Money and bills", "In-page destinations", "Jump to spending, income, net balance, payment review and due bills.", "Sign in", "section", "/dashboard#dashboard-card-money-bills", "money expenses income bill"),
  entry("/dashboard#dashboard-card-reminders-vehicles", "Overview · Reminders and vehicles", "In-page destinations", "Jump to pending reminders, next reminder and vehicle document expiry status.", "Sign in", "section", "/dashboard#dashboard-card-reminders-vehicles", "reminders cars expiry documents"),
  entry("/dashboard#dashboard-card-vault-security", "Overview · Vault and security", "In-page destinations", "Jump to vault security score, login and note counts, weak passwords and two-factor status.", "Sign in", "section", "/dashboard#dashboard-card-vault-security", "vault security score passwords 2fa"),
  entry("/dashboard#dashboard-card-projects-hosting", "Overview · Projects and hosting", "In-page destinations", "Jump to project counts, deployment status and recently updated project links.", "Sign in", "section", "/dashboard#dashboard-card-projects-hosting", "projects hosting deployments"),
  entry("/dashboard#dashboard-card-photo-cloud", "Overview · Photo Cloud", "In-page destinations", "Jump to connected Google storage accounts, media index and import status.", "Sign in · Photos", "section", "/dashboard#dashboard-card-photo-cloud", "photo cloud storage google drive"),


  // AI Infrastructure: public member API plus each administrator workspace tab.
  entry("/ai#ai-tab-mine", "AI API · My API", "In-page destinations", "Manage your own Stashr AI API key, request limits and personal usage.", "Sign in", "section", "/ai#ai-tab-mine", "ai key api quota personal usage"),
  entry("/ai?tab=overview#ai-tab-overview", "AI Infrastructure · Overview", "In-page destinations", "View AI gateway status, local runtime health and high-level service activity.", "Admin", "section", "/ai?tab=overview#ai-tab-overview", "ai gateway overview ollama"),
  entry("/ai?tab=keys#ai-tab-keys", "AI Infrastructure · API Manager", "In-page destinations", "Create, inspect, limit and revoke API keys for connected apps and users.", "Admin", "section", "/ai?tab=keys#ai-tab-keys", "api manager keys"),
  entry("/ai?tab=users#ai-tab-users", "AI Infrastructure · Users & access", "In-page destinations", "Manage user access, model permissions and usage limits.", "Admin", "section", "/ai?tab=users#ai-tab-users", "users access permissions"),
  entry("/ai?tab=models#ai-tab-models", "AI Infrastructure · Models", "In-page destinations", "Inspect configured models and model availability.", "Admin", "section", "/ai?tab=models#ai-tab-models", "ai models ollama"),
  entry("/ai?tab=analytics#ai-tab-analytics", "AI Infrastructure · Usage & analytics", "In-page destinations", "Review model and user usage, request counts and token consumption.", "Admin", "section", "/ai?tab=analytics#ai-tab-analytics", "usage analytics tokens requests"),
  entry("/ai?tab=prompts#ai-tab-prompts", "AI Infrastructure · System prompts", "In-page destinations", "Manage system prompts used by Stashr AI services.", "Admin", "section", "/ai?tab=prompts#ai-tab-prompts", "system prompts"),
  entry("/ai?tab=settings#ai-tab-settings", "AI Infrastructure · Settings", "In-page destinations", "Configure the AI gateway, base URL and shared model settings.", "Admin", "section", "/ai?tab=settings#ai-tab-settings", "ai gateway settings"),
  entry("/ai?tab=logs#ai-tab-logs", "AI Infrastructure · Logs", "In-page destinations", "Inspect AI gateway request logs, statuses and error details.", "Admin", "section", "/ai?tab=logs#ai-tab-logs", "ai logs errors requests"),
  entry("/ai?tab=docs#ai-tab-docs", "AI Infrastructure · API docs", "In-page destinations", "Open the authenticated Stashr AI API documentation and examples.", "Admin", "section", "/ai?tab=docs#ai-tab-docs", "ai api documentation examples"),

  // Groq key pool has URL-addressable service, limits and usage tabs.
  entry("/groq?tab=services#groq-tab-services", "Groq Pool · Services & keys", "In-page destinations", "Choose which service may use each Groq key and configure per-service limits.", "Admin", "section", "/groq?tab=services#groq-tab-services", "groq api key assignment services"),
  entry("/groq?tab=limits#groq-tab-limits", "Groq Pool · Limits", "In-page destinations", "Refresh and inspect live Groq request and token limits.", "Admin", "section", "/groq?tab=limits#groq-tab-limits", "groq limits rpd rpm tpd tpm"),
  entry("/groq?tab=usage#groq-tab-usage", "Groq Pool · Usage", "In-page destinations", "Inspect Groq token, request and service usage by key and model.", "Admin", "section", "/groq?tab=usage#groq-tab-usage", "groq usage tokens model"),

  // ggnHome admin has a separate OTP-backed session and seven data tabs.
  entry("/ggnhome-admin?tab=overview#ggnadmin-overview", "ggnHome Admin · Overview", "In-page destinations", "Open the ggnHome admin overview after signing in with its OTP.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=overview#ggnadmin-overview", "ggnhome admin overview"),
  entry("/ggnhome-admin?tab=users#ggnadmin-users", "ggnHome Admin · Users", "In-page destinations", "Inspect ggnHome user records after the admin session is connected.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=users#ggnadmin-users", "ggnhome users management"),
  entry("/ggnhome-admin?tab=properties#ggnadmin-properties", "ggnHome Admin · Properties", "In-page destinations", "Browse the ggnHome property inventory from its admin API.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=properties#ggnadmin-properties", "property listings admin"),
  entry("/ggnhome-admin?tab=toggles#ggnadmin-toggles", "ggnHome Admin · Feature toggles", "In-page destinations", "Inspect ggnHome feature flags and toggle state.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=toggles#ggnadmin-toggles", "feature toggles"),
  entry("/ggnhome-admin?tab=downloads#ggnadmin-downloads", "ggnHome Admin · App downloads", "In-page destinations", "Inspect app download targets and release links configured by ggnHome.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=downloads#ggnadmin-downloads", "app downloads apk"),
  entry("/ggnhome-admin?tab=promos#ggnadmin-promos", "ggnHome Admin · Promos", "In-page destinations", "Browse promotion and promo-code records.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=promos#ggnadmin-promos", "promo promotions codes"),
  entry("/ggnhome-admin?tab=partners#ggnadmin-partners", "ggnHome Admin · Partner access", "In-page destinations", "Review partner accounts and access permissions.", "Admin · ggnHome OTP", "section", "/ggnhome-admin?tab=partners#ggnadmin-partners", "partner access"),

  // Deal Radar model operations and evaluation.
  entry("/deal-model#deal-labeling-control", "Deal Radar · Groq labelling control", "In-page destinations", "Pause or resume Groq labelling while keeping the model and crawl pipeline available.", "Admin", "section", "/deal-model#deal-labeling-control", "deal radar groq labelling toggle"),
  entry("/deal-model#deal-pipeline", "Deal Radar · Pipeline", "In-page destinations", "Inspect the crawl, Groq labelling and model-training pipeline stages.", "Admin", "section", "/deal-model#deal-pipeline", "deal pipeline crawl train"),
  entry("/deal-model#deal-activity", "Deal Radar · Activity", "In-page destinations", "Review recent crawl, labelling and training events.", "Admin", "section", "/deal-model#deal-activity", "deal events activity"),
  entry("/deal-model#deal-model-quality", "Deal Radar · Model quality", "In-page destinations", "Compare model accuracy with the naive reader and previous model.", "Admin", "section", "/deal-model#deal-model-quality", "model evaluation accuracy"),
  entry("/deal-model#deal-crawl", "Deal Radar · Crawl", "In-page destinations", "Inspect crawled Telegram channels, coverage and post counts.", "Admin", "section", "/deal-model#deal-crawl", "telegram crawl channels"),
  entry("/deal-model#deal-groq-labelling", "Deal Radar · Groq labelling", "In-page destinations", "Review Groq requests, tokens, keys, rate limits and rejected outputs.", "Admin", "section", "/deal-model#deal-groq-labelling", "groq label tokens errors"),
  entry("/deal-model#deal-live-comparisons", "Deal Radar · Live comparisons", "In-page destinations", "Compare live Deal Radar rule output, model output and Groq answer.", "Admin", "section", "/deal-model#deal-live-comparisons", "live model compare"),
  entry("/deal-model#deal-model-examples", "Deal Radar · Before and after examples", "In-page destinations", "Review hold-out examples comparing the naive reader, learned model and Groq.", "Admin", "section", "/deal-model#deal-model-examples", "model examples holdout"),
  entry("/deal-model#deal-training-runs", "Deal Radar · Training runs", "In-page destinations", "Inspect model training versions, acceptance and hold-out metrics.", "Admin", "section", "/deal-model#deal-training-runs", "training runs model version"),
  entry("/deal-model#deal-controls", "Deal Radar · Controls", "In-page destinations", "Pause or resume crawl, labelling and training; run a training round and manage the API gate.", "Admin", "section", "/deal-model#deal-controls", "deal model controls gate token"),

  // Security Centre and the account's individual protection areas.
  entry("/security-center#security-center-summary", "Security Centre · Screening summary", "In-page destinations", "Run a breach check and review the overall password security score.", "Sign in", "section", "/security-center#security-center-summary", "security score breach screening"),
  entry("/security-center#security-center-checkpoints", "Security Centre · Checkpoints", "In-page destinations", "Review weak, reused, old and breached password checkpoints.", "Sign in", "section", "/security-center#security-center-checkpoints", "weak reused old passwords"),
  entry("/security-center#security-center-sessions", "Security Centre · Sessions & activity", "In-page destinations", "Review signed-in devices and security activity.", "Sign in", "section", "/security-center#security-center-sessions", "sessions devices activity"),
  entry("/security-center#security-center-account", "Security Centre · Account settings", "In-page destinations", "Jump to password, two-factor and recovery settings.", "Sign in", "section", "/security-center#security-center-account", "account security 2fa"),

  // Server Manager, cron and URL registry sub-functions.
  entry("/server-manager#server-manager-services", "Server Manager · Runtime services", "In-page destinations", "See application services and related infrastructure running on the monitored VM.", "Admin", "section", "/server-manager#server-manager-services", "vm services processes"),
  entry("/server-manager#server-manager-vm-specs", "Server Manager · VM specifications", "In-page destinations", "Inspect CPU, memory, operating system and disk specifications for the monitored VM.", "Admin", "section", "/server-manager#server-manager-vm-specs", "vm hardware memory disk"),
  entry("/server-manager#server-manager-primary-vm", "Server Manager · Primary VM", "In-page destinations", "Jump to the primary VM identity and runtime overview.", "Admin", "section", "/server-manager#server-manager-primary-vm", "oracle vm primary"),
  entry("/server-manager#server-manager-vm-stats", "Server Manager · Live VM metrics", "In-page destinations", "Inspect current CPU, memory, disk and runtime metrics.", "Admin", "section", "/server-manager#server-manager-vm-stats", "live vm metrics cpu ram"),
  entry("/server-manager#server-manager-runtime-summary", "Server Manager · Runtime summary", "In-page destinations", "Inspect the combined service and machine runtime summary.", "Admin", "section", "/server-manager#server-manager-runtime-summary", "runtime summary service state"),
  entry("/cron#cron-project-servers", "Cron · Project servers", "In-page destinations", "Review non-Render servers published by your projects and their ping status.", "Sign in", "section", "/cron#cron-project-servers", "cron project server urls ping"),
  entry("/cron#cron-scheduler-history", "Cron · Scheduler history", "In-page destinations", "Inspect persisted background scheduler runs and individual step outcomes.", "Sign in", "section", "/cron#cron-scheduler-history", "scheduler runs history"),
  entry("/cron#cron-ping-jobs", "Cron · Ping jobs", "In-page destinations", "Manage scheduled pings that keep free web services awake and detect failures.", "Sign in", "section", "/cron#cron-ping-jobs", "ping keepalive cron jobs"),
  entry("/cron#cron-health-routes", "Cron · Health routes", "In-page destinations", "Scan configured servers for GET /health routes and inspect missing endpoints.", "Sign in", "section", "/cron#cron-health-routes", "health route scan"),
  entry("/cron#cron-render-cron-jobs", "Cron · Render cron jobs", "In-page destinations", "Review cron job services deployed on connected Render accounts.", "Sign in", "section", "/cron#cron-render-cron-jobs", "render cron services"),

  // Server inventory, vehicle records and account administration.
  entry("/project-servers#project-servers-summary", "Project Servers · Summary", "In-page destinations", "See the total project servers, enabled services, problems and published lists.", "Sign in", "section", "/project-servers#project-servers-summary", "project server summary"),
  entry("/project-servers#project-servers-filters", "Project Servers · Search and filters", "In-page destinations", "Filter project servers by project, address, published list, health and enabled state.", "Sign in", "section", "/project-servers#project-servers-filters", "project servers search filters"),
  entry("/servers#servers-registry-overview", "Server URLs · Registry overview", "In-page destinations", "See the primary URL, backups, Render connection and last registry change.", "Admin", "section", "/servers#servers-registry-overview", "server urls registry overview"),
  entry("/servers#servers-visitors", "Server URLs · Visitors", "In-page destinations", "Review unique visitors by app or website across day, week, month and all-time windows.", "Admin", "section", "/servers#servers-visitors", "visitors analytics apps"),
  entry("/servers#servers-app-url-list", "Server URLs · App backend URLs", "In-page destinations", "Edit backend URL priority and backups for each registered Stashr app.", "Admin", "section", "/servers#servers-app-url-list", "backend url app registry"),
  entry("/servers#servers-project-lists", "Server URLs · Project lists", "In-page destinations", "Browse public registry lists published by individual projects.", "Admin", "section", "/servers#servers-project-lists", "project registry lists"),
  entry("/servers#servers-published-project-lists", "Server URLs · Published project URLs", "In-page destinations", "Edit each project's published server URL list next to the main app registry.", "Admin", "section", "/servers#servers-published-project-lists", "published project urls"),

  // Admin access, APK rollout and product downloads.
  entry("/admin#admin-user-feature-matrix", "Admin · User feature matrix", "In-page destinations", "Search users and grant or reset feature access per account.", "Admin", "section", "/admin#admin-user-feature-matrix", "user access feature flags"),
  entry("/admin#admin-feature-reference", "Admin · Feature reference", "In-page destinations", "Read what each Stashr feature includes and its default access.", "Admin", "section", "/admin#admin-feature-reference", "feature reference descriptions"),
  entry("/app-updates#app-updates-rollouts", "App Updates · Device rollouts", "In-page destinations", "Choose which linked devices are offered new Stashr, Hub, TV or Location APKs.", "Admin", "section", "/app-updates#app-updates-rollouts", "apk rollout device updates"),
  entry("/apps#apps-main-features", "Apps · Main Stashr features", "In-page destinations", "Jump to the main Stashr Android app feature list.", "Public", "section", "/apps#apps-main-features", "android app features"),
  entry("/apps#apps-main-install", "Apps · Main app installation", "In-page destinations", "Follow the Android Stashr installation steps.", "Public", "section", "/apps#apps-main-install", "install android"),
  entry("/apps#apps-hub-download", "Apps · Stashr Hub", "In-page destinations", "Download and install the always-on home tablet app.", "Public", "section", "/apps#apps-hub-download", "hub tablet apk"),
  entry("/apps#apps-tv-download", "Apps · Stashr TV", "In-page destinations", "Download and install Stashr TV on Android TV.", "Public", "section", "/apps#apps-tv-download", "tv apk android tv"),
  entry("/apps#apps-cast-download", "Apps · Stashr Cast", "In-page destinations", "Download and install Stashr Cast for screen mirroring.", "Public", "section", "/apps#apps-cast-download", "cast mirroring apk"),
  entry("/apps#apps-location-download", "Apps · Stashr Location", "In-page destinations", "Download and install Stashr Location on family phones.", "Public", "section", "/apps#apps-location-download", "location app gps family"),
  entry("/apps#apps-browser-extension", "Apps · Browser extension", "In-page destinations", "Download and install the Stashr autofill browser extension.", "Public", "section", "/apps#apps-browser-extension", "extension autofill chrome"),

  // ShineOne Estate and ggnHome product workspaces.
  entry("/media#shine-media-bulk-upload", "ShineOne Estate · Bulk media upload", "In-page destinations", "Upload photos and videos to a selected property sector or area.", "Admin", "section", "/media#shine-media-bulk-upload", "bulk upload photos videos"),
  entry("/media#shine-media-add-area", "ShineOne Estate · Add an area", "In-page destinations", "Create a new sector or area folder for website media.", "Admin", "section", "/media#shine-media-add-area", "add sector folder area"),
  entry("/media#shine-media-area-list", "ShineOne Estate · Area list", "In-page destinations", "Browse property areas, website visibility and upload health.", "Admin", "section", "/media#shine-media-area-list", "sector area list visible"),
  entry("/media#shine-media-current-area", "ShineOne Estate · Current area files", "In-page destinations", "Manage files and website status for the currently opened sector. Choose an area first.", "Admin · select area", "dynamic", "/media", "media current area files"),
  entry("/shine/crm#shine-crm-summary", "Shine CRM · Lead summary", "In-page destinations", "Review lead totals and CRM summary counts.", "Admin", "section", "/shine/crm#shine-crm-summary", "shine crm lead summary"),
  entry("/shine/crm#shine-crm-navigation", "Shine CRM · Navigation", "In-page destinations", "Open the Leads section within the Shine CRM workspace.", "Admin", "section", "/shine/crm#shine-crm-navigation", "shine crm leads"),
  entry("/shine/crm#shine-crm-stage-filters", "Shine CRM · Lead stage filters", "In-page destinations", "Filter leads by stage, source and lead search.", "Admin", "section", "/shine/crm#shine-crm-stage-filters", "lead stage filter search"),
  entry("/shine/crm#shine-crm-add-lead", "Shine CRM · Add a lead", "In-page destinations", "Open the new lead form to save contact and requirement details.", "Admin", "dynamic", "/shine/crm", "add create lead contact"),
  entry("/shine/crm#shine-crm-edit-lead", "Shine CRM · Edit selected lead", "In-page destinations", "Edit the lead currently selected in the CRM. Select a lead first.", "Admin · select lead", "dynamic", "/shine/crm", "edit lead record"),
  entry("/shine/crm#shine-crm-lead-list", "Shine CRM · Lead list", "In-page destinations", "Browse, select, share, follow up, archive and update lead stages.", "Admin", "section", "/shine/crm#shine-crm-lead-list", "lead list actions whatsapp"),
  entry("/shine/crm#shine-crm-sms-summary", "Shine CRM · SMS delivery summary", "In-page destinations", "Review SMS delivery counts for lead campaigns.", "Admin", "dynamic", "/shine/crm", "sms delivery summary"),
  entry("/shine/ids#shine-ids-documents", "Shine IDs · Google Drive documents", "In-page destinations", "Browse the public Drive ID documents and select files for sending.", "Admin", "section", "/shine/ids#shine-ids-documents", "ids documents folder list"),
  entry("/shine/ids#shine-ids-folder-settings", "Shine IDs · Drive folder settings", "In-page destinations", "Set or refresh the public Google Drive folder used by the ID document library.", "Admin", "section", "/shine/ids#shine-ids-folder-settings", "drive folder config"),
  entry("/shine/ids#shine-ids-toolbar", "Shine IDs · Search and send actions", "In-page destinations", "Search ID documents, select all, send from the Hub tablet or download selected files.", "Admin", "section", "/shine/ids#shine-ids-toolbar", "ids search select send download"),
  entry("/shine/ids#shine-ids-delivery", "Shine IDs · Tablet delivery tracker", "In-page destinations", "Track queued, sent and failed document deliveries by person and file.", "Admin", "dynamic", "/shine/ids", "ids delivery status tracker"),


  // Additional operations and product navigation: each card or data tool is searchable.
  entry("/vehicles#vehicles-whatsapp-reminders", "Vehicles · WhatsApp reminders", "In-page destinations", "Configure a WhatsApp group and notification steps for upcoming vehicle paper expiry.", "Sign in", "section", "/vehicles#vehicles-whatsapp-reminders", "vehicle reminder whatsapp group"),
  entry("/vehicles#vehicle-editor", "Vehicles · Add or edit a vehicle", "In-page destinations", "Open the vehicle editor for registration, chassis, engine and renewal details.", "Sign in", "section", "/vehicles#vehicle-editor", "vehicle add edit registration"),
  entry("/admin#admin-user-feature-matrix", "Admin · User feature matrix", "In-page destinations", "Search Stashr accounts and switch features on or off per user.", "Admin", "section", "/admin#admin-user-feature-matrix", "user matrix feature"),
  entry("/admin#admin-feature-reference", "Admin · Feature reference", "In-page destinations", "Read descriptions and default access for every Stashr feature.", "Admin", "section", "/admin#admin-feature-reference", "features reference access"),
  entry("/app-updates#app-updates-rollouts", "App Updates · Device rollouts", "In-page destinations", "Control which linked Stashr, Hub, TV and Location devices are offered new builds.", "Admin", "section", "/app-updates#app-updates-rollouts", "app rollout device release"),
  entry("/servers#servers-registry-overview", "Server URLs · Registry overview", "In-page destinations", "Review primary and backup URLs, Render sync status and last registry changes.", "Admin", "section", "/servers#servers-registry-overview", "server registry primary backup"),
  entry("/servers#servers-visitors", "Server URLs · Visitor analytics", "In-page destinations", "See hashed unique visitor counts by app for today, 7 days, 30 days and all time.", "Admin", "section", "/servers#servers-visitors", "server visitor stats"),
  entry("/servers#servers-app-url-list", "Server URLs · App URL registry", "In-page destinations", "Edit each app's primary backend URL and backup list.", "Admin", "section", "/servers#servers-app-url-list", "backend url list app"),
  entry("/servers#servers-project-lists", "Server URLs · Project URL lists", "In-page destinations", "Find public URL lists published by each project.", "Admin", "section", "/servers#servers-project-lists", "project list registry"),
  entry("/servers#servers-published-project-lists", "Server URLs · Project list editor", "In-page destinations", "Edit the published URLs that project apps load from the registry.", "Admin", "section", "/servers#servers-published-project-lists", "project urls editor"),
  entry("/project-servers#project-servers-summary", "Project Servers · Summary", "In-page destinations", "Review project server counts, enabled state and connectivity problems.", "Sign in", "section", "/project-servers#project-servers-summary", "project servers counts status"),
  entry("/project-servers#project-servers-filters", "Project Servers · Search and filters", "In-page destinations", "Search and filter server records by project, host, enabled state and health.", "Sign in", "section", "/project-servers#project-servers-filters", "project servers filter"),
  entry("/server-manager#server-manager-services", "Server Manager · Runtime services", "In-page destinations", "Inspect application and infrastructure services running on the monitored VM.", "Admin", "section", "/server-manager#server-manager-services", "runtime services vm"),
  entry("/server-manager#server-manager-vm-specs", "Server Manager · VM specifications", "In-page destinations", "Review CPU, memory, disk and operating-system specifications.", "Admin", "section", "/server-manager#server-manager-vm-specs", "vm specs hardware"),
  entry("/server-manager#server-manager-primary-vm", "Server Manager · Primary VM", "In-page destinations", "Jump to the primary VM identity and summary.", "Admin", "section", "/server-manager#server-manager-primary-vm", "primary vm oracle"),
  entry("/server-manager#server-manager-vm-stats", "Server Manager · Live VM metrics", "In-page destinations", "Inspect current CPU, memory and disk metrics for the monitored VM.", "Admin", "section", "/server-manager#server-manager-vm-stats", "live vm metrics"),
  entry("/server-manager#server-manager-runtime-summary", "Server Manager · Runtime summary", "In-page destinations", "See the combined service inventory and VM runtime summary.", "Admin", "section", "/server-manager#server-manager-runtime-summary", "vm runtime summary"),
  entry("/cron#cron-project-servers", "Cron · Project servers", "In-page destinations", "Review ping status for servers published by your projects.", "Sign in", "section", "/cron#cron-project-servers", "cron server ping"),
  entry("/cron#cron-scheduler-history", "Cron · Scheduler history", "In-page destinations", "Review persisted scheduler runs and individual task results.", "Sign in", "section", "/cron#cron-scheduler-history", "scheduler history"),
  entry("/cron#cron-ping-jobs", "Cron · Ping jobs", "In-page destinations", "Manage scheduled pings to keep web services awake and report failures.", "Sign in", "section", "/cron#cron-ping-jobs", "keepalive scheduled jobs"),
  entry("/cron#cron-health-routes", "Cron · Health routes", "In-page destinations", "Scan servers for GET /health endpoints and find missing routes.", "Sign in", "section", "/cron#cron-health-routes", "health route scan"),
  entry("/cron#cron-render-cron-jobs", "Cron · Render cron jobs", "In-page destinations", "Review cron job services in connected Render accounts.", "Sign in", "section", "/cron#cron-render-cron-jobs", "render cron"),
  entry("/apps#apps-main-features", "Apps · Main Stashr features", "In-page destinations", "Jump to the feature list for the main Stashr Android app.", "Public", "section", "/apps#apps-main-features", "android features"),
  entry("/apps#apps-main-install", "Apps · Main app install guide", "In-page destinations", "Follow the Android installation steps for the main Stashr app.", "Public", "section", "/apps#apps-main-install", "install guide"),
  entry("/apps#apps-hub-download", "Apps · Hub tablet app", "In-page destinations", "Download and install the always-on Stashr Hub tablet app.", "Public", "section", "/apps#apps-hub-download", "hub download apk"),
  entry("/apps#apps-tv-download", "Apps · TV app", "In-page destinations", "Download and install Stashr TV on an Android TV.", "Public", "section", "/apps#apps-tv-download", "tv app download"),
  entry("/apps#apps-cast-download", "Apps · Cast app", "In-page destinations", "Download and install Stashr Cast for screen mirroring.", "Public", "section", "/apps#apps-cast-download", "cast app mirror"),
  entry("/apps#apps-location-download", "Apps · Location app", "In-page destinations", "Download and install Stashr Location on a family phone.", "Public", "section", "/apps#apps-location-download", "family location gps"),
  entry("/apps#apps-browser-extension", "Apps · Browser extension", "In-page destinations", "Download the Stashr autofill extension and view installation steps.", "Public", "section", "/apps#apps-browser-extension", "chrome extension autofill"),
  entry("/media#shine-media-bulk-upload", "ShineOne Estate · Bulk media upload", "In-page destinations", "Upload multiple photos and videos to a selected sector or area.", "Admin", "section", "/media#shine-media-bulk-upload", "shine media bulk upload"),
  entry("/media#shine-media-add-area", "ShineOne Estate · Add area", "In-page destinations", "Create a new property sector or area folder.", "Admin", "section", "/media#shine-media-add-area", "add sector area"),
  entry("/media#shine-media-area-list", "ShineOne Estate · Area list", "In-page destinations", "Review media folders and whether each area is shown on the website.", "Admin", "section", "/media#shine-media-area-list", "area list media"),
  entry("/media#shine-media-current-area", "ShineOne Estate · Current area media", "In-page destinations", "Manage files for the area currently opened; choose a sector first.", "Admin · select area", "dynamic", "/media", "area file upload delete"),
  entry("/shine/crm#shine-crm-summary", "Shine CRM · Summary", "In-page destinations", "Review totals and current lead counts.", "Admin", "section", "/shine/crm#shine-crm-summary", "crm lead summary"),
  entry("/shine/crm#shine-crm-navigation", "Shine CRM · Leads navigation", "In-page destinations", "Open the leads view in Shine CRM.", "Admin", "section", "/shine/crm#shine-crm-navigation", "crm navigation"),
  entry("/shine/crm#shine-crm-stage-filters", "Shine CRM · Filters", "In-page destinations", "Search leads and filter them by current stage.", "Admin", "section", "/shine/crm#shine-crm-stage-filters", "lead stage filter"),
  entry("/shine/crm#shine-crm-add-lead", "Shine CRM · Add a lead", "In-page destinations", "Open the lead creation form to capture contact and requirement details.", "Admin", "dynamic", "/shine/crm", "add lead contact"),
  entry("/shine/crm#shine-crm-edit-lead", "Shine CRM · Edit a lead", "In-page destinations", "Edit the selected CRM lead. Select a lead first.", "Admin · select lead", "dynamic", "/shine/crm", "edit lead"),
  entry("/shine/crm#shine-crm-lead-list", "Shine CRM · Lead list", "In-page destinations", "Review, select, update, share and follow up leads.", "Admin", "section", "/shine/crm#shine-crm-lead-list", "lead list share followup"),
  entry("/shine/crm#shine-crm-sms-summary", "Shine CRM · SMS summary", "In-page destinations", "See delivery counts for SMS campaigns tied to leads.", "Admin · data dependent", "dynamic", "/shine/crm", "sms lead summary"),
  entry("/shine/ids#shine-ids-documents", "Shine IDs · Documents", "In-page destinations", "Browse ID documents loaded from the configured Drive folder.", "Admin", "section", "/shine/ids#shine-ids-documents", "ids documents"),
  entry("/shine/ids#shine-ids-folder-settings", "Shine IDs · Folder settings", "In-page destinations", "Configure or refresh the public Google Drive folder for ID documents.", "Admin", "section", "/shine/ids#shine-ids-folder-settings", "drive folder"),
  entry("/shine/ids#shine-ids-toolbar", "Shine IDs · Search and send", "In-page destinations", "Search documents, select files and send them from the Hub tablet or download them.", "Admin", "section", "/shine/ids#shine-ids-toolbar", "ids send search download"),
  entry("/shine/ids#shine-ids-delivery", "Shine IDs · Delivery tracker", "In-page destinations", "Track WhatsApp document delivery by file and recipient. Appears after a batch is started.", "Admin · batch required", "dynamic", "/shine/ids", "ids delivery tracker"),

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
