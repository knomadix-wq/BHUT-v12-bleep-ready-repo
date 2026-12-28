import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

export async function previousSource(file) {
  try {
    const data = JSON.parse(await readFile(file, "utf8"));
    return Array.isArray(data.releases) && data.releases.length && Number.isFinite(Date.parse(data.updatedAt))
      ? data.source : null;
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    return null;
  }
}

export async function weekly({ page, url, parse, previous, fetcher = fetch, pause = wait }) {
  const now = new Date();
  let readerAvailable = true;
  for (let week = 0; week < 4; week++) {
    const source = url(now, week);
    if (source === previous) {
      console.warn("::warning::No newer roundup verified; keeping " + previous);
      return null;
    }
    for (const method of ["browser", "reader", "retry"]) {
      if (method !== "browser" && !readerAvailable) continue;
      let status;
      try {
        let body;
        if (method === "browser") {
          const response = await page.goto(source, { waitUntil: "domcontentloaded", timeout: 15000 });
          status = response.status();
          if (!response.ok()) throw new Error("direct page unavailable");
          if (status === 202) await page.waitForLoadState("load", {timeout:5000});
          body = await page.evaluate(() => [
            document.body.innerText,
            ...Array.from(document.querySelectorAll('a[title^="View "]'), a => JSON.stringify(a.title))
          ].join("\n"));
        } else {
          if (method === "retry") await pause(2500);
          const response = await fetcher("https://r.jina.ai/" + source, {
            headers: { Accept: "text/plain" }, signal: AbortSignal.timeout(25000)
          });
          status = response.status;
          if ([401,403,429].includes(status)) readerAvailable = false;
          if (!response.ok) throw new Error("reader unavailable");
          body = await response.text();
        }
        if (/404 not found|page not found|page you were looking for doesn't exist/i.test(body.slice(0,300)))
          throw new Error("missing edition");
        const releases = parse(body);
        if (!releases.length) throw new Error("no structured releases (" + body.length + " characters)");
        console.log(method, source, releases.length, "parsed");
        return { source, releases, week, now };
      } catch (error) {
        console.warn("::notice::" + source + " " + method + " HTTP " + (status ?? "no response") + ": " + error.message.split("\n")[0]);
      }
    }
  }
  throw new Error("No usable roundup in the last four editions; retaining the existing feed");
}
