// Only for the phone's Share list: takes the shared card file and hands it to the app, on this phone.
// It keeps no copy of the app itself, so the app always comes fresh from the site.
const SHARED = "shared-card"; // same name as in src/lib/cab/card-file.ts

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "POST" || new URL(e.request.url).pathname !== "/open-card") return;
  e.respondWith(
    (async () => {
      try {
        const files = (await e.request.formData()).getAll("card").filter((f) => typeof f !== "string");
        await caches.delete(SHARED);
        const cache = await caches.open(SHARED);
        await Promise.all(files.map((f, i) => cache.put(`/shared-card/${i}`, new Response(f))));
      } catch {
        // The app says that nothing could be read.
      }
      return Response.redirect(`/?${SHARED}`, 303);
    })(),
  );
});
