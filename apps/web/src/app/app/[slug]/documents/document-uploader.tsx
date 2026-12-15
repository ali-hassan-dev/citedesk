"use client";

import { useRouter } from "next/navigation";
import { type DragEvent, useRef, useState } from "react";
import { ACCEPT_ATTRIBUTE, checkFileBeforeUpload } from "@/lib/documents/files";
import { getBrowserClient } from "@/lib/supabase/browser";
import { finishUpload, startUpload } from "./actions";

type Outcome = { key: string; ok: boolean; text: string };

/**
 * Adds files one at a time: the server starts the upload and checks the
 * limits, the browser sends the file straight to Storage, then the server
 * queues it. The drop zone is a real button, so it works with a keyboard and
 * screen readers as well as with drag and drop.
 */
export function DocumentUploader({ workspaceId }: { workspaceId: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState("");
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);

  async function uploadOne(file: File): Promise<Outcome> {
    const key = `${file.name}-${file.size}-${file.lastModified}`;
    const problem = checkFileBeforeUpload(file);
    if (problem) return { key, ok: false, text: problem };

    const started = await startUpload({ workspaceId, name: file.name, size: file.size });
    if (!started.ok) return { key, ok: false, text: `${file.name}: ${started.message}` };

    const { error } = await getBrowserClient()
      .storage.from("documents")
      .uploadToSignedUrl(started.path, started.token, file, { contentType: started.contentType, upsert: false });
    if (error) {
      return { key, ok: false, text: `${file.name} didn't upload. Check your connection, delete it and try again.` };
    }

    const finished = await finishUpload({ workspaceId, documentId: started.documentId });
    if (!finished.ok) return { key, ok: false, text: `${file.name}: ${finished.message}` };
    return { key, ok: true, text: `Added ${file.name}. Checking it now.` };
  }

  async function handleFiles(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (files.length === 0 || busy) return;
    setBusy(true);
    setOutcomes([]);
    try {
      for (const [index, file] of files.entries()) {
        setProgress(files.length > 1 ? `Uploading ${index + 1} of ${files.length}: ${file.name}` : `Uploading ${file.name}`);
        let outcome: Outcome;
        try {
          outcome = await uploadOne(file);
        } catch {
          outcome = { key: file.name, ok: false, text: `${file.name}: something went wrong on our side. Please try again.` };
        }
        setOutcomes((previous) => [...previous, outcome]);
      }
    } finally {
      setProgress("");
      setBusy(false);
      // The list adds each new document live by itself. This refresh updates
      // the usage meters, once for the whole batch: a refresh asked for
      // between files waits behind the next file's server actions anyway.
      router.refresh();
    }
  }

  function onDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setDragging(false);
    void handleFiles(event.dataTransfer.files);
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        aria-describedby="upload-hint"
        className={`flex w-full flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900 disabled:cursor-wait disabled:opacity-70 ${
          dragging ? "border-zinc-900 bg-zinc-100" : "border-zinc-300 bg-white hover:bg-zinc-50"
        }`}
      >
        <span className="text-base font-medium text-zinc-900">{busy ? "Uploading..." : "Add documents"}</span>
        <span className="text-sm text-zinc-600">Choose files, or drop them here</span>
      </button>
      <p id="upload-hint" className="text-xs text-zinc-500">
        PDF, Markdown (.md) or plain text (.txt), up to 10 MB each.
      </p>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTRIBUTE}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void handleFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <p role="status" className="text-sm text-zinc-600">
        {progress}
      </p>
      {outcomes.length > 0 ? (
        <ul className="space-y-1">
          {outcomes.map((outcome) => (
            <li
              key={outcome.key}
              role={outcome.ok ? undefined : "alert"}
              className={`text-sm ${outcome.ok ? "text-emerald-700" : "text-red-700"}`}
            >
              {outcome.text}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
