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

/** YouTube's own "Skip" buttons, old and new designs. */
const SKIP_BUTTONS = [
  ".ytp-skip-ad-button",
  ".ytp-ad-skip-button",
  ".ytp-ad-skip-button-modern",
  "button[id^=\"skip-button\"]",
].join(", ");

/** "No thanks" on YouTube's own promotion popups (YouTube Music, Premium). */
const DISMISS_BUTTONS = [
  "ytd-mealbar-promo-renderer button:has-text(\"No thanks\")",
  "tp-yt-paper-dialog button:has-text(\"No thanks\")",
  "ytd-popup-container button:has-text(\"No thanks\")",
].join(", ");

export type AdWatchOptions = { intervalMs?: number; maxMs?: number; origin?: string };

/**
 * While a YouTube video is open, press "Skip" whenever YouTube offers it
 * and close its promotion popups. It never blocks ads: unskippable ads
 * play as usual. Stops when the page closes, leaves the video, after
 * maxMs (default 3 hours), or when the returned function is called.
 */
export function watchForAds(page: Page, options: AdWatchOptions = {}): () => void {
  const { intervalMs = 1000, maxMs = 3 * 60 * 60 * 1000, origin = YOUTUBE_ORIGIN } = options;
  const until = Date.now() + maxMs;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const pressIfShown = async (selector: string) => {
    const button = page.locator(selector).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click({ timeout: 2000 }).catch(() => undefined);
    }
  };

  const tick = async () => {
    if (stopped) return;
    if (page.isClosed() || Date.now() > until || !isWatchUrl(page.url(), origin)) {
      stopped = true;
      return;
    }
    await pressIfShown(SKIP_BUTTONS);
    await pressIfShown(DISMISS_BUTTONS);
    if (!stopped) schedule();
  };
  // unref: the watcher never keeps NEXA running after "exit".
  const schedule = () => {
    timer = setTimeout(() => void tick(), intervalMs);
    timer.unref();
  };

  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
