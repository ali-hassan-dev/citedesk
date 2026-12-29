import "server-only";
import { readSources } from "@/lib/chat/conversations";
import { chooseModels, neuronsToReserve } from "@/lib/chat/models";
import { serverEnv } from "@/lib/env.server";
import { createClient } from "@/lib/supabase/server";
import type { Starter } from "./session";

// Reads for the Widget page. They run as the signed-in user, so RLS returns
// only this workspace's settings, and only to its members.

export type WidgetSettings = {
  publicKey: string;
  enabled: boolean;
  name: string;
  greeting: string;
  color: string;
  sites: string[];
};

export type WidgetUsage = {
  questions: number;
  /** Of what visitors of this workspace may use today, 0 to 100. */
  percent: number;
  hasRoom: boolean;
};

/** Null until somebody set the widget up. */
export async function getWidget(workspaceId: string): Promise<WidgetSettings | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("widgets")
    .select("public_key, enabled, bot_name, greeting, color, sites")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { public_key: publicKey, bot_name: name, ...rest } = data;
  return { ...rest, publicKey, name };
}

export async function listStarters(workspaceId: string): Promise<Starter[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("widget_starters")
    .select("position, question, answer, sources")
    .eq("workspace_id", workspaceId)
    .order("position");
  if (error) throw error;
  return data.map((starter) => ({ ...starter, sources: readSources(starter.sources) }));
}

export async function getWidgetUsage(workspaceId: string): Promise<WidgetUsage | null> {
  const supabase = await createClient();
  const model = chooseModels(serverEnv().CHAT_MODEL)[0]!;
  const { data, error } = await supabase
    .rpc("visitor_usage", { p_workspace_id: workspaceId, p_reserve: neuronsToReserve(model) })
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    questions: data.questions,
    percent: Math.min(100, Math.ceil((data.neurons / data.max_neurons) * 100)),
    hasRoom: data.has_room,
  };
}
