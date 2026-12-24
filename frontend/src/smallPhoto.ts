/**
 * A small copy (at most 256px) of a photo we store, for the little circles it is shown in: a
 * phone's original can be several MB. Photos hosted elsewhere stay as they are. The saved link
 * stays the original. app/services/media/small_photo.py does the same for the chatbot and emails.
 */
export function smallPhoto(url: string): string;
export function smallPhoto(url: string | null | undefined): string | null | undefined;
export function smallPhoto(url: string | null | undefined) {
  return url?.replace(
    /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(v\d+\/.+)$/,
    '$1c_limit,w_256,h_256,q_auto,f_auto/$2',
  );
}

/** The biggest image the team can upload (the server checks it too: app/api/routes/media.py). */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** What to tell someone who picked an image that is too big, before uploading any of it. */
export function imageTooBig(file: File): string | null {
  return file.type.startsWith('image/') && file.size > MAX_IMAGE_BYTES
    ? 'This image is bigger than 5 MB. Please pick a smaller one.'
    : null;
}
