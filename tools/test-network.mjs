// Only the dedicated Chromium test contexts use this. Chromium 148 separates
// loopback (WebSharp's WebSocket) from access to other local network devices.
export async function enableTestLoopback(page, origins) {
  const browser = page.context().browser();
  const supported = await page.evaluate(async () => {
    try {
      await navigator.permissions.query({ name: "loopback-network" });
      return true;
    } catch {
      return false;
    }
  });
  if (!supported) return;
  const cdp = await browser.newBrowserCDPSession();
  const target = await page.context().newCDPSession(page);
  const {
    targetInfo: { browserContextId },
  } = await target.send("Target.getTargetInfo");
  await target.detach();
  const { browserContextIds } = await cdp.send("Target.getBrowserContexts");
  // Browser permission overrides live only for the lifetime of the session.
  for (const origin of origins)
    await cdp.send("Browser.setPermission", {
      permission: { name: "loopback-network" },
      setting: "granted",
      origin,
      browserContextId: browserContextIds.includes(browserContextId)
        ? browserContextId
        : undefined,
    });
}
