"use client";

import { useActionState, useState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, labelClass } from "@/components/ui";
import { type ActionState, IDLE } from "@/lib/action-state";
import { MAX_PAGE_ADDRESS_CHARACTERS } from "@/lib/documents/page-address";
import { importWebPage } from "./actions";

/** Adds one web page by its address. The list shows its progress live. */
export function WebPageImporter({ workspaceId }: { workspaceId: string }) {
  const [address, setAddress] = useState("");
  const [state, formAction] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await importWebPage(previous, formData);
    // After a mistake the address stays, so it can be corrected. So does the
    // next address, if someone started typing it while this one was sent.
    if (result.status === "success") setAddress((current) => (current === formData.get("url") ? "" : current));
    return result;
  }, IDLE);

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <label htmlFor="page-address" className={labelClass}>
        Import a web page
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        {/* Not type="url": the browser would refuse "example.com/help", which we accept. */}
        <input
          id="page-address"
          name="url"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={MAX_PAGE_ADDRESS_CHARACTERS}
          placeholder="https://example.com/help/returns"
          aria-describedby="page-address-hint"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          className={inputClass}
        />
        <SubmitButton variant="secondary" pendingText="Importing..." className="shrink-0">
          Import page
        </SubmitButton>
      </div>
      <p id="page-address-hint" className="text-xs text-zinc-500">
        One public page at a time, up to 2 MB. Links on it are not followed. Re-index fetches it again.
      </p>
      <FormMessage state={state} />
    </form>
  );
}
