import { locatorDigits } from "@cheeses/shared";
export function buildObsidianOpenUrl(libraryName: string, relativePath: string): string {
  return `obsidian://open?vault=${encodeURIComponent(libraryName)}&file=${encodeURIComponent(relativePath)}`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function formatLocatorLabel(locator: string): string {
  const digits = locatorDigits(locator);
  return digits ? `L${digits}` : locator;
}
