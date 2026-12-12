import { appUsageCollector } from "./app-usage.js";
import { screenshotCollector } from "./screenshot.js";
import { screenTextCollector } from "./screen-text.js";
import { typedMessageCollector } from "./typed-message.js";
import { notificationCollector } from "./notification.js";
import { systemCollector } from "./system.js";
// new-contact collector is kept in the codebase but DISABLED for now.
// To re-enable: uncomment the import and add newContactCollector to the array.
// import { newContactCollector } from "./new-contact.js";

// Register collectors here. Each is { name, async collect({ repo, config, log }) }.
// They all write into the shared events/assets buffer, so the sync layer is
// unaware of what produced a row.
export const collectors = [appUsageCollector, screenshotCollector, screenTextCollector, typedMessageCollector, notificationCollector, systemCollector];

export async function runAllCollectors(repo, config, log = console) {
  for (const c of collectors) {
    await c.collect({ repo, config, log });
  }
}
