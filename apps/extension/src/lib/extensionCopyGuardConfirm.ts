/**
 * Confirm copy from the unfamiliar-URL dialog.
 * Reports success only after the clipboard write completes.
 */
export async function confirmUnfamiliarUrlCopy(opts: {
  text: string;
  copy: (text: string) => Promise<void>;
  onSuccess: () => void;
}): Promise<boolean> {
  const trimmed = opts.text.trim();
  if (!trimmed) {
    return false;
  }
  try {
    await opts.copy(trimmed);
    opts.onSuccess();
    return true;
  } catch {
    return false;
  }
}
