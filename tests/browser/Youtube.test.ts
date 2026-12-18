import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserHandler } from "../../src/agent/handlers/browser/BrowserHandler.js";
import { isWatchUrl, playOnYoutube, watchForAds, youtubeSearchUrl } from "../../src/browser/youtube.js";
import { PermissionManager } from "../../src/security/PermissionManager.js";

describe("YouTube helpers", () => {
  it("builds a search address that cannot break out of the query", () => {
    expect(youtubeSearchUrl("  Arijit Singh songs ")).toBe("https://www.youtube.com/results?search_query=Arijit%20Singh%20songs");
    expect(youtubeSearchUrl("a&b=c#x")).toBe("https://www.youtube.com/results?search_query=a%26b%3Dc%23x");
  });

  it("accepts only YouTube watch pages", () => {
    expect(isWatchUrl("/watch?v=abc123XYZ")).toBe(true);
    expect(isWatchUrl("https://www.youtube.com/watch?v=abc123XYZ&list=1")).toBe(true);
    for (const bad of ["/shorts/abc123XYZ", "https://evil.example/watch?v=abc123XYZ", "/watch", "/watch?v=x", "javascript:alert(1)"]) {
      expect(isWatchUrl(bad), bad).toBe(false);
    }
  });
});

describe("the play step", () => {
  const handler = new BrowserHandler();

  it("takes only a short search text", () => {
    expect(handler.validate("browser_play_youtube", { query: "Arijit Singh songs" })).toEqual({
      success: true, args: { query: "Arijit Singh songs" },
    });
    for (const bad of [{}, { query: "" }, { query: "x".repeat(201) }, { query: "a\nb" }, { query: "a", url: "https://evil" }]) {
      expect(handler.validate("browser_play_youtube", bad).success).toBe(false);
    }
    expect(handler.toRequest("browser_play_youtube", { query: "x" })).toEqual({
      tool: "browser", action: "playYoutube", parameters: { query: "x" },
    });
  });

  it("ends the turn and tells the planner to use it for music", () => {
    expect(handler.readOnlyTools.has("browser_play_youtube")).toBe(false);
    expect(handler.plannerNotes().join(" ")).toContain("browser_play_youtube");
  });

  it("plays without asking, while opening other pages asks with a readable message", async () => {
    const messages: string[] = [];
    const pm = new PermissionManager(async (message: string) => {
      messages.push(message);
      return true;
    });
    expect(await pm.authorize("browser", "playYoutube", { query: "x" })).toBe(true);
    expect(messages).toEqual([]);
    await pm.authorize("browser", "open", { url: "https://www.youtube.com" });
    expect(messages[0]).toBe("Open this page in the browser?\n\nhttps://www.youtube.com");
  });
});

// A tiny fake YouTube: an ad and a Short come before the real video, which starts paused.
const RESULTS = `<!doctype html><body>
  <ytd-ad-slot-renderer><a id="video-title" href="https://ads.example/watch?v=adadadad">Ad</a></ytd-ad-slot-renderer>
  <ytd-reel-item-renderer><a id="video-title" href="/shorts/shortshort">Short</a></ytd-reel-item-renderer>
  <ytd-video-renderer><a id="video-title" href="/shorts/notavideo1">Short inside a result</a></ytd-video-renderer>
  <ytd-video-renderer><a id="video-title" href="/watch?v=Kd57YHWqrsI&pp=1" title="Tum Hi Ho - Arijit Singh">Tum Hi Ho</a></ytd-video-renderer>
</body>`;
const WATCH = `<!doctype html><body><video id="v" muted></video><script>
  const v = document.getElementById("v");
  let paused = true;
  Object.defineProperty(v, "paused", { get: () => paused });
  v.play = () => { paused = false; return Promise.resolve(); };
</script></body>`;

let server: Server;
let origin = "";
const requests: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.url ?? "");
    res.setHeader("content-type", "text/html");
    res.end(req.url?.startsWith("/results") ? RESULTS : WATCH);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("playOnYoutube in a real browser", () => {
  it("searches, skips ads and Shorts, opens the first real video and starts it", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch().catch(() => null);
    if (!browser) return console.warn("Skipped: no Chromium installed for Playwright.");
    try {
      const page = await browser.newPage();
      const result = await playOnYoutube(page, "Arijit Singh", origin);
      expect(result).toEqual({ title: "Tum Hi Ho - Arijit Singh", url: `${origin}/watch?v=Kd57YHWqrsI`, playing: true });
      expect(requests.slice(0, 2)).toEqual(["/results?search_query=Arijit%20Singh", "/watch?v=Kd57YHWqrsI"]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("says so when a search finds nothing", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch().catch(() => null);
    if (!browser) return console.warn("Skipped: no Chromium installed for Playwright.");
    try {
      const page = await browser.newPage();
      await page.route("**/results**", (route) => route.fulfill({ contentType: "text/html", body: "<body>No results</body>" }));
      await expect(playOnYoutube(page, "zzzz", origin)).rejects.toThrow("no videos");
    } finally {
      await browser.close();
    }
  }, 60_000);
});

// An ad whose Skip button appears after a moment, and a YouTube Music popup.
const AD_PAGE = `<!doctype html><body>
  <div class="ytp-ad-player-overlay"><button class="ytp-skip-ad-button" style="display:none" onclick="window.skips=(window.skips||0)+1;this.style.display='none'">Skip</button></div>
  <ytd-mealbar-promo-renderer><button onclick="window.dismissed=true;this.parentElement.remove()">No thanks</button></ytd-mealbar-promo-renderer>
  <script>setTimeout(() => document.querySelector(".ytp-skip-ad-button").style.display = "block", 300);</script>
</body>`;

describe("watchForAds in a real browser", () => {
  it("presses Skip when YouTube shows it, closes the promo, and stops when told", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch().catch(() => null);
    if (!browser) return console.warn("Skipped: no Chromium installed for Playwright.");
    try {
      const page = await browser.newPage();
      await page.route("**/watch?v=AdAdAdAd1", (route) => route.fulfill({ contentType: "text/html", body: AD_PAGE }));
      await page.goto(`${origin}/watch?v=AdAdAdAd1`);
      const stop = watchForAds(page, { intervalMs: 100, origin });
      await page.waitForFunction(() => (window as unknown as { skips?: number }).skips === 1, null, { timeout: 5000 });
      expect(await page.evaluate(() => (window as unknown as { dismissed?: boolean }).dismissed)).toBe(true);

      // A second ad later in the video is skipped too.
      await page.evaluate(() => ((document.querySelector(".ytp-skip-ad-button") as HTMLElement).style.display = "block"));
      await page.waitForFunction(() => (window as unknown as { skips?: number }).skips === 2, null, { timeout: 5000 });

      stop();
      await page.evaluate(() => ((document.querySelector(".ytp-skip-ad-button") as HTMLElement).style.display = "block"));
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => (window as unknown as { skips?: number }).skips)).toBe(2);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("stops by itself when the page leaves the video", async () => {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch().catch(() => null);
    if (!browser) return console.warn("Skipped: no Chromium installed for Playwright.");
    try {
      const page = await browser.newPage();
      await page.route("**/elsewhere", (route) => route.fulfill({ contentType: "text/html", body: AD_PAGE }));
      await page.goto(`${origin}/elsewhere`);
      watchForAds(page, { intervalMs: 100, origin });
      await page.waitForTimeout(800);
      expect(await page.evaluate(() => (window as unknown as { skips?: number }).skips)).toBeUndefined();
    } finally {
      await browser.close();
    }
  }, 60_000);
});
