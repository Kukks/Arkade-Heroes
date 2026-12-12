// Only fixed story bookmarks may leave the game route. Never carry a challenge or wallet query into a guide link.
export function guideTopic(path: string, query: URLSearchParams): string {
  const story = (chapter: string, step = 1) => `#/guide?chapter=${chapter}${step > 1 ? "&step=" + step : ""}`;
  if (/^\/hero\/\d+$/.test(path)) {
    switch (query.get("panel")) {
      case "kit": return story("forge", 2);
      case "record": return story("training", 3);
      case "manage": return story("inside", 2);
      case "close-listing": return story("market");
      case "practice": return story("start", 2);
      default: return story("training");
    }
  }
  if (/^\/family\/\d+$/.test(path) || path === "/collection" || path === "/showcase") return story("breed", 3);
  if (/^\/compare\/\d+$/.test(path)) return story("forge", 4);
  if (/^\/grave\/\d+$/.test(path) || path === "/graveyard") return story("death", 4);
  switch (path) {
    case "/summon": return story("summon");
    case "/hunt": return story("hunt");
    case "/forge": return story("forge");
    case "/breed": return story("breed");
    case "/arena":
    case "/arena/accept": return story(query.get("mode") === "death" ? "death" : "duel");
    case "/market": return story(query.get("tab") === "items" ? "items" : "market");
    case "/wallet": return story("keep");
    case "/fight": return story("start", 2);
    case "/gallery": return story("start", 3);
    default: return story("start");
  }
}
