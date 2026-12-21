"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useRef, useState } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

type Settings = {
  preview: boolean;
  available: boolean;
  catalog: Record<string, string[]>;
  credentials: {
    provider: string;
    model: string;
    masked: string;
    checkedAt: string | null;
    checkStatus: keyof typeof checks | null;
  }[];
};
const checks = {
  connected: "Model accessible",
  unavailable: "Connection check unavailable",
  denied: "Access denied",
  unsupported: "Model unavailable or unsupported"
};
const names: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic" };
const path = "/llm-credentials";

export function ProviderCard({ artistId, isOwner }: { artistId: string; isOwner: boolean }) {
  const [data, setData] = useState<Settings>();
  const [provider, setProvider] = useState("openai");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    scopedApiFetch(artistId)<Settings>(path, { signal: controller.signal, cache: "no-store" })
      .then(setData).catch(() => {
        if (!controller.signal.aborted) setMessage("Provider settings unavailable. Reload to try again.");
      });
    return () => controller.abort();
  }, [artistId]);

  const canManage = isOwner && data?.preview === false;

  async function submit(action: "save" | "remove" | "test", selected: string, model?: string) {
    const json = action === "save" ? { action, provider: selected, model, apiKey: field.current?.value.trim() }
      : { action, provider: selected };
    if (field.current) field.current.value = "";
    setBusy(true);
    setMessage("");
    try {
      const updated = await scopedApiFetch(artistId)<Settings>(path, { method: "POST", json, redirect: "error", cache: "no-store" });
      setData(updated);
      const row = updated.credentials.find(item => item.provider === selected);
      const result = row?.checkedAt && row.checkStatus ? checks[row.checkStatus] : checks.unavailable;
      setMessage(action === "save" ? "Key saved. Choose Test to check access." :
        action === "remove" ? "Key removed from this band." : (names[selected] ?? "Provider") + " - " + result);
    } catch (error) {
      setMessage(error instanceof ApiHttpError && error.status === 429 ? "Wait a minute before testing again." :
        error instanceof ApiHttpError && error.status === 400 ? "Check the provider, model and key." : "Couldn’t complete that request. Reload and try again.");
    } finally {
      setBusy(false);
    }
  }

  return <SurfaceCard>
    <section id="ai-providers" aria-labelledby="providers-title" className="scroll-mt-24 space-y-4 text-sm [overflow-wrap:anywhere]">
      <div>
        <p className="sb-label">Duder</p>
        <h2 className="text-lg font-semibold" id="providers-title">AI providers</h2>
      </div>
      <p>Saving a key doesn’t turn on AI. Test checks model access without sending band content.</p>
      {data?.credentials.map(row => <div key={row.provider} className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <p className="font-semibold">{names[row.provider] ?? "Unsupported provider"} · {row.masked}</p>
        <p>{row.model}</p>
        <p>{row.checkedAt && row.checkStatus ? `${checks[row.checkStatus]} · ${new Date(row.checkedAt).toLocaleString()}` : "Not checked yet"}</p>
        {canManage && data.catalog[row.provider] && <div className="flex flex-wrap gap-2">
          <button className="sb-btn-secondary min-h-11" disabled={busy || !data.available} onClick={() => submit("test", row.provider)}>Test</button>
          <button className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => submit("remove", row.provider)}>Remove</button>
        </div>}
      </div>)}
      {data?.preview && <p>Shared preview is read-only. Sign in privately to manage keys.</p>}
      {!isOwner && <p>Only band owners can manage keys.</p>}
      {data && !data.available && <p>Key storage and testing are unavailable.</p>}
      {canManage && data?.available && <form autoComplete="off" className="space-y-3" onSubmit={event => {
        event.preventDefault();
        void submit("save", provider, String(new FormData(event.currentTarget).get("model")));
      }}>
        <label className="sb-label block space-y-1">Provider
          <select className="sb-select min-h-11 w-full" disabled={busy} value={provider} onChange={event => {
            if (field.current) field.current.value = "";
            setMessage("");
            setProvider(event.target.value);
          }}>{Object.keys(data.catalog).map(id => <option key={id} value={id}>{names[id]}</option>)}</select>
        </label>
        <label className="sb-label block space-y-1">Model
          <select key={provider} name="model" className="sb-select min-h-11 w-full" disabled={busy}>
            {data.catalog[provider]?.map(model => <option key={model}>{model}</option>)}
          </select>
        </label>
        <label className="sb-label block space-y-1">API key
          <input ref={field} type="password" required disabled={busy} autoComplete="off" spellCheck={false}
            className="sb-input min-h-11 w-full" maxLength={512} placeholder="Paste a new key" />
        </label>
        <button className="sb-btn-primary min-h-11" disabled={busy}>
          {data.credentials.some(row => row.provider === provider) ? "Replace key" : "Save key"}
        </button>
      </form>}
      <p role="status">{busy ? "Working…" : message || (!data && "Loading providers…")}</p>
    </section>
  </SurfaceCard>;
}
