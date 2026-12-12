export function shareUrl(href: string, page: Pick<Location, "origin" | "pathname">) {
  return new URL(href, page.origin + page.pathname).href;
}

export async function shareLink(data: ShareData & { url: string }, browser: Pick<Navigator, "share" | "clipboard">, copyOnly = false) {
  if (!copyOnly && browser.share) {
    try {
      await browser.share(data);
      return "shared";
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return "cancelled";
    }
  }
  try {
    await browser.clipboard.writeText(data.url);
    return "copied";
  } catch {
    return "manual";
  }
}
