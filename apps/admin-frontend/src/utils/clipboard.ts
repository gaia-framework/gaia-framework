import { toast } from 'react-toastify';

export async function copyTextToClipboard(value: string, successMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(successMessage);
  } catch {
    toast.error('Could not copy to clipboard. Select and copy the value manually.');
  }
}
