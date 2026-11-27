import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/chat/")({
  beforeLoad: async ({ context }) => {
    const userId = context.userId;
    if (!userId) throw redirect({ to: "/auth" });
    const { data } = await supabase
      .from("chat_threads")
      .select("id")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data?.id) {
      throw redirect({ to: "/chat/$threadId", params: { threadId: data.id }, replace: true });
    }
    {
      const { data: created, error } = await supabase
        .from("chat_threads")
        .insert({ user_id: userId })
        .select("id")
        .single();
      if (error) throw error;
      throw redirect({ to: "/chat/$threadId", params: { threadId: created.id }, replace: true });
    }
  },
});
