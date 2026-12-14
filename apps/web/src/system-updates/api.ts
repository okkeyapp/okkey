import { getApiBaseUrl } from "../api/client";
import type { SystemUpdateComponent, SystemUpdateJob, SystemUpdateStatus } from "./visibility";

async function request<T>(accessToken: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const body = (await response.json()) as T & { error?: string; message?: string };
  if (!response.ok) {
    const error = new Error(body.message || "Request failed");
    (error as Error & { code?: string; status?: number }).code = body.error;
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return body;
}

export async function fetchSystemUpdateStatus(accessToken: string): Promise<SystemUpdateStatus> {
  return request<SystemUpdateStatus>(accessToken, "/system/updates");
}

export async function markSystemUpdateSeen(
  accessToken: string,
  component: SystemUpdateComponent,
  version: string,
): Promise<void> {
  await request(accessToken, "/system/updates/seen", {
    method: "POST",
    body: JSON.stringify({ component, version }),
  });
}

export async function dismissSystemUpdate(
  accessToken: string,
  component: SystemUpdateComponent,
  version: string,
): Promise<void> {
  await request(accessToken, "/system/updates/dismiss", {
    method: "POST",
    body: JSON.stringify({ component, version }),
  });
}

export async function applySystemUpdate(
  accessToken: string,
  body: { source: "feed"; component: SystemUpdateComponent } | { source: "file"; document: unknown },
): Promise<SystemUpdateJob> {
  const response = await request<{ job: SystemUpdateJob }>(accessToken, "/system/updates/apply", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return response.job;
}

/**
 * Upload a raw offline release zip via the streaming apply-archive endpoint.
 * Optional `onProgress` receives 0–100 while the request body is uploading.
 */
export async function applyOfflineArchiveUpload(
  accessToken: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<SystemUpdateJob> {
  const url = `${getApiBaseUrl()}/system/updates/apply-archive`;
  if (typeof XMLHttpRequest === "undefined" || !onProgress) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/zip",
      },
      body: file,
    });
    const body = (await response.json()) as { job?: SystemUpdateJob; error?: string; message?: string };
    if (!response.ok) {
      const error = new Error(body.message || "Request failed");
      (error as Error & { code?: string; status?: number }).code = body.error;
      (error as Error & { status?: number }).status = response.status;
      throw error;
    }
    if (!body.job) {
      throw new Error("Request failed");
    }
    return body.job;
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("Authorization", `Bearer ${accessToken}`);
    xhr.setRequestHeader("Content-Type", "application/zip");
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) {
        return;
      }
      onProgress(Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100))));
    };
    xhr.onload = () => {
      let parsed: { job?: SystemUpdateJob; error?: string; message?: string } = {};
      try {
        parsed = JSON.parse(xhr.responseText) as typeof parsed;
      } catch {
        parsed = {};
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const error = new Error(parsed.message || "Request failed");
        (error as Error & { code?: string; status?: number }).code = parsed.error;
        (error as Error & { status?: number }).status = xhr.status;
        reject(error);
        return;
      }
      if (!parsed.job) {
        reject(new Error("Request failed"));
        return;
      }
      resolve(parsed.job);
    };
    xhr.onerror = () => reject(new Error("Request failed"));
    xhr.send(file);
  });
}

export async function fetchSystemUpdateJob(accessToken: string, jobId: string): Promise<SystemUpdateJob> {
  const response = await request<{ job: SystemUpdateJob }>(
    accessToken,
    `/system/updates/jobs/${encodeURIComponent(jobId)}`,
  );
  return response.job;
}
