"use server";

import { refresh } from "next/cache";
import { type ActionState, failure, success } from "@/lib/action-state";
import { MANAGER_ROLES } from "@/lib/auth/permissions";
import { requireMembership } from "@/lib/auth/require-membership";
import { failureFrom } from "@/lib/server-actions";
import { firstError, workspaceIdSchema } from "@/lib/validation";
import { MAX_NAME_CHARACTERS, MAX_STARTERS, startersSchema, widgetSettingsSchema } from "@/lib/widget/settings";

// The same steps as every action: check the form, check the role, change it
// as that person so RLS applies too, refresh the page.

export async function createWidget(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = workspaceIdSchema.safeParse(formData.get("workspaceId"));
  if (!parsed.success) return failure(firstError(parsed.error));
  const workspaceId = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { data: workspace, error: nameError } = await supabase
      .from("workspaces")
      .select("name")
      .eq("id", workspaceId)
      .single();
    if (nameError) throw nameError;

    const { error } = await supabase
      .from("widgets")
      .insert({ workspace_id: workspaceId, bot_name: workspace.name.slice(0, MAX_NAME_CHARACTERS).trim() });
    // 23505: a teammate set it up a moment ago. Then there is nothing to do.
    if (error && error.code !== "23505") throw error;

    refresh();
    return success("The widget is ready to set up.");
  } catch (error) {
    return failureFrom(error, "createWidget");
  }
}

export async function saveWidget(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = widgetSettingsSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    enabled: formData.get("enabled") === "on",
    confirmed: formData.get("confirmed") === "on",
    name: formData.get("name"),
    greeting: formData.get("greeting"),
    color: formData.get("color"),
    sites: formData.get("sites"),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, enabled, confirmed, name, ...look } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { data: before, error: readError } = await supabase
      .from("widgets")
      .select("enabled")
      .eq("workspace_id", workspaceId)
      .single();
    if (readError) throw readError;

    const switchedOn = enabled && !before.enabled;
    if (switchedOn && !confirmed) {
      return failure("Tick the box that says visitors will be able to read parts of your documents.");
    }

    const { error } = await supabase
      .from("widgets")
      .update({
        ...look,
        enabled,
        bot_name: name,
        ...(switchedOn ? { documents_public_at: new Date().toISOString() } : {}),
      })
      .eq("workspace_id", workspaceId);
    if (error) throw error;

    refresh();
    if (switchedOn) return success("Saved. The widget is on.");
    return success(enabled || !before.enabled ? "Saved." : "Saved. The widget is off.");
  } catch (error) {
    return failureFrom(error, "saveWidget");
  }
}

export async function saveStarters(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = startersSchema.safeParse({
    workspaceId: formData.get("workspaceId"),
    questions: Array.from({ length: MAX_STARTERS }, (_, index) => formData.get(`question-${index + 1}`) ?? ""),
  });
  if (!parsed.success) return failure(firstError(parsed.error));
  const { workspaceId, questions } = parsed.data;

  try {
    const { supabase } = await requireMembership(workspaceId, MANAGER_ROLES);
    const { data: before, error: readError } = await supabase
      .from("widget_starters")
      .select("position, question")
      .eq("workspace_id", workspaceId);
    if (readError) throw readError;

    for (const [index, question] of questions.entries()) {
      const position = index + 1;
      const saved = before.find((starter) => starter.position === position);
      // An unchanged question keeps its saved answer.
      if ((saved?.question ?? "") === question) continue;
      const starters = supabase.from("widget_starters");
      const { error } = !question
        ? await starters.delete().eq("workspace_id", workspaceId).eq("position", position)
        : saved
          ? await starters.update({ question }).eq("workspace_id", workspaceId).eq("position", position)
          : await starters.insert({ workspace_id: workspaceId, position, question });
      if (error) throw error;
    }

    refresh();
    return success("Saved.");
  } catch (error) {
    return failureFrom(error, "saveStarters");
  }
}
