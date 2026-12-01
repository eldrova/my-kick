// Settings backup (export / import). Loaded after settings.js by the popup and
// the options page only; content scripts don't need it.

// --- Backup (export / import) ----------------------------------------------

// Internal id written into backup files. Kept from the old "Kick Tools" name
// so earlier backups still import.
const KT_BACKUP_APP = "kick-tools";
const KT_MAX_LIST_ITEMS = 5000;

// Keeps only known keys with the right type. Lists are trimmed, deduplicated
// (case/spacing-insensitive, like the popup) and capped.
const ktSanitizeSettings = (raw) => {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, def] of Object.entries(KT_DEFAULT_SETTINGS)) {
    const value = raw[key];
    if (typeof def === "boolean" && typeof value === "boolean") {
      out[key] = value;
    } else if (Array.isArray(def) && Array.isArray(value)) {
      const normalize = ktListNormalizer(key);
      const seen = new Set();
      out[key] = value
        .filter((v) => typeof v === "string")
        .map((v) => v.trim().replace(/\s+/g, " ").slice(0, 80))
        .filter((v) => {
          const norm = normalize(v);
          if (!norm || seen.has(norm)) return false;
          seen.add(norm);
          return true;
        })
        .slice(0, KT_MAX_LIST_ITEMS);
    }
  }
  return out;
};

const ktBuildBackup = async () => ({
  app: KT_BACKUP_APP,
  version: chrome.runtime.getManifest().version,
  exportedAt: new Date().toISOString(),
  settings: await ktGetSettings(),
});

const ktDownloadBackup = async () => {
  const backup = await ktBuildBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mykick-settings-${backup.exportedAt.slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Replaces all settings with the ones in `text` (a backup file's contents).
// Throws with a readable message when the file isn't a My'Kick backup.
const ktImportBackup = async (text) => {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file isn't valid JSON.");
  }
  if (!data || data.app !== KT_BACKUP_APP || typeof data.settings !== "object") {
    throw new Error("This isn't a My'Kick backup file.");
  }
  const before = await ktGetSettings();
  const settings = { ...KT_DEFAULT_SETTINGS, ...ktSanitizeSettings(data.settings) };
  await chrome.storage.local.set({ settings });
  return { before, settings };
};
