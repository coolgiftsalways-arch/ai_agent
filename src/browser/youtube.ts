import type { Page } from "playwright";

export type YoutubePlayResult = {
  title: string;
  url: string;
  /** False when the browser blocked autoplay; the video is open but paused. */
  playing: boolean;
};

export class YoutubeError extends Error {}

export const YOUTUBE_ORIGIN = "https://www.youtube.com";

export function youtubeSearchUrl(query: string, origin = YOUTUBE_ORIGIN): string {
  return `${origin}/results?search_query=${encodeURIComponent(query.trim())}`;
}

/** Only real watch pages on YouTube: no Shorts, ads or other sites. */
export function isWatchUrl(href: string, origin = YOUTUBE_ORIGIN): boolean {
  try {
    const url = new URL(href, origin);
    return url.origin === new URL(origin).origin && url.pathname === "/watch" && /^[\w-]{6,}$/.test(url.searchParams.get("v") ?? "");
  } catch {
    return false;
  }
}

/** The first normal video in the search results (ads and Shorts are other elements). */
export async function firstVideo(page: Page, origin = YOUTUBE_ORIGIN): Promise<{ title: string; url: string }> {
  const links = page.locator("ytd-video-renderer a#video-title");
  try {
    await links.first().waitFor({ state: "attached", timeout: 15_000 });
  } catch {
    throw new YoutubeError("YouTube showed no videos for that search.");
  }
  const count = Math.min(await links.count(), 10);
  for (let i = 0; i < count; i++) {
    const link = links.nth(i);
    const href = (await link.getAttribute("href")) ?? "";
    if (!isWatchUrl(href, origin)) continue;
    const title = ((await link.getAttribute("title")) ?? (await link.textContent()) ?? "").trim();
    const url = new URL(href, origin);
    return { title: title || "a YouTube video", url: `${origin}/watch?v=${url.searchParams.get("v")}` };
  }
  throw new YoutubeError("YouTube showed no playable videos for that search.");
}

/** Start the video if it is paused. Returns whether it is playing. */
export async function startPlayback(page: Page): Promise<boolean> {
  const video = page.locator("video").first();
  try {
    await video.waitFor({ state: "attached", timeout: 15_000 });
  } catch {
    return false;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const playing = await video.evaluate(async (element) => {
      const media = element as HTMLVideoElement;
      if (media.paused) await media.play().catch(() => undefined);
      return !media.paused;
    });
    if (playing) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

/** Search YouTube, open the first video and play it. */
export async function playOnYoutube(page: Page, query: string, origin = YOUTUBE_ORIGIN): Promise<YoutubePlayResult> {
  const search = query.trim();
  if (!search) throw new YoutubeError("Say what to play.");
  await page.goto(youtubeSearchUrl(search, origin), { waitUntil: "domcontentloaded", timeout: 30_000 });
  await acceptCookies(page);
  const video = await firstVideo(page, origin);
  await page.goto(video.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.bringToFront();
  const playing = await startPlayback(page);
  return { ...video, playing };
}

/** The cookie dialog shown in some countries blocks the page until answered. */
async function acceptCookies(page: Page): Promise<void> {
  const button = page.locator('button[aria-label^="Accept"], button[aria-label^="Reject"]').first();
  if (await button.isVisible({ timeout: 1500 }).catch(() => false)) {
    await button.click().catch(() => undefined);
  }
}
