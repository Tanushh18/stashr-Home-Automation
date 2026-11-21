import { request, requestBytes } from "./api";

/* The Money calls (server/router/expenses.js). Transactions live only in the owner's Google Sheet; the server reads and writes it. */
const j = (path, method, body, timeout) => request(path, { method, body, timeout });

export const money = {
  settings: () => request("/expenses/settings"),
  saveSheet: (sheetUrl) => j("/expenses/sheet", "PUT", { sheetUrl }, 40000),
  start: (date) => j("/expenses/start", "POST", { date }),
  syncDone: (result) => j("/expenses/sync-done", "POST", { result }, 20000),
  sms: (messages) => j("/expenses/sms", "POST", { messages }, 60000),
  list: (month) => request(`/expenses${month ? `?month=${encodeURIComponent(month)}` : ""}`, { timeout: 40000 }),
  setCategory: (index, category, remember) => j("/expenses/category", "PUT", { index, category, remember: Boolean(remember) }, 40000),
  uncategorized: (month) => request(`/expenses/uncategorized${month ? `?month=${encodeURIComponent(month)}` : ""}`, { timeout: 30000 }),
  setAmount: (index, amount) => j("/expenses/amount", "PUT", { index, amount }, 30000),
  setDescription: (index, description) => j("/expenses/description", "PUT", { index, description }, 30000),
  review: (index, action) => j("/expenses/review", "PUT", { index, action }, 40000),
  // A locked Excel file: the password goes in a header (URL-encoded), never the address. month = "YYYY-MM" to match only that month.
  statement: (filename, bytes, { password, month } = {}) => requestBytes(
    `/expenses/statement?filename=${encodeURIComponent(filename)}${month ? `&month=${encodeURIComponent(month)}` : ""}`, bytes,
    { timeout: 120000, headers: password ? { "X-Statement-Password": encodeURIComponent(password) } : undefined }),
  recheck: (month) => j(`/expenses/statement/recheck${month ? `?month=${encodeURIComponent(month)}` : ""}`, "POST", undefined, 120000),
  // Statements kept (encrypted) for searching later.
  savedStatements: () => request("/expenses/statement/saved", { timeout: 30000 }),
  searchStatements: (q, month) => request(`/expenses/statement/search?q=${encodeURIComponent(q)}${month ? `&month=${encodeURIComponent(month)}` : ""}`, { timeout: 30000 }),
  balance: (month, bank) => request(`/expenses/balance?${month ? `month=${encodeURIComponent(month)}` : ""}${bank !== undefined && bank !== "" ? `&bank=${encodeURIComponent(bank)}` : ""}`, { timeout: 30000 }),
  dedupe: () => j("/expenses/dedupe", "POST", undefined, 40000),
  addManual: (body) => j("/expenses/manual", "POST", body, 30000),
  // Only an entry added by hand can be deleted.
  deleteManual: (index) => j("/expenses/manual", "DELETE", { index }, 30000),
  // Keep every entry for life (Stashr storage only).
  forever: (on) => j("/expenses/forever", "PUT", { on: Boolean(on) }, 40000),
  // Statement PDFs from Gmail (read-only), opened with a saved password and checked like an upload.
  gmail: () => request("/expenses/gmail", { timeout: 30000 }),
  gmailStart: () => j("/expenses/gmail/start", "POST", undefined, 30000),
  gmailSave: (body) => j("/expenses/gmail", "PUT", body, 30000),
  gmailImport: () => j("/expenses/gmail/import", "POST", undefined, 180000),
  gmailOff: () => j("/expenses/gmail", "DELETE", undefined, 30000),
  deleteSavedStatement: (id) => j(`/expenses/statement/saved/${id}`, "DELETE"),
};
