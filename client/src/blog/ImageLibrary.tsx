import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { Modal } from '../components/layout';
import type { UploadedImage } from './types';

/**
 * Pick an uploaded blog image, or upload a new one, and give it alt text.
 *
 * Alt text is asked for here, at the moment of choosing, because an image
 * without it is the most common accessibility and image-SEO miss on a blog —
 * and nobody goes back to add it later.
 */
export function ImageLibrary({
  title = 'Choose an image',
  initialAlt = '',
  requireAlt = true,
  onPick,
  onClose,
}: {
  title?: string;
  initialAlt?: string;
  requireAlt?: boolean;
  onPick: (image: UploadedImage, alt: string) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<UploadedImage[] | null>(null);
  const [chosen, setChosen] = useState<UploadedImage | null>(null);
  const [alt, setAlt] = useState(initialAlt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .get<{ items: UploadedImage[] }>('/api/blog-admin/media')
      .then((r) => setItems(r.items))
      .catch(() => setError('Could not load the images.'));
  }, []);

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('file', file);
    try {
      const { image } = await api.upload<{ image: UploadedImage }>('/api/blog-admin/media', form);
      setItems((list) => [image, ...(list ?? [])]);
      setChosen(image);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The upload failed.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  const ready = !!chosen && (!requireAlt || alt.trim().length > 0);

  return (
    <Modal
      title={title}
      subtitle="JPEG, PNG or WebP up to 8 MB. Stored as WebP at 800 and 1600 px wide."
      size="wide"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!ready} onClick={() => chosen && onPick(chosen, alt.trim())}>
            Use this image
          </button>
        </>
      }
    >
      <div className="blog-lib-upload">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          aria-label="Upload an image"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        {busy && <span className="sub">Uploading…</span>}
      </div>

      {error && <div className="err">{error}</div>}

      {!items ? (
        <p className="sub">Loading…</p>
      ) : items.length === 0 ? (
        <p className="sub">No images yet. Upload one above.</p>
      ) : (
        <div className="blog-lib-grid" role="listbox" aria-label="Uploaded images">
          {items.map((image) => (
            <button
              key={image.url}
              type="button"
              role="option"
              aria-selected={chosen?.url === image.url}
              className={chosen?.url === image.url ? 'blog-lib-item on' : 'blog-lib-item'}
              onClick={() => setChosen(image)}
            >
              <img src={image.url.replace(/-1600\.webp$/, '-800.webp')} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}

      <label htmlFor="blogImgAlt">
        Alt text{requireAlt ? '' : ' (optional)'}
      </label>
      <input
        id="blogImgAlt"
        value={alt}
        maxLength={300}
        placeholder="Describe the image for someone who can't see it"
        onChange={(e) => setAlt(e.target.value)}
        style={{ width: '100%' }}
      />
      <p className="tiny muted">Say what the picture shows, in a sentence. Skip "image of".</p>
    </Modal>
  );
}
