"use client";

import { useActionState } from "react";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { inputClass, labelClass } from "@/components/ui";
import { IDLE } from "@/lib/action-state";
import { createWorkspace } from "./actions";

export function CreateWorkspaceForm() {
  const [state, formAction] = useActionState(createWorkspace, IDLE);

  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1">
        <label htmlFor="workspace-name" className={labelClass}>
          Business name
        </label>
        <input
          id="workspace-name"
          name="name"
          required
          maxLength={80}
          className={inputClass}
          placeholder="Northwind Outdoor"
        />
      </div>
      <SubmitButton pendingText="Creating...">Create workspace</SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
