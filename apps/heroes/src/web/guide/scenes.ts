import { chapters } from "./journeys.ts";

const pages = chapters.flatMap(chapter => chapter.steps.map((step, at) => ({ chapter, step, at })));

export function scenesFor(scriptId: string, fn: string, chapterId: string, at: number) {
  const target = `${scriptId}.${fn}`;
  const exact = !!fn && pages.some(page => page.step.scripts.includes(target));
  const scenes = pages.flatMap(page => {
    const targets = page.step.scripts.filter(ref => exact ? ref === target : ref.split(".")[0] === scriptId);
    return targets.length ? [{ ...page, targets }] : [];
  });
  const current = scenes.findIndex(scene => scene.chapter.id === chapterId && scene.at === at);
  const index = current >= 0 ? current : Math.max(0, scenes.findIndex(scene => scene.chapter.id === chapterId));
  return { scenes, index, exact };
}
