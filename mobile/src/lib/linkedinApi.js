import { request } from "./api";

/* Job auto-apply calls (server/router/linkedin.js): LinkedIn and Naukri share one dispatcher. */
export const jobs = {
  overview: () => request("/linkedin?jobs=0", { timeout: 30000 }),
  list: (status = "all", platform = "all", page = 1) => request(`/linkedin/jobs?status=${status}&platform=${platform}&page=${page}&pageSize=20`, { timeout: 30000 }),
  saveLinkedIn: (body) => request("/linkedin/settings", { method: "PUT", body, timeout: 30000 }),
  saveNaukri: (body) => request("/naukri/settings", { method: "PUT", body, timeout: 30000 }),
  searchNow: () => request("/linkedin/search-now", { method: "POST", body: {}, timeout: 40000 }),
  answer: (id, answer) => request(`/linkedin/questions/${id}`, { method: "POST", body: { answer }, timeout: 30000 }),
  retry: (id) => request(`/linkedin/jobs/${id}/retry`, { method: "POST", body: {}, timeout: 30000 }),
  skip: (id) => request(`/linkedin/jobs/${id}/skip`, { method: "POST", body: {}, timeout: 30000 }),
  external: () => request("/linkedin/external", { timeout: 30000 }),
};
