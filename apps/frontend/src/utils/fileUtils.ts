import type { Base64File } from '../types';

export const convertFileToBase64 = (file: Blob): Promise<Base64File> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => {
      const base64 = reader.result as string;
      resolve({ type: file.type || 'application/octet-stream', data: base64.split(',')[1] });
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read attachment.'));
  });
};
