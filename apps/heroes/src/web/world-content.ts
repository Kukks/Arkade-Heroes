import { useEffect, useState } from "react";
import { EMPTY_CONTENT, type WorldContent } from "../operator.ts";

export function useWorldContent() {
  const [content, setContent] = useState<WorldContent>(EMPTY_CONTENT);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/content", { signal: controller.signal }).then(async (response) => {
      if (!response.ok) return;
      const data = await response.json() as Partial<WorldContent>;
      if (!controller.signal.aborted && typeof data.lore === "string" && Array.isArray(data.dungeons)) {
        setContent({ lore: data.lore, dungeons: data.dungeons });
      }
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  return content;
}
